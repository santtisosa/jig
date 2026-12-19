import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { needOf } from "./agentState";
import { checkpointCreate, errorText } from "./api";
import { isGitPush, watchCiAfterPush } from "./ciWatch";
import { useGit } from "./gitStore";
import { parseInstant } from "./lib/time";
import { useJig } from "./store";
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
  setStatus: (project, status) =>
    set((s) => (s.status[project] === status ? s : { status: { ...s.status, [project]: status } })),
}));

/** Salida dentro de esta ventana después de teclear es eco/redibujo, no trabajo. */
const ECHO_WINDOW_MS = 300;

const lastInput = new Map<string, number>();
const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
const workStarted = new Map<string, number>();

async function notify(project: string, body = "Claude terminó y está esperando."): Promise<void> {
  try {
    const isGranted = (await isPermissionGranted()) || (await requestPermission()) === "granted";
    if (isGranted) sendNotification({ title: project, body });
  } catch (e) {
    console.warn("[agent] no pude notificar", e);
  }
}

/** Proyecto cuya terminal está a la vista: en Agentes, Harness o Ajustes no se ve ninguna. */
const shownProject = (s: ReturnType<typeof useJig.getState>): string | null =>
  s.route === "workspace" ? s.activeProject : null;

/** ¿Estás mirando la terminal de `project` ahora? Entonces no hace falta avisarte. */
function isWatched(project: string): boolean {
  return shownProject(useJig.getState()) === project && document.hasFocus();
}

function finish(project: string): void {
  quietTimers.delete(project);
  const startedAt = workStarted.get(project) ?? Date.now();
  workStarted.delete(project);
  const { prefs } = useJig.getState();
  const isWatching = isWatched(project);
  const didRealWork = Date.now() - startedAt - QUIET_MS >= MIN_WORK_MS;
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
/** Un checkpoint por turno como mucho cada tanto (Enter repetidos, correcciones rápidas). */
const SNAPSHOT_MIN_GAP_MS = 20_000;
const lastSnapshot = new Map<string, number>();

/** Se llama cuando el usuario manda un mensaje a Claude (Enter o compositor). */
export function snapshotBeforeTurn(project: string): void {
  const now = Date.now();
  if (now - (lastSnapshot.get(project) ?? 0) < SNAPSHOT_MIN_GAP_MS) return;
  lastSnapshot.set(project, now);
  const repos = useGit.getState().byProject[project]?.repos ?? [];
  const label = `Antes del turno de Claude · ${new Date().toLocaleTimeString("es-UY", { hour: "2-digit", minute: "2-digit" })}`;
  for (const repo of repos) {
    checkpointCreate(repo.root, label).catch((e: unknown) => console.warn("[checkpoint]", errorText(e)));
  }
}

/** El usuario tecleó en la terminal principal de `project`. */
export function reportInput(project: string): void {
  lastInput.set(project, Date.now());
}

/**
 * Con hooks, el fin del turno lo marca Stop. Pero cortar con Esc no dispara
 * ningún hook: si Claude "trabaja" y la terminal queda en silencio este tiempo
 * (mientras trabaja siempre redibuja el spinner), se lo da por cortado.
 */
const HOOKED_SILENCE_MS = 12_000;
const silenceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function watchSilence(project: string): void {
  clearTimeout(silenceTimers.get(project));
  silenceTimers.set(
    project,
    setTimeout(() => {
      silenceTimers.delete(project);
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
    setReason(project, title || null);
    if (status !== "waiting") useAgent.getState().setStatus(project, "waiting");
    return;
  }
  if (status !== "waiting") return;
  // Contestaste: si el turno sigue (ej. aprobaste un permiso), sigue trabajando.
  pendingWhileWatching.delete(project);
  setReason(project, null);
  useAgent.getState().setStatus(project, workStarted.has(project) ? "working" : "idle");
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
  const isEcho = Date.now() - (lastInput.get(project) ?? 0) < ECHO_WINDOW_MS;
  if (isEcho && !workStarted.has(project)) return;
  if (!workStarted.has(project)) workStarted.set(project, Date.now());
  useAgent.getState().setStatus(project, "working");
  clearTimeout(quietTimers.get(project));
  quietTimers.set(project, setTimeout(() => finish(project), QUIET_MS));
}

/** Al mirar el proyecto, el aviso ya se vio. */
export function acknowledge(project: string): void {
  if (useAgent.getState().status[project] === "attention") {
    // Un permiso aprobado no termina el turno: Claude sigue trabajando.
    useAgent.getState().setStatus(project, workStarted.has(project) ? "working" : "idle");
    useAgent.setState((s) => {
      const { [project]: _seen, ...reason } = s.reason;
      return { reason };
    });
  }
}

/** La terminal principal se cerró (relanzar, renombrar, quitar): sin avisos fantasma. */
export function resetAgent(project: string): void {
  clearTurn(project);
  setHooked(project, false);
  pendingWhileWatching.delete(project);
  clearTimeout(silenceTimers.get(project));
  silenceTimers.delete(project);
  useAgent.setState((s) => {
    const { [project]: _meter, ...meter } = s.meter;
    const { [project]: _reason, ...reason } = s.reason;
    return { meter, reason };
  });
  clearTimeout(quietTimers.get(project));
  quietTimers.delete(project);
  workStarted.delete(project);
  useAgent.getState().setStatus(project, "idle");
}

/** Proyecto renombrado en Ajustes: el estado sigue al nuevo nombre. */
export function renameAgent(from: string, to: string): void {
  const status = useAgent.getState().status[from];
  for (const [pty, project] of ptyProject) if (project === from) ptyProject.set(pty, to);
  if (hooked.has(from)) setHooked(to, true);
  resetAgent(from);
  if (status) useAgent.getState().setStatus(to, status);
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

/** Proyecto (o bot) cuya terminal principal es `pty`. */
/** `hooked` + su copia en el store (solo cuando cambia: los eventos llegan seguido). */
function setHooked(project: string, isOn: boolean): void {
  if (hooked.has(project) === isOn) return;
  if (isOn) hooked.add(project);
  else hooked.delete(project);
  useAgent.setState((s) => ({ live: { ...s.live, [project]: isOn } }));
}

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
      event: "start" | "prompt" | "stop" | "notification" | "end";
      ts: number;
      message: string | null;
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

function setReason(project: string, text: string | null): void {
  useAgent.setState((s) => {
    const { [project]: _old, ...rest } = s.reason;
    return { reason: text ? { ...rest, [project]: text } : rest };
  });
}

/** Proyectos con un permiso pendiente que se pidió mientras los mirabas. */
const pendingWhileWatching = new Set<string>();

/** Claude avisa "necesita permiso" o "te espera": siempre es para vos. */
function needsYou(project: string, message: string | null): void {
  const { prefs } = useJig.getState();
  const isWatching = isWatched(project);
  setReason(project, message);
  if (isWatching) {
    // Si te vas sin contestar, el aviso aparece igual (ver watchFocusLoss).
    pendingWhileWatching.add(project);
    return;
  }
  useAgent.getState().setStatus(project, "attention");
  if (prefs.notifyWhenDone) void notify(project, message ?? "Claude te está esperando.");
}

/**
 * `isReplay`: el evento es el último que quedó escrito mientras Jig estaba cerrado (herdr),
 * no algo que pasa ahora. Sirve para saber en qué quedó Claude, pero no avisa ni inventa
 * horarios: un `stop` de ayer no es "Claude terminó" recién.
 */
function onEvent(project: string, event: string, message: string | null, isReplay = false): void {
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
  // Cualquier evento después de un permiso significa que ya se contestó.
  pendingWhileWatching.delete(project);
  if (event === "start") return;
  if (event === "prompt") {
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
  if (event === "notification") {
    // Un permiso viejo puede estar contestado: si sigue en pantalla lo ve reportScreen.
    if (!isReplay) needsYou(project, message);
    return;
  }
  // stop: el turno terminó de verdad (no hace falta adivinar con silencios).
  workStarted.delete(project);
  clearTurn(project);
  setReason(project, null);
  if (isReplay) {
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
  if (prefs.notifyWhenDone) void notify(project);
}

export function handleBridgeMsg(msg: BridgeMsg, isReplay = false): void {
  const project = ptyProject.get(msg.pty);
  if (msg.kind === "tool") {
    if (!project) return;
    // Claude volvió a usar herramientas: el permiso que pedía ya se contestó.
    pendingWhileWatching.delete(project);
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
    if (msg.fiveHourPct != null || msg.sevenDayPct != null) {
      useAgent.setState({
        limits: {
          fiveHourPct: msg.fiveHourPct,
          fiveHourResets: msg.fiveHourResets,
          sevenDayPct: msg.sevenDayPct,
          sevenDayResets: msg.sevenDayResets,
          at: Date.now(),
        },
      });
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
  if (project) onEvent(project, msg.event, msg.message, isReplay);
}

/**
 * Los hooks dicen que Claude está vivo en `project`, pero un Claude que muere de golpe
 * (kill, crash) no dispara SessionEnd. La verdad es el proceso en primer plano de la
 * terminal: si ya no es Claude, se da la sesión por terminada. `null` (no se sabe) no toca nada.
 */
export async function reconcileAgent(project: string, isClaudeAlive: () => Promise<boolean | null>): Promise<void> {
  if (!hooked.has(project)) return;
  if ((await isClaudeAlive()) === false && hooked.has(project)) onEvent(project, "end", null);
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

/**
 * Un permiso pedido mientras mirabas el proyecto no avisa. Si te vas a otro
 * proyecto, a otra vista o a otra app sin contestar, se marca como "te espera".
 */
export function watchFocusLoss(): () => void {
  const raise = (project: string) => {
    if (!pendingWhileWatching.delete(project)) return;
    useAgent.getState().setStatus(project, "attention");
  };
  const unsubscribe = useJig.subscribe((s, prev) => {
    const before = shownProject(prev);
    if (before && shownProject(s) !== before) raise(before);
  });
  const onBlur = () => {
    const active = useJig.getState().activeProject;
    if (active) raise(active);
  };
  window.addEventListener("blur", onBlur);
  return () => {
    unsubscribe();
    window.removeEventListener("blur", onBlur);
  };
}
