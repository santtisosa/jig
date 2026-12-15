import type { IDisposable, Terminal } from "@xterm/xterm";

/** Modos de mouse (DECSET) que piden las apps de pantalla completa, como herdr. */
const MOUSE_MODES = new Set([9, 1000, 1001, 1002, 1003, 1005, 1006, 1015, 1016]);
/** Botones de la rueda en el protocolo SGR (1006). */
const WHEEL_UP = 64;
const WHEEL_DOWN = 65;

/** Un paso de rueda en SGR, en la celda (`col`, `row`) contadas desde 1. */
export function wheelSequence(isUp: boolean, col: number, row: number): string {
  return `\x1b[<${isUp ? WHEEL_UP : WHEEL_DOWN};${col};${row}M`;
}

/** Clic izquierdo en SGR: apretar y soltar en la misma celda. */
export function clickSequence(col: number, row: number): string {
  return `\x1b[<0;${col};${row}M\x1b[<0;${col};${row}m`;
}

/** Celda (desde 1) bajo el punto (`x`, `y`) de una pantalla de `cols`×`rows` en `screen`. */
export function cellAt(
  x: number,
  y: number,
  screen: { left: number; top: number; width: number; height: number },
  cols: number,
  rows: number,
): { col: number; row: number } {
  const clamp = (n: number, max: number) => Math.min(max, Math.max(1, n));
  return {
    col: clamp(Math.floor(((x - screen.left) * cols) / screen.width) + 1, cols),
    row: clamp(Math.floor(((y - screen.top) * rows) / screen.height) + 1, rows),
  };
}

/** `true` si el DECSET/DECRST solo toca modos de mouse (se puede ignorar entero). */
export function isOnlyMouseModes(params: (number | number[])[]): boolean {
  const modes = params.flat();
  return modes.length > 0 && modes.every((m) => MOUSE_MODES.has(m));
}

/**
 * Arrastrar selecciona aunque la app pida el mouse (herdr lo pide siempre): xterm ignora el
 * pedido y a la app, en SGR y mientras lo tenga pedido, solo le llegan la rueda y los clics
 * simples (soltar en la misma celda sin haber seleccionado), así los botones de la app andan.
 * ponytail: no se mandan arrastres ni movimiento (1002/1003); agregarlos si una app los necesita.
 * ponytail: un DECSET que mezcla mouse con otros modos (`?1049;1000h`) pasa entero y activa
 * la captura; herdr los manda por separado. Partirlo si alguna app los mezcla.
 */
export function keepMouseForSelection(term: Terminal, send: (data: string) => void): IDisposable {
  let wantsMouse = false;
  // Píxeles de rueda acumulados: el trackpad manda muchos eventos chicos.
  let pending = 0;
  const handle = (isOn: boolean) => (params: (number | number[])[]) => {
    if (!isOnlyMouseModes(params)) return false;
    wantsMouse = isOn;
    return true;
  };
  const on = term.parser.registerCsiHandler({ prefix: "?", final: "h" }, handle(true));
  const off = term.parser.registerCsiHandler({ prefix: "?", final: "l" }, handle(false));
  const screenRect = () => term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
  term.attachCustomWheelEventHandler((e) => {
    const screen = screenRect();
    if (!wantsMouse || !screen) return true;
    const cellHeight = screen.height / term.rows;
    pending += e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * cellHeight;
    const steps = Math.trunc(pending / cellHeight);
    if (steps === 0) return false;
    pending -= steps * cellHeight;
    const { col, row } = cellAt(e.clientX, e.clientY, screen, term.cols, term.rows);
    send(wheelSequence(steps < 0, col, row).repeat(Math.abs(steps)));
    return false;
  });
  // Clic simple = apretar y soltar el botón izquierdo en la misma celda sin seleccionar nada.
  let downCell: { col: number; row: number } | null = null;
  const cellOf = (e: MouseEvent) => {
    const screen = screenRect();
    return screen ? cellAt(e.clientX, e.clientY, screen, term.cols, term.rows) : null;
  };
  const onDown = (e: MouseEvent) => {
    const isPlainLeft = e.button === 0 && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
    const isInside = e.target instanceof Node && !!term.element?.contains(e.target);
    downCell = isPlainLeft && isInside ? cellOf(e) : null;
  };
  const onUp = (e: MouseEvent) => {
    const start = downCell;
    downCell = null;
    if (!wantsMouse || !start || e.button !== 0 || term.hasSelection()) return;
    const end = cellOf(e);
    if (end && end.col === start.col && end.row === start.row) send(clickSequence(end.col, end.row));
  };
  // En la ventana: term.element todavía no existe (se llama antes de term.open) y soltar fuera
  // de la terminal también cierra el gesto.
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("mouseup", onUp, true);
  return {
    dispose: () => {
      on.dispose();
      off.dispose();
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mouseup", onUp, true);
    },
  };
}
