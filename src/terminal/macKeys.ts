/**
 * Atajos de edición de macOS en la terminal, como "natural text editing" de iTerm y Warp:
 * xterm.js no los traduce (⌘← no manda nada; ⌥← manda `ESC[1;3D`, que Claude Code y zsh
 * no toman como "palabra anterior").
 */
export interface KeyLike {
  key: string;
  metaKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

const CMD: Record<string, string> = {
  ArrowLeft: "\x01", // inicio de línea (Ctrl+A)
  ArrowRight: "\x05", // fin de línea (Ctrl+E)
  Backspace: "\x15", // borrar hasta el inicio de la línea (Ctrl+U)
};
const OPT: Record<string, string> = {
  ArrowLeft: "\x1bb", // palabra anterior (Meta+B)
  ArrowRight: "\x1bf", // palabra siguiente (Meta+F)
  Backspace: "\x17", // borrar palabra anterior (Ctrl+W)
  Delete: "\x1bd", // borrar palabra siguiente (Meta+D)
};

/** Secuencia a mandar por la PTY para este atajo, o `null` si xterm lo maneja solo. */
export function macEditSequence(e: KeyLike): string | null {
  if (e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) return CMD[e.key] ?? null;
  if (e.altKey && !e.metaKey) return OPT[e.key] ?? null;
  return null;
}
