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
  upsert: (run: HarnessRun) => void;
  remove: (id: string) => void;
}

export const useHarness = create<HarnessStore>()((set) => ({
  runs: [],
  isReady: false,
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

/** Se conecta una vez al arrancar: el tablero y la barra lateral se actualizan solos. */
export function startHarnessWatch(): void {
  harnessWatch((run) => useHarness.getState().upsert(run))
    .then((runs) => useHarness.setState({ runs, isReady: true }))
    .catch((e: unknown) => {
      useHarness.setState({ isReady: true });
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
