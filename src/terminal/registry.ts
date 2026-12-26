/**
 * Terminal principal de cada proyecto, para escribirle desde afuera (ej.
 * "Mencionar en Claude" desde el editor). La registra TerminalPane cuando su
 * PTY está lista y la saca al cerrarse.
 */
type Writer = (text: string) => void;
/** Proceso en primer plano de la terminal (`claude`, `zsh`…), o null si no se sabe. */
type Foreground = () => Promise<string | null>;

const writers = new Map<string, Writer>();
const focusers = new Map<string, () => void>();
const foregrounds = new Map<string, Foreground>();

export function registerMainTerminal(
  projectPath: string,
  write: Writer,
  focus: () => void,
  foreground: Foreground,
): () => void {
  writers.set(projectPath, write);
  focusers.set(projectPath, focus);
  foregrounds.set(projectPath, foreground);
  return () => {
    if (writers.get(projectPath) === write) writers.delete(projectPath);
    if (focusers.get(projectPath) === focus) focusers.delete(projectPath);
    if (foregrounds.get(projectPath) === foreground) foregrounds.delete(projectPath);
  };
}

/** Claude corre como `claude` (instalador nativo) o como `node …/claude`. */
export function isClaudeProcess(name: string | null): boolean {
  return name !== null && /claude|node/i.test(name);
}

/** Un agente que recibe mensajes: Claude o Codex. */
export const isAgentProcess = (name: string | null): boolean =>
  isClaudeProcess(name) || (name !== null && /(^|\/)codex$/i.test(name));

/** Un shell esperando un comando (con o sin ruta; los de login llevan `-` adelante: `-zsh`). */
export function isShellProcess(name: string | null): boolean {
  return name !== null && /(^|\/)-?(zsh|bash|fish|sh|nu)$/.test(name);
}

/**
 * Saca lo que podría romper el mensaje o colarse como teclas: secuencias ANSI
 * (logs de CI con colores, un `\x1b[201~` que cerraría el paste) y caracteres
 * de control. Deja saltos de línea y tabs.
 */
export function sanitizeForPaste(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** Escribe en el input de Claude sin mandar Enter (el usuario termina el mensaje). */
export function sendToClaude(projectPath: string, text: string): boolean {
  const write = writers.get(projectPath);
  if (!write) return false;
  write(sanitizeForPaste(text));
  focusers.get(projectPath)?.();
  return true;
}

/** `src/a.ts:10-20 ` (o `src/a.ts ` sin selección): Claude lo entiende como referencia. */
export function mentionText(relativePath: string, startLine?: number, endLine?: number): string {
  const quoted = /\s/.test(relativePath) ? `"${relativePath}"` : relativePath;
  if (!startLine) return `${quoted} `;
  return endLine && endLine !== startLine ? `${quoted}:${startLine}-${endLine} ` : `${quoted}:${startLine} `;
}

/** ¿Claude está en primer plano en la terminal del proyecto? */
export async function isClaudeReady(projectPath: string): Promise<boolean> {
  const foreground = foregrounds.get(projectPath);
  return foreground ? isClaudeProcess(await foreground()) : false;
}

/** ¿Hay un agente (Claude o Codex) en primer plano en la terminal del proyecto? */
export async function isAgentReady(projectPath: string): Promise<boolean> {
  return isAgentProcess((await foregrounds.get(projectPath)?.()) ?? null);
}

/** Como `isClaudeReady`, pero distingue "no es Claude" (`false`) de "no se sabe" (`null`). */
export async function claudeForeground(projectPath: string): Promise<boolean | null> {
  const name = (await foregrounds.get(projectPath)?.()) ?? null;
  return name === null ? null : isClaudeProcess(name);
}

/** Bracketed paste: los saltos de línea quedan dentro del mensaje en vez de enviarse como Enter. */
const asPaste = (text: string): string => `\x1b[200~${sanitizeForPaste(text)}\x1b[201~`;

/** Deja un texto de varias líneas en el input del agente, sin enviarlo ni mover el foco. */
export function pasteToAgent(projectPath: string, text: string): boolean {
  const write = writers.get(projectPath);
  write?.(asPaste(text));
  return write !== undefined;
}

/**
 * Manda un mensaje completo al agente (Claude o Codex): lo pega y después Enter.
 * Antes hay que esperar `isAgentReady` (si ya salió, ese Enter ejecutaría el texto en el shell) y
 * recién después mirar que no haya un borrador ni un diálogo. No espera nada adentro, a propósito:
 * en esa pausa podrías empezar a escribir, y el Enter mandaría lo tuyo mezclado.
 */
export function submitToAgent(projectPath: string, text: string, shouldFocus = true): boolean {
  const write = writers.get(projectPath);
  if (!write) return false;
  write(asPaste(text));
  // El Enter va aparte: si llega pegado al paste, algunas versiones lo toman como parte del texto.
  setTimeout(() => write("\r"), 60);
  // Un pedido entre agentes llega en segundo plano: no te saca de donde estás.
  if (shouldFocus) focusers.get(projectPath)?.();
  return true;
}
