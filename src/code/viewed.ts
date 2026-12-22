import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { FileChange, RepoChanges } from "../api";
import { debouncedStorage, type DiffSide } from "../store";

/** Se recuerdan los últimos: los de ramas viejas no tienen que quedar para siempre. */
const MAX_VIEWED = 500;

interface ViewedState {
  /** Ruta → versión del archivo cuando lo marcaste. Si Claude lo vuelve a tocar, deja de valer. */
  seen: Record<string, string>;
  toggle: (change: Pick<FileChange, "path" | "version">) => void;
}

export const useViewed = create<ViewedState>()(
  persist(
    (set) => ({
      seen: {},
      toggle: ({ path, version }) =>
        set((s) => {
          // Se saca y se vuelve a poner: el orden de las claves es el de la última vez.
          const { [path]: before, ...rest } = s.seen;
          if (before === version) return { seen: rest };
          return { seen: Object.fromEntries([...Object.entries(rest), [path, version]].slice(-MAX_VIEWED)) };
        }),
    }),
    { name: "jig-viewed", version: 1, storage: debouncedStorage<Pick<ViewedState, "seen">>(), partialize: (s) => ({ seen: s.seen }) },
  ),
);

export const isViewed = (seen: Record<string, string>, change: Pick<FileChange, "path" | "version">): boolean =>
  seen[change.path] === change.version;

/** Un archivo a revisar; `side` solo si tiene partes en stage y partes sin stagear. */
export interface ReviewItem {
  change: FileChange;
  side?: DiffSide;
}

/** Con partes en los dos grupos, cada fila muestra su propio diff; si no, el diff entero. */
export const sideOf = (change: FileChange, side: DiffSide): DiffSide | undefined =>
  change.is_staged && change.is_unstaged ? side : undefined;

export const stagedOf = (repo: RepoChanges): FileChange[] => repo.files.filter((f) => f.is_staged);
export const unstagedOf = (repo: RepoChanges): FileChange[] => repo.files.filter((f) => f.is_unstaged || !f.is_staged);

/** Todo lo que hay para revisar, en el orden en que se ve en la lista. */
export function reviewItems(repos: readonly RepoChanges[]): ReviewItem[] {
  return repos.flatMap((repo) => [
    ...stagedOf(repo).map((change) => ({ change, side: sideOf(change, "staged") })),
    ...unstagedOf(repo).map((change) => ({ change, side: sideOf(change, "unstaged") })),
  ]);
}

/** El archivo que sigue (o el anterior) al que está abierto; `null` si no hay más. */
export function neighbor(items: readonly ReviewItem[], path: string, side: DiffSide | undefined, step: 1 | -1): ReviewItem | null {
  const at = items.findIndex((i) => i.change.path === path && i.side === side);
  return items[at === -1 ? (step === 1 ? 0 : items.length - 1) : at + step] ?? null;
}
