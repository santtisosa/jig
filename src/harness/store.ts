import { create } from "zustand";

import { errorText, harnessDiscard, harnessWatch, saveConfig, type HarnessRun } from "../api";
import { applyConfig } from "../boot";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

/** Lo que va en "Para revisar": terminó, falló o se detuvo. */
export const REVIEW_STATUSES: HarnessRun["status"][] = ["review", "failed", "stopped"];

interface HarnessStore {
  runs: HarnessRun[];
  isReady: boolean;
  /** No se pudo conectar con el backend: el tablero vacío no significa "nada corriendo". */
  error: string | null;
  upsert: (run: HarnessRun) => void;
  remove: (id: string) => void;
}

export const useHarness = create<HarnessStore>()((set) => ({
  runs: [],
  isReady: false,
  error: null,
  upsert: (run) =>
    set((s) => {
      const prev = s.runs.find((r) => r.id === run.id);
      if (prev?.status === "running" && run.status !== "running") announce(run);
      return { runs: prev ? s.runs.map((r) => (r.id === run.id ? run : r)) : [run, ...s.runs] };
    }),
  remove: (id) => set((s) => ({ runs: s.runs.filter((r) => r.id !== id) })),
}));

/** Una tarea terminó: aviso en la app y, si no estás mirando Jig, también de macOS. */
function announce(run: HarnessRun): void {
  const title = run.status === "review" ? "Tarea lista para revisar" : run.status === "failed" ? "La tarea falló" : "Tarea detenida";
  const body = `${run.title} · ${run.project_name}`;
  if (run.status === "failed") toast.error(title, run.error ?? body);
  else toast.ok(title, body);
  if (document.hasFocus()) return;
  void (async () => {
    try {
      if (await isPermissionGranted()) sendNotification({ title, body });
    } catch (e) {
      console.warn("[harness] notificación", e);
    }
  })();
}

/**
 * La foto inicial se saca antes que los avisos que ya llegaron por el canal mientras viajaba:
 * para una misma tarea gana el aviso (más nuevo), no la foto.
 */
export function mergeSnapshot(snapshot: HarnessRun[], live: HarnessRun[]): HarnessRun[] {
  const liveById = new Map(live.map((r) => [r.id, r]));
  const known = new Set(snapshot.map((r) => r.id));
  return [...live.filter((r) => !known.has(r.id)), ...snapshot.map((r) => liveById.get(r.id) ?? r)];
}

/** Se conecta una vez al arrancar: el tablero y la barra lateral se actualizan solos. */
export function startHarnessWatch(): void {
  harnessWatch((run) => useHarness.getState().upsert(run))
    .then((snapshot) => useHarness.setState((s) => ({ runs: mergeSnapshot(snapshot, s.runs), isReady: true, error: null })))
    .catch((e: unknown) => {
      useHarness.setState({ isReady: true, error: errorText(e) });
      console.warn("[harness]", errorText(e));
    });
}

/** Devuelve "unmerged" si la rama tiene commits sin mergear (la UI ofrece descartar igual). */
export async function discardRun(run: HarnessRun, force = false): Promise<"ok" | "unmerged" | "error"> {
  try {
    await harnessDiscard(run.id, force);
    await forgetRunProject(run);
    useHarness.getState().remove(run.id);
    toast.ok("Tarea descartada", run.worktree ? "Se borraron su worktree y su rama." : undefined);
    return "ok";
  } catch (e) {
    const text = errorText(e);
    if (text.includes("commits que no están")) {
      toast.error("Tiene commits sin mergear", "Tocá «Descartar igual» si ya no te sirven.");
      return "unmerged";
    }
    toast.error("No pude descartarla", text);
    return "error";
  }
}

/** Si la tarea se abrió como proyecto ("Revisar en Jig"), se saca de la lista. */
async function forgetRunProject(run: HarnessRun): Promise<void> {
  const config = useJig.getState().config;
  if (!config || !run.worktree) return;
  const stale = config.projects.filter((p) => p.path === run.cwd);
  if (stale.length === 0) return;
  const saved = await saveConfig({ ...config, projects: config.projects.filter((p) => p.path !== run.cwd) });
  applyConfig(saved);
}
