import { createPath, renamePath, trashPath } from "../api";
import { isInside } from "../lib/paths";
import { useJig } from "../store";
import { useDrafts } from "./drafts";

/** `path` después de mover `from` a `to`: cambia si es lo movido o está adentro. */
export function movedPath(path: string, from: string, to: string): string {
  return isInside(path, from) ? to + path.slice(from.length) : path;
}

/** Por qué no sirve el nombre, o null. Al crear se admite `carpeta/archivo`; al renombrar no. */
export function nameProblem(name: string, canNest: boolean): string | null {
  if (!name) return "Escribí un nombre";
  const parts = name.split("/");
  if (!canNest && parts.length > 1) return "El nombre no puede llevar /";
  if (parts.some((p) => p === "" || p === "." || p === "..")) return "Ese nombre no es válido";
  return null;
}

/** Borradores (cambios sin guardar) de `path` o de lo que hay adentro. */
export const draftsInside = (path: string): string[] =>
  Object.keys(useDrafts.getState().drafts).filter((p) => isInside(p, path));

const mapValues = <T, U>(record: Record<string, T>, fn: (value: T) => U): Record<string, U> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fn(value)]));

export async function createEntry(path: string, isDir: boolean): Promise<void> {
  await createPath(path, isDir);
  // El watcher también avisa, pero agrupa: así el árbol lo muestra al toque.
  useJig.getState().pushFsChanges([path]);
}

/** Renombra en disco y lleva con él las pestañas, las carpetas abiertas y los borradores. */
export async function renameEntry(from: string, to: string): Promise<void> {
  await renamePath(from, to);
  const move = (p: string) => movedPath(p, from, to);
  // Los borradores primero: la pestaña con la ruta nueva monta otro editor, que los lee.
  useDrafts.setState((s) => ({
    drafts: Object.fromEntries(Object.entries(s.drafts).map(([path, draft]) => [move(path), draft])),
  }));
  useJig.setState((s) => ({
    tabs: mapValues(s.tabs, (t) => ({
      tabs: t.tabs.map((tab) => ({ ...tab, path: move(tab.path) })),
      active: t.active && move(t.active),
    })),
    expandedDirs: mapValues(s.expandedDirs, (dirs) => dirs.map(move)),
  }));
  useJig.getState().pushFsChanges([from, to]);
}

/** A la Papelera; cierra sus pestañas y descarta sus borradores (el menú lo avisa antes). */
export async function trashEntry(path: string): Promise<void> {
  await trashPath(path);
  const s = useJig.getState();
  for (const [project, { tabs }] of Object.entries(s.tabs)) {
    for (const tab of tabs) if (isInside(tab.path, path)) s.closeTab(project, tab.path);
  }
  for (const draft of draftsInside(path)) useDrafts.getState().setDraft(draft, null);
  s.pushFsChanges([path]);
}
