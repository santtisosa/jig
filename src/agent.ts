import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { checkpointCreate, errorText } from "./api";
import { useGit } from "./gitStore";
import { useJig } from "./store";

/**
 * Estado del agente por proyecto, inferido de la salida de su terminal principal:
 * Claude Code redibuja (spinner, tokens) mientras trabaja y queda en silencio
 * cuando espera input. Silencio después de trabajar un rato = "te necesita".
 */
export type AgentStatus = "idle" | "working" | "attention";

/** Sin salida por este tiempo = terminó o espera input. */
const QUIET_MS = 2500;
/** Ráfagas más cortas que esto (eco del teclado, redibujos) no cuentan como trabajo. */
const MIN_WORK_MS = 4000;

interface AgentState {
  status: Record<string, AgentStatus>;
  /** Cuándo terminó el último turno de Claude en cada proyecto (ms). */
  lastTurnEnd: Record<string, number>;
  setStatus: (project: string, status: AgentStatus) => void;
}

export const useAgent = create<AgentState>()((set) => ({
  status: {},
  lastTurnEnd: {},
  setStatus: (project, status) =>
    set((s) => (s.status[project] === status ? s : { status: { ...s.status, [project]: status } })),
}));

/** Salida dentro de esta ventana después de teclear es eco/redibujo, no trabajo. */
const ECHO_WINDOW_MS = 300;

const lastInput = new Map<string, number>();
const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
const workStarted = new Map<string, number>();

async function notify(project: string): Promise<void> {
  try {
    const isGranted = (await isPermissionGranted()) || (await requestPermission()) === "granted";
    if (isGranted) sendNotification({ title: project, body: "Claude terminó y está esperando." });
  } catch (e) {
    console.warn("[agent] no pude notificar", e);
  }
}

function finish(project: string): void {
  quietTimers.delete(project);
  const startedAt = workStarted.get(project) ?? Date.now();
  workStarted.delete(project);
  const { activeProject, prefs } = useJig.getState();
  const isWatching = activeProject === project && document.hasFocus();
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

/** La terminal principal de `project` recibió salida. */
export function reportActivity(project: string): void {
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
    useAgent.getState().setStatus(project, "idle");
  }
}

/** La terminal principal se cerró (relanzar, renombrar, quitar): sin avisos fantasma. */
export function resetAgent(project: string): void {
  clearTimeout(quietTimers.get(project));
  quietTimers.delete(project);
  workStarted.delete(project);
  useAgent.getState().setStatus(project, "idle");
}

/** Proyecto renombrado en Ajustes: el estado sigue al nuevo nombre. */
export function renameAgent(from: string, to: string): void {
  const status = useAgent.getState().status[from];
  resetAgent(from);
  if (status) useAgent.getState().setStatus(to, status);
}

/** Dock: cuántos proyectos te están esperando (sin número si ninguno). */
export function syncDockBadge(): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => {};
  let last = 0;
  return useAgent.subscribe((s) => {
    const waiting = Object.values(s.status).filter((st) => st === "attention").length;
    if (waiting === last) return;
    last = waiting;
    void getCurrentWindow()
      .setBadgeCount(waiting > 0 ? waiting : undefined)
      .catch((e: unknown) => console.warn("[agent] badge", e));
  });
}
