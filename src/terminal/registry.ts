/**
 * Terminal principal de cada proyecto, para escribirle desde afuera (ej.
 * "Mencionar en Claude" desde el editor). La registra TerminalPane cuando su
 * PTY está lista y la saca al cerrarse.
 */
type Writer = (text: string) => void;

const writers = new Map<string, Writer>();
const focusers = new Map<string, () => void>();

export function registerMainTerminal(projectPath: string, write: Writer, focus: () => void): () => void {
  writers.set(projectPath, write);
  focusers.set(projectPath, focus);
  return () => {
    if (writers.get(projectPath) === write) writers.delete(projectPath);
    if (focusers.get(projectPath) === focus) focusers.delete(projectPath);
  };
}

/** Escribe en el input de Claude sin mandar Enter (el usuario termina el mensaje). */
export function sendToClaude(projectPath: string, text: string): boolean {
  const write = writers.get(projectPath);
  if (!write) return false;
  write(text);
  focusers.get(projectPath)?.();
  return true;
}

/** `src/a.ts:10-20 ` (o `src/a.ts ` sin selección): Claude lo entiende como referencia. */
export function mentionText(relativePath: string, startLine?: number, endLine?: number): string {
  const quoted = /\s/.test(relativePath) ? `"${relativePath}"` : relativePath;
  if (!startLine) return `${quoted} `;
  return endLine && endLine !== startLine ? `${quoted}:${startLine}-${endLine} ` : `${quoted}:${startLine} `;
}

/**
 * Manda un mensaje completo a Claude: bracketed paste (los saltos de línea quedan
 * dentro del mensaje en vez de enviarse como Enter) y después Enter.
 */
export function sendRawToClaude(projectPath: string, text: string): boolean {
  const write = writers.get(projectPath);
  if (!write) return false;
  write(`\x1b[200~${text}\x1b[201~`);
  // El Enter va aparte: si llega pegado al paste, algunas versiones lo toman como parte del texto.
  setTimeout(() => write("\r"), 60);
  focusers.get(projectPath)?.();
  return true;
}
