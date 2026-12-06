import { create } from "zustand";

import { errorText, harnessDiscard, harnessWatch, type HarnessRun } from "../api";
import { toast } from "../ui/toast";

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
      const exists = s.runs.some((r) => r.id === run.id);
      return { runs: exists ? s.runs.map((r) => (r.id === run.id ? run : r)) : [run, ...s.runs] };
    }),
  remove: (id) => set((s) => ({ runs: s.runs.filter((r) => r.id !== id) })),
}));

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
