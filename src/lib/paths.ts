/** Utilidades de rutas POSIX (la app es solo macOS). */

export function basename(path: string): string {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "" : path.slice(0, i);
}

/** `path` relativo a `root`; si no está adentro, la ruta completa. */
export function relative(path: string, root: string): string {
  if (path === root) return "";
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

export function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/** `/Users/x/Documents/a` → `~/Documents/a` para mostrar. */
export function tildify(path: string, home: string | null): string {
  if (!home) return path;
  return isInside(path, home) ? `~${path.slice(home.length)}` : path;
}

/** Carpeta de `path` si otro archivo de la lista se llama igual; si no, `null`. */
export function folderHint(path: string, paths: string[]): string | null {
  const name = basename(path);
  return paths.some((p) => p !== path && basename(p) === name) ? basename(dirname(path)) : null;
}
