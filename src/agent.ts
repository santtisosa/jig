import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { AGENT_NAME, agentOf } from "./agentKind";
import { needOf } from "./agentState";
import { checkpointCreate, errorText, type HerdrStatus } from "./api";
import { isGitPush, watchCiAfterPush } from "./ciWatch";
import { useGit } from "./gitStore";
import { describeActivity, PERMISSION_PREFIX } from "./lib/activity";
import { parseInstant } from "./lib/time";
import { shownTerminal, useJig } from "./store";
import { claudeForeground } from "./terminal/registry";

/**
 * Estado del agente por proyecto, inferido de la salida de su terminal principal:
 * Claude Code redibuja (spinner, tokens) mientras trabaja y queda en silencio
 * cuando espera input. Silencio después de trabajar un rato = "te necesita".
 */
export type AgentStatus = "idle" | "working" | "waiting" | "attention";

/** Sin salida por este tiempo = terminó o espera input. */
const QUIET_MS = 2500;
/** Ráfagas más cortas que esto (eco del teclado, redibujos) no cuentan como trabajo. */
const MIN_WORK_MS = 4000;
/** «Claude» o «Codex»: con quién trabaja `project`. */
const agentName = (project: string): string =>
  AGENT_NAME[agentOf(useJig.getState().config?.projects.find((p) => p.name === project))];
/** Espera algo y no se sabe qué. */
const genericAsk = (project: string): string => `${agentName(project)} te está esperando.`;

/** Lo que el statusLine de Claude informa de cada proyecto (vía el puente de Jig). */
export interface ClaudeMeter {
  model?: string | null;
  contextPct?: number | null;
  costUsd?: number | null;
  linesAdded?: number | null;
  linesRemoved?: number | null;
}

/** Límites de la cuenta (los mismos en todas las terminales): el último informe. */
export interface ClaudeLimits {
  fiveHourPct?: number | null;
  fiveHourResets?: string | null;
  sevenDayPct?: number | null;
  sevenDayResets?: string | null;
  at: number;
}

/**
 * Los límites llegan con la statusline, que solo corre mientras Claude responde. Pasada la
 * hora de renovación de una ventana, su porcentaje guardado ya no vale: se muestra "—" en
 * vez de un número viejo hasta que llegue uno nuevo.
 */
export function freshLimits(limits: ClaudeLimits | null, now: number): ClaudeLimits | null {
  if (!limits) return null;
  const isOver = (resets: string | null | undefined) => {
    const at = parseInstant(resets);
    return at !== null && at <= now;
  };
  return {
    ...limits,
    ...(isOver(limits.fiveHourResets) ? { fiveHourPct: null, fiveHourResets: null } : {}),
    ...(isOver(limits.sevenDayResets) ? { sevenDayPct: null, sevenDayResets: null } : {}),
  };
}

/** Una ventana de límites: cuánto se usó y cuándo se renueva. */
type LimitWindow = [pct: number | null | undefined, resets: string | null | undefined];

/**
 * Los informes llegan de varias terminales y no en orden. Dentro de la misma ventana el uso solo
 * sube: gana el porcentaje mayor. Con otra renovación, gana la ventana que termina después.
 */
function newestWindow(before: LimitWindow, next: LimitWindow): LimitWindow {
  if (next[0] == null) return before;
  if (before[0] == null || before[1] == null) return next;
  if (before[1] === next[1]) return before[0] > next[0] ? before : next;
  return (parseInstant(next[1]) ?? 0) >= (parseInstant(before[1]) ?? 0) ? next : before;
}

export function mergeLimits(before: ClaudeLimits | null, next: ClaudeLimits): ClaudeLimits {
  if (!before) return next;
  const five = newestWindow([before.fiveHourPct, before.fiveHourResets], [next.fiveHourPct, next.fiveHourResets]);
  const seven = newestWindow([before.sevenDayPct, before.sevenDayResets], [next.sevenDayPct, next.sevenDayResets]);
  return { fiveHourPct: five[0], fiveHourResets: five[1], sevenDayPct: seven[0], sevenDayResets: seven[1], at: next.at };
}

/** Lo que Claude está haciendo ahora (hooks PreToolUse/PostToolUse). */
export interface Activity {
  tool: string;
  target: string | null;
  /** Tipo de subagente si la herramienta la usa un subagente. */
  agent: string | null;
  since: number;
}

export interface SubagentInfo {
  id: string;
  type: string;
  since: number;
}

interface AgentState {
  status: Record<string, AgentStatus>;
  activity: Record<string, Activity>;
  subagents: Record<string, SubagentInfo[]>;
  /** Cuándo empezó el turno en curso (ms). */
  turnStart: Record<string, number>;
  /** Por qué te espera (ej. "Claude necesita permiso para usar Bash"), si Claude lo dijo. */
  reason: Record<string, string>;
  meter: Record<string, ClaudeMeter>;
  limits: ClaudeLimits | null;
  /** Cuándo terminó el último turno de Claude en cada proyecto (ms). */
  lastTurnEnd: Record<string, number>;
  /** Claude corriendo con los hooks de Jig (copia reactiva de `hooked`, para la interfaz). */
  live: Record<string, boolean>;
  /** Desde cuándo está en su estado actual (ms): "te espera hace 4 min". */
  since: Record<string, number>;
  /** Cuándo lo cortaste por última vez (Esc, permiso rechazado), en ms. */
  lastInterrupt: Record<string, number>;
  /** Por qué falló el último turno (límite de uso, error de la API…), hasta que empiece otro. */
  failure: Record<string, string>;
  /** Lo último que dijo herdr de cada Claude. Sin entrada = herdr no sabe. */
  herdr: Record<string, HerdrStatus>;
  setStatus: (project: string, status: AgentStatus) => void;
}

export const useAgent = create<AgentState>()((set) => ({
  status: {},
  activity: {},
  subagents: {},
  turnStart: {},
  reason: {},
  meter: {},
  limits: null,
  lastTurnEnd: {},
  live: {},
  since: {},
  lastInterrupt: {},
  failure: {},
  herdr: {},
  setStatus: (project, status) =>
    set((s) =>
      s.status[project] === status
        ? s
        : { status: { ...s.status, [project]: status }, since: { ...s.since, [project]: Date.now() } },
    ),
}));

/** Salida dentro de esta ventana después de teclear es eco/redibujo, no trabajo. */
const ECHO_WINDOW_MS = 300;

const lastInput = new Map<string, number>();
const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
const workStarted = new Map<string, number>();

async function notify(project: string, body = `${agentName(project)} terminó y está esperando.`): Promise<void> {
  try {
    const isGranted = (await isPermissionGranted()) || (await requestPermission()) === "granted";
    if (isGranted) sendNotification({ title: project, body });
  } catch (e) {
    console.warn("[agent] no pude notificar", e);
  }
}

/** ¿Estás mirando la terminal de `project` ahora? Entonces no hace falta avisarte. */
function isWatched(project: string): boolean {
  return shownTerminal(useJig.getState()) === project && document.hasFocus();
}

/** `quietMs`: cuánto silencio se esperó para darlo por terminado; ese rato no fue trabajo. */
function finish(project: string, quietMs = QUIET_MS): void {
  quietTimers.delete(project);
  const startedAt = workStarted.get(project) ?? Date.now();
  workStarted.delete(project);
  const { prefs } = useJig.getState();
  const isWatching = isWatched(project);
  const didRealWork = Date.now() - startedAt - quietMs >= MIN_WORK_MS;
  if (didRealWork) {
    useAgent.setState((s) => ({ lastTurnEnd: { ...s.lastTurnEnd, [project]: Date.now() } }));
  }
  if (!didRealWork || isWatching) {
    useAgent.getState().setStatus(project, "idle");
    return;
  }
  useAgent.getState().setStatus(project, "attention");
  if (prefs.notifyWhenDone) void notify(project);
}

/**
 * Checkpoint de cada repo del proyecto al empezar un turno de Claude: si el turno
 * sale mal, se vuelve atrás desde el encabezado. Repos sin cambios no se fotografían
 * dos veces (el backend descarta fotos idénticas).
 */
/** Un checkpoint por turno como mucho cada tanto (Enter repetidos). */
const SNAPSHOT_MIN_GAP_MS = 5_000;
const lastSnapshot = new Map<string, number>();

/** Se llama cuando alguien le manda un mensaje a Claude (Enter, compositor u otro agente). */
export function snapshotBeforeTurn(project: string): void {
  // A mitad de turno, un Enter aprueba un permiso o suma un mensaje: una foto ahora ya tendría
  // adentro lo que Claude hizo, y "antes del turno" sería mentira.
  if (workStarted.has(project) || isAsking(project)) return;
  const now = Date.now();
  if (now - (lastSnapshot.get(project) ?? 0) < SNAPSHOT_MIN_GAP_MS) return;
  lastSnapshot.set(project, now);
  const repos = useGit.getState().byProject[project]?.repos ?? [];
  const label = `Antes del turno de ${agentName(project)} · ${new Date().toLocaleTimeString("es-UY", { hour: "2-digit", minute: "2-digit" })}`;
  const path = useJig.getState().config?.projects.find((p) => p.name === project)?.path;
  if (!path) return;
  for (const repo of repos) {
    checkpointCreate(repo.root, path, label).catch((e: unknown) => console.warn("[checkpoint]", errorText(e)));
  }
}

/** Lo escrito en el input de Claude sin mandar (aproximado: no sigue al cursor). */
const typed = new Map<string, string>();
/** Proyectos donde la última tecla fue Esc: dos seguidas borran el input de Claude. */
const pressedEsc = new Set<string>();
const PASTE_START = "\x1b[200~";
/** Enter manda el texto; ⌃C y ⌃U lo borran. */
const CLEARS_INPUT = /[\r\x03\x15]/;
const BACKSPACE = "\x7f";
const DELETE_WORD = "\x17";
/** ⌃A, ⌃E, Tab, ⌃L…: mueven o piden algo, no escriben. */
const CONTROL_CHARS = /[\x00-\x1f\x7f]/g;

/** El usuario tecleó `data` en la terminal principal de `project`. */
export function reportInput(project: string, data = ""): void {
  lastInput.set(project, Date.now());
  const isPaste = data.startsWith(PASTE_START);
  const isSecondEsc = data === "\x1b" && pressedEsc.has(project);
  if (data === "\x1b" && !isSecondEsc) pressedEsc.add(project);
  else pressedEsc.delete(project);
  if (isSecondEsc || (!isPaste && CLEARS_INPUT.test(data))) return void typed.delete(project);
  // Flechas, mouse, avisos de foco: secuencias de escape que no escriben nada.
  if (data.startsWith("\x1b") && !isPaste) return;
  // Con un diálogo abierto, un "1" elige una opción: no es un mensaje.
  if (isAsking(project)) return;
  const before = typed.get(project) ?? "";
  if (data === BACKSPACE) typed.set(project, before.slice(0, -1));
  else if (data === DELETE_WORD) typed.set(project, before.replace(/\S+\s*$/, ""));
  else typed.set(project, before + data.replace(CONTROL_CHARS, ""));
}

/** ¿Hay un mensaje tuyo a medio escribir en la terminal? Pegarle otro encima lo mezclaría. */
export function hasDraft(project: string): boolean {
  return Boolean(typed.get(project)?.trim());
}

/** ¿Claude espera una respuesta tuya? Un mensaje ahí contestaría el diálogo por vos. */
export function isAsking(project: string): boolean {
  const { status, reason } = useAgent.getState();
  return needOf(status[project], reason[project]) !== null;
}

/**
 * Con hooks, el fin del turno lo marca Stop y el corte, Interrupt. Red de seguridad para un
 * Claude viejo (sin Interrupt) o que murió: si "trabaja" y la terminal queda en silencio este
 * tiempo (mientras trabaja siempre redibuja el spinner), se lo da por cortado.
 */
const HOOKED_SILENCE_MS = 12_000;
/** El reloj saltó más que esto de lo pedido: la Mac estuvo suspendida, no hubo silencio. */
const SLEEP_SLACK_MS = 5_000;
const silenceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function watchSilence(project: string): void {
  clearTimeout(silenceTimers.get(project));
  const armedAt = Date.now();
  silenceTimers.set(
    project,
    setTimeout(() => {
      silenceTimers.delete(project);
      if (Date.now() - armedAt > HOOKED_SILENCE_MS + SLEEP_SLACK_MS) return watchSilence(project);
      if (useAgent.getState().status[project] === "working") {
        workStarted.delete(project);
        clearTurn(project);
        useAgent.getState().setStatus(project, "idle");
        // Silencio en pleno turno: fue un Esc… o Claude murió. Lo dice el proceso.
        reconcileFromTerminal(project);
      }
    }, HOOKED_SILENCE_MS),
  );
}

/** ¿El estado de `project` viene de los hooks de Claude (exacto) o de adivinar por la salida? */
export function isHooked(project: string): boolean {
  return hooked.has(project);
}

/**
 * Lo que muestra la pantalla: `title` = Claude espera tu respuesta en un diálogo
 * (menú de cuenta, permiso, pregunta), `null` = no hay diálogo. Ver waitingPrompt.ts.
 */
export function reportScreen(project: string, title: string | null): void {
  const status = useAgent.getState().status[project];
  if (title !== null) {
    clearTimeout(quietTimers.get(project));
    quietTimers.delete(project);
    clearTimeout(silenceTimers.get(project));
    silenceTimers.delete(project);
    // Si Claude ya dijo qué pide ("Bash · npm publish"), eso dice más que el título del diálogo.
    const { [project]: known } = useAgent.getState().reason;
    if (!known || (known === genericAsk(project) && title)) setReason(project, title || null);
    if (status !== "waiting") useAgent.getState().setStatus(project, "waiting");
    notifyAsk(project, useAgent.getState().reason[project] ?? genericAsk(project));
    return;
  }
  if (status === "waiting") resumeAfterAnswer(project);
}

/** Contestaste: si el turno sigue (ej. aprobaste un permiso) vuelve a trabajar; si no, reposo. */
function resumeAfterAnswer(project: string): void {
  setReason(project, null);
  const isMidTurn = workStarted.has(project);
  useAgent.getState().setStatus(project, isMidTurn ? "working" : "idle");
  // Rechazarlo corta el turno, y un Claude viejo no avisa: sin salida, el reloj lo descubre.
  if (!isMidTurn) return;
  if (hooked.has(project)) watchSilence(project);
  // Con herdr no se adivina: lo dice su próxima lectura.
  else if (!useAgent.getState().herdr[project]) quietTimers.set(project, setTimeout(() => finish(project), QUIET_MS));
}

/**
 * Lo último que herdr supo de cada proyecto. Sobrevive a una consulta sin dato: así un hueco en
 * pleno turno no se confunde con la primera lectura al abrir Jig, que no avisa.
 */
const lastHerdr = new Map<string, HerdrStatus>();

/**
 * Lo que herdr lee en la pantalla de un Claude que no manda avisos (los que restaura al
 * reiniciar). Llega en cada consulta, cambie o no; `null` = herdr no sabe. Con hooks no se
 * usa: dicen lo mismo con más detalle.
 */
export function reportHerdr(project: string, seen: HerdrStatus | null): void {
  const { [project]: before } = useAgent.getState().herdr;
  if (seen !== (before ?? null)) {
    useAgent.setState((s) => ({ herdr: seen ? { ...s.herdr, [project]: seen } : without(s.herdr, project) }));
  }
  const last = lastHerdr.get(project);
  if (seen) lastHerdr.set(project, seen);
  if (hooked.has(project)) return;
  const { status, setStatus } = useAgent.getState();
  // Con un diálogo en pantalla manda reportScreen, que además sabe qué pregunta.
  if (status[project] === "waiting") return;
  if (seen === "blocked") {
    clearTimeout(quietTimers.get(project));
    // Recién abierto Jig, o si ya preguntaba antes de un hueco, no es una novedad: no notifica.
    if (!before && (!last || last === "blocked")) askNotified.add(project);
    needsYou(project, null, false);
    return;
  }
  // Dejó de preguntar.
  if (isAsking(project)) resumeAfterAnswer(project);
  if (!seen) {
    // Se perdió el dato en pleno turno: se vuelve a adivinar por la salida.
    if (before && workStarted.has(project)) reportActivity(project);
    return;
  }
  clearTimeout(quietTimers.get(project));
  quietTimers.delete(project);
  if (seen === "working") {
    if (!workStarted.has(project)) workStarted.set(project, Date.now());
    setStatus(project, "working");
    return;
  }
  // `idle` o `done`: si venía trabajando, terminó el turno. En la primera lectura lo que hay es
  // una sospecha por los redibujos del arranque, no un turno.
  if (last && workStarted.has(project)) return finish(project, 0);
  workStarted.delete(project);
  if (status[project] === "working") setStatus(project, "idle");
}

/** La terminal principal de `project` recibió salida. */
export function reportActivity(project: string): void {
  // Con un diálogo en pantalla, los redibujos no son trabajo: decide reportScreen.
  if (useAgent.getState().status[project] === "waiting") return;
  // Con hooks de Claude el estado es exacto: la salida solo sirve para detectar un Esc.
  if (hooked.has(project)) {
    if (useAgent.getState().status[project] === "working") watchSilence(project);
    return;
  }
  // herdr lee el estado en la pantalla: no hace falta adivinarlo por la salida.
  if (useAgent.getState().herdr[project]) return;
  // Un silencio de Codex no es un fin de turno: sin herdr no se sabe qué hace. Si venía en un
  // turno queda anotado, y lo cierra herdr cuando vuelva.
  if (agentName(project) === AGENT_NAME.codex) {
    clearTimeout(quietTimers.get(project));
    quietTimers.delete(project);
    if (useAgent.getState().status[project] === "working") useAgent.getState().setStatus(project, "idle");
    return;
  }
  const isEcho = Date.now() - (lastInput.get(project) ?? 0) < ECHO_WINDOW_MS;
  if (isEcho && !workStarted.has(project)) return;
  if (!workStarted.has(project)) workStarted.set(project, Date.now());
  useAgent.getState().setStatus(project, "working");
  clearTimeout(quietTimers.get(project));
  quietTimers.set(project, setTimeout(() => finish(project), QUIET_MS));
}

/** Al mirar el proyecto, "Terminó" ya se vio. Un permiso no: mirarlo no lo contesta. */
export function acknowledge(project: string): void {
  if (useAgent.getState().status[project] !== "attention" || isAsking(project)) return;
  useAgent.getState().setStatus(project, "idle");
}

/** La terminal principal se cerró (relanzar, renombrar, quitar): sin avisos fantasma. */
export function resetAgent(project: string): void {
  clearTurn(project);
  setHooked(project, false);
  typed.delete(project);
  lastHerdr.delete(project);
  lastEventAt.delete(project);
  clearTimeout(silenceTimers.get(project));
  silenceTimers.delete(project);
  useAgent.setState((s) => {
    const { [project]: _meter, ...meter } = s.meter;
    const { [project]: _reason, ...reason } = s.reason;
    return { meter, reason, failure: without(s.failure, project), herdr: without(s.herdr, project) };
  });
  askNotified.delete(project);
  clearTimeout(quietTimers.get(project));
  quietTimers.delete(project);
  workStarted.delete(project);
  useAgent.getState().setStatus(project, "idle");
}

/** Proyecto renombrado en Ajustes: el estado sigue al nuevo nombre. */
export function renameAgent(from: string, to: string): void {
  const { status, reason, meter } = useAgent.getState();
  const [oldStatus, oldReason, oldMeter] = [status[from], reason[from], meter[from]];
  const startedAt = workStarted.get(from);
  for (const [pty, project] of ptyProject) if (project === from) ptyProject.set(pty, to);
  if (hooked.has(from)) setHooked(to, true);
  const seen = lastHerdr.get(from);
  if (seen) lastHerdr.set(to, seen);
  resetAgent(from);
  if (startedAt !== undefined) workStarted.set(to, startedAt);
  if (oldReason) setReason(to, oldReason);
  if (oldMeter) useAgent.setState((s) => ({ meter: { ...s.meter, [to]: oldMeter } }));
  if (oldStatus) useAgent.getState().setStatus(to, oldStatus);
}

/** Dock: cuántos agentes están frenados por vos. Un turno terminado avisa, pero no suma. */
export function syncDockBadge(): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => {};
  let last = 0;
  return useAgent.subscribe((s) => {
    const waiting = Object.entries(s.status).filter(([name, st]) => needOf(st, s.reason[name]) !== null).length;
    if (waiting === last) return;
    last = waiting;
    try {
      void getCurrentWindow()
        .setBadgeCount(waiting > 0 ? waiting : undefined)
        .catch((e: unknown) => console.warn("[agent] badge", e));
    } catch (e) {
      // Sin ventana de Tauri (navegador de desarrollo): no hay Dock que actualizar.
      console.warn("[agent] badge", e);
    }
  });
}

// ── Puente con Claude (hooks + statusLine, ver claude_bridge.rs) ─────────────

/** Terminal principal → proyecto. Solo esas cuentan para el estado del agente. */
const ptyProject = new Map<number, string>();
/** Proyectos cuya terminal ya mandó eventos de hooks. */
const hooked = new Set<string>();

export function bindAgentPty(pty: number, project: string): void {
  ptyProject.set(pty, project);
}

/** `hooked` + su copia en el store (solo cuando cambia: los eventos llegan seguido). */
function setHooked(project: string, isOn: boolean): void {
  if (hooked.has(project) === isOn) return;
  if (isOn) hooked.add(project);
  else hooked.delete(project);
  useAgent.setState((s) => ({ live: { ...s.live, [project]: isOn } }));
  // Hasta acá lo dijo herdr, y desde ahora no se lo escucha: un «Trabajando» suyo no queda pegado.
  const { herdr, status } = useAgent.getState();
  if (isOn && herdr[project] && status[project] === "working") watchSilence(project);
}

/** Proyecto (o bot) cuya terminal principal es `pty`. */
export function projectOfPty(pty: number): string | undefined {
  return ptyProject.get(pty);
}

export function unbindAgentPty(pty: number): void {
  ptyProject.delete(pty);
}

/** Saca la clave `key` de un registro (inmutable). */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record;
  return rest;
}

function clearTurn(project: string): void {
  useAgent.setState((s) => ({
    activity: without(s.activity, project),
    subagents: without(s.subagents, project),
    turnStart: without(s.turnStart, project),
  }));
}

export type BridgeMsg =
  | { kind: "tool"; pty: number; tool: string | null; target: string | null; agent: string | null; since: number }
  | { kind: "subagents"; pty: number; list: SubagentInfo[] }
  | {
      kind: "event";
      pty: number;
      event: "start" | "prompt" | "stop" | "failure" | "interrupt" | "permission" | "notification" | "end";
      ts: number;
      /** Con `permission`, sobre qué lo pide; con `failure`, el tipo de error. */
      message: string | null;
      /** Con `permission`: la herramienta que lo pide. */
      tool?: string | null;
      /** Con `stop`: tareas que Claude dejó corriendo en segundo plano. */
      background?: number;
    }
  /** Pedido de otro agente (`jig-send`): `pty` es quien lo manda. */
  | { kind: "peer"; pty: number; to: string; reply: boolean; body: string; cwd: string | null }
  | {
      kind: "status";
      pty: number;
      model: string | null;
      contextPct: number | null;
      costUsd: number | null;
      linesAdded: number | null;
      linesRemoved: number | null;
      fiveHourPct: number | null;
      fiveHourResets: string | null;
      sevenDayPct: number | null;
      sevenDayResets: string | null;
    };

/** Pedidos de los que ya se avisó: la pantalla y dos hooks distintos cuentan el mismo. */
const askNotified = new Set<string>();

function notifyAsk(project: string, text: string): void {
  if (askNotified.has(project)) return;
  askNotified.add(project);
  if (!isWatched(project) && useJig.getState().prefs.notifyWhenDone) void notify(project, text);
}

function setReason(project: string, text: string | null): void {
  if (!text) askNotified.delete(project);
  useAgent.setState((s) => {
    const { [project]: _old, ...rest } = s.reason;
    return { reason: text ? { ...rest, [project]: text } : rest };
  });
}

/** Hora (en segundos, la del hook) del último evento de cada proyecto. */
const lastEventAt = new Map<string, number>();

/** "Permiso: $ npm publish", "Permiso: Editar api.ts"; una pregunta de Claude va con sus palabras. */
function requestText(tool: string | null | undefined, target: string | null): string {
  if (tool === "AskUserQuestion") return target ?? "Claude te hizo una pregunta";
  if (tool === "ExitPlanMode") return `${PERMISSION_PREFIX}empezar con el plan`;
  // Lo que pide permiso todavía no pasó: "Editar api.ts", no "Editando api.ts".
  const asked = tool ? describeActivity({ tool, target }).replace(/^Editando\b/, "Editar").replace(/^Leyendo\b/, "Leer") : "Claude necesita uno";
  return `${PERMISSION_PREFIX}${asked}`;
}

/** Tipos de error de `StopFailure` (documentación de hooks de Claude Code). */
const FAILURES: Record<string, string> = {
  rate_limit: "Límite de uso",
  authentication_failed: "Sesión de Claude vencida",
  oauth_org_not_allowed: "Tu organización no permite esta cuenta",
  account_on_hold: "Cuenta suspendida",
  billing_error: "Problema de facturación",
  invalid_request: "Pedido inválido",
  model_not_found: "Modelo no disponible",
  server_error: "Error del servidor de Anthropic",
  max_output_tokens: "Respuesta demasiado larga",
  cloud_credential_error: "Credenciales de la nube vencidas",
};

/**
 * Claude pide permiso o pregunta: está frenado, lo mires o no. Mirarlo solo ahorra la
 * notificación (y el aviso de los 6 s no repite la del permiso que ya se avisó).
 */
function needsYou(project: string, message: string | null, isExact: boolean): void {
  const text = message ?? genericAsk(project);
  // El permiso dice qué quiere hacer; el aviso genérico de después no lo pisa.
  if (isExact || !useAgent.getState().reason[project]) setReason(project, text);
  // Con el diálogo a la vista ya es "waiting", que se apaga solo al contestarlo en la pantalla.
  if (useAgent.getState().status[project] !== "waiting") useAgent.getState().setStatus(project, "attention");
  notifyAsk(project, text);
}

/**
 * `isReplay`: el evento es el último que quedó escrito mientras Jig estaba cerrado (herdr),
 * no algo que pasa ahora. Sirve para saber en qué quedó Claude, pero no avisa ni inventa
 * horarios: un `stop` de ayer no es "Claude terminó" recién.
 */
function onEvent(project: string, msg: Extract<BridgeMsg, { kind: "event" }>, isReplay = false): void {
  const { event } = msg;
  lastEventAt.set(project, msg.ts);
  // Una falla vale hasta que pase otra cosa: turno, sesión o corte nuevos.
  if (project in useAgent.getState().failure) useAgent.setState((s) => ({ failure: without(s.failure, project) }));
  clearTimeout(quietTimers.get(project));
  quietTimers.delete(project);
  clearTimeout(silenceTimers.get(project));
  silenceTimers.delete(project);
  // Claude salió (/exit, Ctrl+D): se vuelve a la detección por actividad.
  if (event === "end") {
    clearTurn(project);
    setHooked(project, false);
    workStarted.delete(project);
    setReason(project, null);
    // El contexto y el costo eran de la conversación que se cerró.
    useAgent.setState((s) => ({ meter: without(s.meter, project) }));
    useAgent.getState().setStatus(project, "idle");
    return;
  }
  setHooked(project, true);
  if (event === "start") {
    // Lo que preguntaba según herdr era de antes de esta sesión (ej. confiar en la carpeta).
    const { herdr, status } = useAgent.getState();
    if (herdr[project] && status[project] !== "waiting" && isAsking(project)) resumeAfterAnswer(project);
    // El reloj de silencio se apagó arriba: sin otro, un «Trabajando» heredado de herdr queda pegado.
    if (useAgent.getState().status[project] === "working") watchSilence(project);
    return;
  }
  const isRequest = event === "permission" || event === "notification";
  // Repetido al abrir Jig, un permiso pudo contestarse: es un turno sin terminar. Si sigue
  // pendiente lo ve reportScreen; si no hay nadie trabajando, lo descubre el reloj de silencio.
  if (event === "prompt" || (isRequest && isReplay)) {
    typed.delete(project);
    workStarted.set(project, Date.now());
    // Turno nuevo: la herramienta del anterior ya no corre (los subagentes en segundo plano sí).
    useAgent.setState((s) => ({ turnStart: { ...s.turnStart, [project]: Date.now() }, activity: without(s.activity, project) }));
    setReason(project, null);
    useAgent.getState().setStatus(project, "working");
    // Si Claude ya no está (murió con Jig cerrado) no habrá salida que arme el reloj de
    // silencio: se arma acá, o quedaría "Trabajando" para siempre.
    if (isReplay) watchSilence(project);
    return;
  }
  if (isRequest) {
    const isExact = event === "permission";
    needsYou(project, isExact ? requestText(msg.tool, msg.message) : msg.message, isExact);
    return;
  }
  // stop, failure o interrupt: el turno terminó de verdad (no hace falta adivinar con silencios).
  workStarted.delete(project);
  // Claude puede terminar el turno y dejar agentes en segundo plano: siguen a la vista.
  const { [project]: subagents } = useAgent.getState().subagents;
  clearTurn(project);
  if (subagents && (msg.background ?? 0) > 0) {
    useAgent.setState((s) => ({ subagents: { ...s.subagents, [project]: subagents } }));
  }
  setReason(project, null);
  const failure = event === "failure" ? (FAILURES[msg.message ?? ""] ?? "Error de la API") : null;
  if (failure) useAgent.setState((s) => ({ failure: { ...s.failure, [project]: failure } }));
  if (isReplay || event === "interrupt") {
    // Lo cortaste vos: no hay nada que avisarte.
    if (event === "interrupt") useAgent.setState((s) => ({ lastInterrupt: { ...s.lastInterrupt, [project]: Date.now() } }));
    useAgent.getState().setStatus(project, "idle");
    return;
  }
  useAgent.setState((s) => ({ lastTurnEnd: { ...s.lastTurnEnd, [project]: Date.now() } }));
  const { prefs } = useJig.getState();
  if (isWatched(project)) {
    useAgent.getState().setStatus(project, "idle");
    return;
  }
  useAgent.getState().setStatus(project, "attention");
  if (prefs.notifyWhenDone) void notify(project, failure ? `El turno se cortó: ${failure.toLowerCase()}.` : undefined);
}

/**
 * Una herramienta que arranca o termina prueba que Claude trabaja, aunque el estado diga otra
 * cosa: aprobaste el permiso desde otro lado, un hook lo hizo seguir después de "terminar" o el
 * reloj de silencio se equivocó. No cuentan las de un subagente (sigue solo en segundo plano) ni
 * las anteriores al último evento: PreToolUse llega antes que el permiso de esa misma herramienta.
 */
function correctFromTool(project: string, msg: Extract<BridgeMsg, { kind: "tool" }>): void {
  if (!hooked.has(project)) return;
  const status = useAgent.getState().status[project] ?? "idle";
  // Con un diálogo en pantalla manda la pantalla.
  if (status === "waiting" || status === "working") return;
  // Terminó la herramienta que pedía permiso: arrancó antes que el pedido. Una posterior es de un
  // subagente en paralelo, y el permiso sigue esperando.
  const endedSince = (useAgent.getState().activity[project]?.since ?? 0) / 1000;
  const isAnswered = msg.tool === null && isAsking(project) && endedSince <= (lastEventAt.get(project) ?? 0);
  const isNewer = msg.tool !== null && msg.agent === null && msg.since > (lastEventAt.get(project) ?? 0);
  if (!isAnswered && !isNewer) return;
  if (!workStarted.has(project)) {
    workStarted.set(project, Date.now());
    useAgent.setState((s) => ({ turnStart: { ...s.turnStart, [project]: Date.now() } }));
  }
  setReason(project, null);
  useAgent.getState().setStatus(project, "working");
  watchSilence(project);
}

export function handleBridgeMsg(msg: BridgeMsg, isReplay = false): void {
  const owner = ptyProject.get(msg.pty);
  // Codex no manda avisos: es uno tardío del Claude que se cerró en esa misma terminal.
  const project = owner && agentName(owner) === AGENT_NAME.codex ? undefined : owner;
  if (msg.kind === "tool") {
    if (!project) return;
    if (!isReplay) correctFromTool(project, msg);
    if (msg.tool === "Bash" && msg.target && isGitPush(msg.target)) watchCiAfterPush(project);
    useAgent.setState((s) => ({
      activity: msg.tool
        ? { ...s.activity, [project]: { tool: msg.tool, target: msg.target, agent: msg.agent, since: msg.since * 1000 } }
        : without(s.activity, project),
    }));
    return;
  }
  if (msg.kind === "subagents") {
    if (!project) return;
    useAgent.setState((s) => ({
      subagents: msg.list.length > 0 ? { ...s.subagents, [project]: msg.list } : without(s.subagents, project),
    }));
    return;
  }
  if (msg.kind === "status") {
    // Lo repetido al abrir puede ser de ayer o de otra cuenta: no dice cuánto te queda hoy.
    if (!isReplay && (msg.fiveHourPct != null || msg.sevenDayPct != null)) {
      const { fiveHourPct, fiveHourResets, sevenDayPct, sevenDayResets } = msg;
      const report = { fiveHourPct, fiveHourResets, sevenDayPct, sevenDayResets, at: Date.now() };
      useAgent.setState((s) => ({ limits: mergeLimits(s.limits, report) }));
    }
    if (!project) return;
    const meter: ClaudeMeter = {
      model: msg.model,
      contextPct: msg.contextPct,
      costUsd: msg.costUsd,
      linesAdded: msg.linesAdded,
      linesRemoved: msg.linesRemoved,
    };
    useAgent.setState((s) => ({ meter: { ...s.meter, [project]: meter } }));
    // La statusline solo corre con Claude vivo: cubre un `start` que llegó antes que el watcher.
    setHooked(project, true);
    return;
  }
  // Los pedidos entre agentes los maneja peers.ts.
  if (msg.kind === "peer") return;
  if (project) onEvent(project, msg, isReplay);
}

/**
 * Los hooks dicen que Claude está vivo en `project`, pero un Claude que muere de golpe
 * (kill, crash) no dispara SessionEnd. La verdad es el proceso en primer plano de la
 * terminal: si ya no es Claude, se da la sesión por terminada. `null` (no se sabe) no toca nada.
 */
export async function reconcileAgent(project: string, isClaudeAlive: () => Promise<boolean | null>): Promise<void> {
  if (!hooked.has(project)) return;
  if ((await isClaudeAlive()) === false && hooked.has(project)) {
    onEvent(project, { kind: "event", pty: -1, event: "end", ts: 0, message: null });
  }
}

function reconcileFromTerminal(project: string): void {
  const path = useJig.getState().config?.projects.find((p) => p.name === project)?.path;
  if (!path) return;
  reconcileAgent(project, () => claudeForeground(path)).catch((e: unknown) => console.warn("[agent] reconciliar", e));
}

/** Al volver a la ventana: cada proyecto "con Claude vivo" se contrasta con su terminal. */
export function reconcileAgents(): void {
  for (const project of hooked) reconcileFromTerminal(project);
}
