import type { IDisposable, Terminal } from "@xterm/xterm";

import { scrolledSelection, type Point, type Row, type ScrolledSelection } from "./scrolledSelection";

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

/** Con el mouse pasado el borde mientras arrastrás, cada cuánto se mueve la historia. */
const EDGE_INTERVAL_MS = 50;
/** Cada tantos píxeles más allá del borde, un paso más por tanda. */
const EDGE_PX_PER_NOTCH = 30;
const MAX_EDGE_NOTCHES = 4;

/**
 * Pasos de rueda para llegar al final desde cualquier lado: herdr no dice dónde está parado.
 * ponytail: alcanza para unas 9.000 filas de historia (3 por paso); subirlo si alguna es más larga.
 */
const NOTCHES_TO_END = 3000;

export interface MouseOverride extends IDisposable {
  /** Baja al final de la historia, esté en xterm o en la app (herdr). No escribe nada en el input. */
  scrollToEnd(): void;
  /** La selección que se movió con la historia, o `null` si alcanza con la de xterm. */
  selection(): ScrolledSelection | null;
}

/**
 * Arrastrar selecciona aunque la app pida el mouse (herdr lo pide siempre): xterm ignora el
 * pedido y a la app, en SGR y mientras lo tenga pedido, solo le llegan la rueda y los clics
 * simples (soltar en la misma celda sin haber seleccionado), así los botones de la app andan.
 * ponytail: no se mandan arrastres ni movimiento (1002/1003); agregarlos si una app los necesita.
 * ponytail: un DECSET que mezcla mouse con otros modos (`?1049;1000h`) pasa entero y activa
 * la captura; herdr los manda por separado. Partirlo si alguna app los mezcla.
 */
export function keepMouseForSelection(term: Terminal, send: (data: string) => void): MouseOverride {
  let wantsMouse = false;
  /** Una selección que ya se movió con la historia de la app: desde ahí la lleva Jig, no xterm. */
  let scrolled: ScrolledSelection | null = null;
  let isPainting = false;
  /** Último lugar del mouse mientras arrastrás. */
  let dragAt: MouseEvent | null = null;
  let edgeTimer: ReturnType<typeof setInterval> | undefined;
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
  const viewTop = () => term.buffer.active.viewportY;
  const drop = () => {
    scrolled?.stop();
    scrolled = null;
    clearInterval(edgeTimer);
    edgeTimer = undefined;
  };
  const paint = (range: { start: Point; end: Point } | null) => {
    isPainting = true;
    if (range) {
      const end = Math.min(range.end.x, term.cols);
      term.select(range.start.x, viewTop() + range.start.y, (range.end.y - range.start.y) * term.cols + end - range.start.x);
    } else term.clearSelection();
    isPainting = false;
  };
  const read = (): Row[] =>
    Array.from({ length: term.rows }, (_, i) => {
      const line = term.buffer.active.getLine(viewTop() + i);
      return Array.from({ length: term.cols }, (_cell, x) => {
        const cell = line?.getCell(x);
        // La segunda mitad de un carácter ancho no tiene texto propio.
        return cell?.getWidth() === 0 ? "" : cell?.getChars() || " ";
      });
    });
  /** Toma la selección que hay (o la que recién empieza en `down`) para poder moverla. */
  const takeOver = (down: { col: number; row: number } | null): ScrolledSelection | null => {
    const at = term.getSelectionPosition();
    const start = at ? { x: at.start.x, y: at.start.y - viewTop() } : down && { x: down.col - 1, y: down.row - 1 };
    if (!start) return null;
    const end = at ? { x: at.end.x, y: at.end.y - viewTop() } : start;
    // Arrastrando, la punta quieta es la de donde apretaste.
    // En la misma fila no alcanza con que empiece antes: un doble clic elige la palabra entera.
    const isBackward =
      down !== null &&
      (start.y < down.row - 1 || (end.y === down.row - 1 && start.x < down.col - 1 && end.x <= down.col));
    const scroll = (notches: number) => {
      const [col, row] = [Math.ceil(term.cols / 2), Math.ceil(term.rows / 2)];
      send(wheelSequence(notches < 0, col, row).repeat(Math.abs(notches)));
    };
    const onLost = () => {
      drop();
      term.clearSelection();
    };
    const [fixed, moving] = isBackward ? [end, start] : [start, end];
    return scrolledSelection({ read, paint, scroll, onLost }, fixed, moving);
  };
  /** Punta de la selección bajo el mouse; pasado el borde, la fila entera (como xterm). */
  const pointAt = (e: MouseEvent, screen: DOMRect): Point => {
    if (e.clientY < screen.top) return { x: 0, y: 0 };
    if (e.clientY >= screen.bottom) return { x: term.cols, y: term.rows - 1 };
    const x = Math.round(((e.clientX - screen.left) * term.cols) / screen.width);
    return { x: Math.min(term.cols, Math.max(0, x)), y: cellAt(e.clientX, e.clientY, screen, term.cols, term.rows).row - 1 };
  };
  /** Pasos por tanda con el mouse pasado el borde: más lejos, más rápido. 0 = está adentro. */
  const edgeSpeed = (e: MouseEvent, screen: DOMRect): number => {
    const past = e.clientY < screen.top ? e.clientY - screen.top : Math.max(0, e.clientY - screen.bottom + 1);
    return Math.sign(past) * Math.min(MAX_EDGE_NOTCHES, Math.ceil(Math.abs(past) / EDGE_PX_PER_NOTCH));
  };
  const scrollAtEdge = () => {
    const screen = screenRect();
    const speed = dragAt && screen ? edgeSpeed(dragAt, screen) : 0;
    if (speed !== 0 && scrolled?.isIdle()) scrolled.scrollBy(speed);
  };
  // Lo que cambia la selección sin pasar por acá (escribir la borra, un doble clic hace otra) la suelta.
  const changed = term.onSelectionChange(() => {
    if (scrolled && !isPainting) drop();
  });
  // Fuera de la vista xterm no tiene nada que borrar, y no avisa: escribir la suelta igual.
  const typed = term.onKey(drop);
  const parsed = term.onWriteParsed(() => scrolled?.update());
  const resized = term.onResize(() => {
    if (!scrolled) return;
    drop();
    term.clearSelection();
  });
  term.attachCustomWheelEventHandler((e) => {
    const screen = screenRect();
    if (!wantsMouse || !screen) return true;
    const cellHeight = screen.height / term.rows;
    pending += e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * cellHeight;
    const steps = Math.trunc(pending / cellHeight);
    if (steps === 0) return false;
    pending -= steps * cellHeight;
    // Con algo elegido (o a medio elegir), lo elegido se mueve junto con el texto.
    if (!scrolled && (downCell || term.hasSelection())) {
      scrolled = takeOver(downCell);
      if (downCell) scrolled?.point(pointAt(e, screen));
    }
    if (scrolled) {
      scrolled.scrollBy(steps);
      return false;
    }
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
    // Otro botón (el menú para copiar) no la suelta.
    if (e.button === 0 && isInside) drop();
  };
  const onMove = (e: MouseEvent) => {
    const screen = screenRect();
    if (!wantsMouse || !downCell || !screen) return;
    dragAt = e;
    if (!scrolled) {
      if (edgeSpeed(e, screen) === 0) return;
      scrolled = takeOver(downCell);
    }
    scrolled?.point(pointAt(e, screen));
    edgeTimer ??= setInterval(scrollAtEdge, EDGE_INTERVAL_MS);
  };
  const onUp = (e: MouseEvent) => {
    const start = downCell;
    downCell = null;
    dragAt = null;
    clearInterval(edgeTimer);
    edgeTimer = undefined;
    scrolled?.point(null);
    if (scrolled) return;
    if (!wantsMouse || !start || e.button !== 0 || term.hasSelection()) return;
    const end = cellOf(e);
    if (end && end.col === start.col && end.row === start.row) send(clickSequence(end.col, end.row));
  };
  // En la ventana: term.element todavía no existe (se llama antes de term.open) y soltar fuera
  // de la terminal también cierra el gesto.
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", onUp, true);
  return {
    selection: () => scrolled,
    scrollToEnd: () => {
      if (wantsMouse) send(wheelSequence(false, 1, 1).repeat(NOTCHES_TO_END));
      else term.scrollToBottom();
    },
    dispose: () => {
      drop();
      for (const listener of [on, off, changed, typed, parsed, resized]) listener.dispose();
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
    },
  };
}
