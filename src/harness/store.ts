import { create } from "zustand";

import { errorText, harnessDiscard, harnessWatch, type HarnessRun } from "../api";
import { toast } from "../ui/toast";
import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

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

export async function discardRun(run: HarnessRun): Promise<void> {
  try {
    await harnessDiscard(run.id);
    useHarness.getState().remove(run.id);
    toast.ok("Tarea descartada", run.worktree ? "Se borraron su worktree y su rama." : undefined);
  } catch (e) {
    toast.error("No pude descartarla", errorText(e));
  }
}
