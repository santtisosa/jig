import type { FileChange, RepoChanges } from "../api";
import { dirname } from "./paths";

export type StatusKind = "added" | "modified" | "deleted" | "renamed" | "conflict" | "untracked";

const KIND_BY_LETTER: Record<string, StatusKind> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  U: "conflict",
  "?": "untracked",
};

export function kindOf(letter: string): StatusKind {
  return KIND_BY_LETTER[letter] ?? "modified";
}

/** Letra que se muestra (VS Code muestra U para sin trackear; acá "U" es conflicto). */
export const LETTER: Record<StatusKind, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  conflict: "!",
  untracked: "U",
};

export const LABEL: Record<StatusKind, string> = {
  added: "Agregado",
  modified: "Modificado",
  deleted: "Borrado",
  renamed: "Renombrado",
  conflict: "En conflicto",
  untracked: "Nuevo, sin trackear",
};

/** Prioridad para decidir el color de una carpeta con varios estados adentro. */
const PRIORITY: Record<StatusKind, number> = {
  conflict: 5,
  modified: 4,
  deleted: 3,
  renamed: 2,
  added: 1,
  untracked: 1,
};

export interface StatusIndex {
  files: Map<string, StatusKind>;
  /** Carpeta → estado más importante entre sus descendientes y cuántos cambios tiene. */
  dirs: Map<string, { kind: StatusKind; count: number }>;
}

export function allFiles(repos: readonly RepoChanges[]): FileChange[] {
  return repos.flatMap((r) => r.files);
}

/** Indexa los cambios para decorar el árbol: archivo → estado, carpeta → resumen. */
export function buildStatusIndex(repos: readonly RepoChanges[], projectRoot: string): StatusIndex {
  const files = new Map<string, StatusKind>();
  const dirs = new Map<string, { kind: StatusKind; count: number }>();
  for (const change of allFiles(repos)) {
    const kind = kindOf(change.status);
    files.set(change.path, kind);
    for (let dir = dirname(change.path); dir.length >= projectRoot.length; dir = dirname(dir)) {
      const current = dirs.get(dir);
      const strongest = current && PRIORITY[current.kind] >= PRIORITY[kind] ? current.kind : kind;
      dirs.set(dir, { kind: strongest, count: (current?.count ?? 0) + 1 });
      if (dir === projectRoot) break;
    }
  }
  return { files, dirs };
}

/**
 * El repo de la caja de commit: el elegido o, si no hay, el primero con cambios. Si el elegido
 * no se puede leer no hay caja: saltar a otro haría commitear donde no era.
 */
export function pickCommitRepo(active: readonly RepoChanges[], chosen: string | null): RepoChanges | undefined {
  const mine = active.find((r) => r.root === chosen);
  if (mine) return mine.error ? undefined : mine;
  const usable = active.filter((r) => !r.error);
  return usable.find((r) => r.files.length > 0) ?? usable[0];
}

export interface Totals {
  files: number;
  added: number;
  removed: number;
}

export function totals(repos: readonly RepoChanges[]): Totals {
  return allFiles(repos).reduce<Totals>(
    (acc, f) => ({
      files: acc.files + 1,
      added: acc.added + (f.added ?? 0),
      removed: acc.removed + (f.removed ?? 0),
    }),
    { files: 0, added: 0, removed: 0 },
  );
}
