/**
 * Selección más alta que la pantalla en una app que guarda ella la historia (herdr): xterm solo
 * conoce las filas que se ven. Se le pide a la app que se mueva, se mide cuántas filas corrió y se
 * guarda cada fila que pasa, para resaltar lo que se ve y copiar todo.
 */

/** Borde entre celdas: `x` de 0 a cols, `y` = fila. */
export interface Point {
  x: number;
  y: number;
}

/** Una fila, celda por celda: un emoji ocupa dos, y la segunda va vacía. */
export type Row = readonly string[];

export interface Screen {
  read(): Row[];
  /** Resalta de `start` a `end` (en filas de la pantalla). `null` = lo elegido no está a la vista. */
  paint(range: { start: Point; end: Point } | null): void;
  /** Pasos de rueda: negativo sube. */
  scroll(notches: number): void;
  /** No se pudo seguir el texto (la app dibujó otra cosa): la selección ya no vale. */
  onLost(): void;
}

/** Filas por paso de rueda en herdr. Solo desempata: lo que corrió se mide en la pantalla. */
const ROWS_PER_NOTCH = 3;
/** Sin respuesta en este rato: se llegó a la punta de la historia. */
const REPLY_TIMEOUT_MS = 150;
/** Un cuadro puede llegar en dos partes: durante este rato se vuelve a leer. */
const TAIL_MS = 100;
/** Si no contestó a tiempo puede ser lentitud y no la punta: se sigue mirando este rato. */
const LATE_MS = 1_000;
/** Parte de las filas que tiene que coincidir: un contador o un reloj cambian mientras tanto. */
const MIN_MATCH = 0.6;

/**
 * Cuántas filas bajó el contenido entre dos pantallas (negativo = subió), o `null` si no se
 * parecen. Ante la duda (filas repetidas) gana lo más cercano a `expected`.
 */
export function shiftBetween(before: readonly string[], after: readonly string[], expected: number): number | null {
  if (before.length === after.length && before.every((row, i) => row === after[i])) return 0;
  let best: { shift: number; matches: number } | null = null;
  for (let shift = 1 - before.length; shift < before.length; shift++) {
    let matches = 0;
    let compared = 0;
    for (let i = Math.max(0, -shift); i < before.length && i + shift < after.length; i++) {
      if (!before[i] && !after[i + shift]) continue;
      compared++;
      if (before[i] === after[i + shift]) matches++;
    }
    if (matches < 2 || matches / compared < MIN_MATCH) continue;
    const isCloser = best !== null && Math.abs(shift - expected) < Math.abs(best.shift - expected);
    if (!best || matches > best.matches || (matches === best.matches && isCloser)) best = { shift, matches };
  }
  return best?.shift ?? null;
}

export type ScrolledSelection = ReturnType<typeof scrolledSelection>;

/**
 * `fixed` y `moving`: las dos puntas, en filas de la pantalla de ahora. Adentro las filas se
 * cuentan desde esa primera pantalla: las de más arriba son negativas.
 * ponytail: si la app deja filas quietas abajo (Claude a pantalla completa), al bajar pueden
 * quedar mezcladas en lo copiado; separarlas si se usa ese modo.
 */
export function scrolledSelection(screen: Screen, fixed: Point, moving: Point) {
  const rows = new Map<number, Row>();
  let top = 0;
  let seen: string[] = [];
  /** Dónde está el mouse mientras arrastrás: la punta lo sigue aunque el texto corra debajo. */
  let pointer: Point | null = null;
  let queued = 0;
  let sent = 0;
  let tailUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const range = () => {
    const isForward = fixed.y < moving.y || (fixed.y === moving.y && fixed.x <= moving.x);
    return isForward ? { start: fixed, end: moving } : { start: moving, end: fixed };
  };
  const paint = () => {
    const { start, end } = range();
    const last = seen.length - 1;
    const from = start.y < top ? { x: 0, y: 0 } : { x: start.x, y: start.y - top };
    const to = end.y > top + last ? { x: Infinity, y: last } : { x: end.x, y: end.y - top };
    const isEmpty = from.y > last || to.y < 0 || (from.y === to.y && from.x >= to.x);
    screen.paint(isEmpty ? null : { start: from, end: to });
  };
  const textOf = (now: Row[]) => now.map((row) => row.join("").trimEnd());
  const record = (now: Row[], shift: number) => {
    top -= shift;
    seen = textOf(now);
    now.forEach((row, i) => rows.set(top + i, row));
    if (pointer) moving = { x: pointer.x, y: top + pointer.y };
    paint();
  };
  const pump = () => {
    if (sent !== 0 || queued === 0) return;
    // Media pantalla como mucho: tienen que quedar filas en común para medir cuánto corrió.
    const max = Math.max(1, Math.floor(seen.length / 2 / ROWS_PER_NOTCH));
    sent = Math.max(-max, Math.min(max, queued));
    queued -= sent;
    timer = setTimeout(onTimeout, REPLY_TIMEOUT_MS);
    screen.scroll(sent);
  };
  const onTimeout = () => {
    const now = screen.read();
    const shift = shiftBetween(seen, textOf(now), 0);
    sent = 0;
    // En la punta de la historia no hay más: lo que falte de la cola tampoco va a moverse.
    queued = 0;
    tailUntil = Date.now() + LATE_MS;
    if (shift === null) screen.onLost();
    else if (shift !== 0) record(now, shift);
  };

  record(screen.read(), 0);

  return {
    scrollBy(notches: number): void {
      queued += notches;
      pump();
    },
    /** Sin un movimiento esperando respuesta. */
    isIdle: (): boolean => sent === 0,
    /** La app dibujó algo. */
    update(): void {
      if (sent === 0 && Date.now() > tailUntil) return;
      const now = screen.read();
      const shift = shiftBetween(seen, textOf(now), -sent * ROWS_PER_NOTCH);
      // Todavía no se movió, o llegó medio cuadro: decide lo próximo que llegue, o el reloj.
      if (shift === null || (shift === 0 && sent !== 0)) return;
      record(now, shift);
      if (sent === 0) return;
      clearTimeout(timer);
      sent = 0;
      tailUntil = Date.now() + TAIL_MS;
      pump();
    },
    /** El mouse se movió mientras arrastrás; `null` = lo soltaste. */
    point(at: Point | null): void {
      pointer = at;
      if (!at) return;
      moving = { x: at.x, y: top + at.y };
      paint();
    },
    range,
    /** Celdas `from` a `to` de una fila que ya se vio. */
    read: (y: number, from: number, to: number): string => (rows.get(y) ?? []).slice(from, to).join(""),
    stop: (): void => clearTimeout(timer),
  };
}
