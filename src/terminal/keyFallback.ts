/**
 * Teclas sin dueño → terminal. En el WebView de macOS (WebKit) un clic en cualquier botón
 * deja el foco en `<body>`; lo mismo al cerrar la paleta o volver de Agentes/Ajustes. En
 * iTerm o Warp la terminal siempre recibe el teclado: acá, si nadie tiene el foco, también.
 */
import type { KeyLike } from "./macKeys";

/** Diálogos y menús abiertos: mientras haya uno, el teclado es suyo (Esc lo cierra). */
const OVERLAYS = '.sheet-backdrop, [role="dialog"], [role="menu"]';
const TERMINAL_INPUT = ".xterm-helper-textarea";
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);

export interface KeyContext {
  /** Vista de trabajo a la vista y sin paleta. */
  isTerminalScreen: boolean;
  /** Algún elemento tiene el foco (un input, Monaco, la terminal, un divisor). */
  hasFocusOwner: boolean;
  hasOverlay: boolean;
}

/**
 * Qué hacer con una tecla que nadie va a recibir:
 * - `none`: no es para la terminal (hay dueño, es ⌘algo, es solo un modificador).
 * - `focus`: alcanza con enfocar la terminal; el carácter lo escribe el navegador ahí
 *   (letras, acentos y Option+2 = @ llegan por `keypress`/`input`, no por `keydown`).
 * - `redispatch`: flechas, Tab, Enter, Ctrl+letra… xterm los resuelve en `keydown`,
 *   que ya salió hacia `<body>`: hay que repetírselo a la terminal.
 */
export function keyRoute(e: KeyLike, ctx: KeyContext): "none" | "focus" | "redispatch" {
  if (!ctx.isTerminalScreen || ctx.hasFocusOwner || ctx.hasOverlay) return "none";
  // ⌘C tiene que seguir copiando una selección del panel de código; ⌘K y demás son de Jig.
  // ⌘V: con la terminal enfocada a tiempo, el pegado nativo cae en ella y pasa por el pegado
  // de xterm (bracketed paste, rutas de archivos). El resto de ⌘algo no se toca.
  const isPaste = e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "v";
  if (isPaste) return "focus";
  if (e.metaKey || MODIFIER_KEYS.has(e.key)) return "none";
  // Esc corta el turno de Claude: un Esc perdido molesta menos que un corte sin querer.
  if (e.key === "Escape") return "none";
  const isText = (e.key.length === 1 && !e.ctrlKey) || e.key === "Dead" || e.key === "Process";
  return isText ? "focus" : "redispatch";
}

let lastTerminalInput: HTMLElement | null = null;

/** Recuerda la última terminal enfocada (split o terminal extra) para devolverle el teclado. */
export function trackTerminalFocus(): () => void {
  const onFocusIn = (e: FocusEvent) => {
    if (e.target instanceof HTMLElement && e.target.matches(TERMINAL_INPUT)) lastTerminalInput = e.target;
  };
  document.addEventListener("focusin", onFocusIn);
  return () => document.removeEventListener("focusin", onFocusIn);
}

/** `getClientRects` vacío = algún ancestro está oculto (otro proyecto, panel minimizado). */
const isShown = (el: HTMLElement | null): el is HTMLElement => !!el?.isConnected && el.getClientRects().length > 0;

function terminalInput(): HTMLElement | null {
  if (isShown(lastTerminalInput)) return lastTerminalInput;
  // Sin historial (o esa terminal ya no se ve): la de Claude del proyecto activo.
  return document.querySelector<HTMLElement>(`.project-terms:not([hidden]) [data-pane="main"] ${TERMINAL_INPUT}`);
}

/**
 * Si la tecla no tiene dueño, se la da a la terminal. Devuelve `true` si la tomó.
 * `isTerminalScreen`: ver `KeyContext`.
 */
export function sendKeyToTerminal(e: KeyboardEvent, isTerminalScreen: boolean): boolean {
  const active = document.activeElement;
  const route = keyRoute(e, {
    isTerminalScreen,
    hasFocusOwner: active !== null && active !== document.body,
    hasOverlay: document.querySelector(OVERLAYS) !== null,
  });
  const target = route === "none" ? null : terminalInput();
  if (!target) return false;
  target.focus();
  if (route === "focus") return true;
  // El original iba a `<body>`: se cancela y xterm recibe una copia (lee key, keyCode y modificadores).
  e.preventDefault();
  e.stopPropagation();
  const copy = new KeyboardEvent("keydown", {
    key: e.key,
    code: e.code,
    keyCode: e.keyCode,
    ctrlKey: e.ctrlKey,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
    repeat: e.repeat,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(copy);
  return true;
}
