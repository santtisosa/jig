import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scrolledSelection, shiftBetween, type Point, type Row } from "./scrolledSelection";

const HEIGHT = 10;
const COLS = 12;

/** Un herdr de mentira: 100 líneas de historia, la pantalla muestra 10 y arranca abajo de todo. */
function fakeHerdr(replyMs = 1) {
  const lines = Array.from({ length: 100 }, (_, i) => `linea-${i}`);
  let first = lines.length - HEIGHT;
  let painted: { start: Point; end: Point } | null = null;
  const onLost = vi.fn();
  const read = (): Row[] => lines.slice(first, first + HEIGHT).map((text) => [...text.padEnd(COLS)]);
  const screen = {
    read,
    paint: (range: typeof painted) => void (painted = range),
    scroll: (notches: number) => {
      setTimeout(() => {
        first = Math.max(0, Math.min(lines.length - HEIGHT, first + notches * 3));
        selection.update();
      }, replyMs);
    },
    onLost,
  };
  let selection: ReturnType<typeof scrolledSelection>;
  const select = (fixed: Point, moving: Point) => (selection = scrolledSelection(screen, fixed, moving));
  const copied = () => {
    const { start, end } = selection.range();
    const rows = [];
    for (let y = start.y; y <= end.y; y++) {
      rows.push(selection.read(y, y === start.y ? start.x : 0, y === end.y ? end.x : COLS).trimEnd());
    }
    return rows;
  };
  return { select, copied, onLost, lines, painted: () => painted, first: () => first };
}

describe("cuánto corrió la pantalla", () => {
  const rows = Array.from({ length: 20 }, (_, i) => `fila ${i}`);
  it("mide para los dos lados, y tolera una fila que cambia sola", () => {
    expect(shiftBetween(rows.slice(5, 15), rows.slice(2, 12), 3)).toBe(3);
    expect(shiftBetween(rows.slice(5, 15), rows.slice(9, 19), -3)).toBe(-4);
    expect(shiftBetween([...rows.slice(5, 14), "12 s"], [...rows.slice(2, 11), "13 s"], 3)).toBe(3);
    expect(shiftBetween([...rows.slice(5, 14), "12 s"], [...rows.slice(5, 14), "13 s"], 3)).toBe(0);
  });

  it("otra pantalla no es un desplazamiento; con filas repetidas decide lo esperado", () => {
    expect(shiftBetween(rows.slice(0, 10), Array.from({ length: 10 }, (_, i) => `otra ${i}`), 3)).toBeNull();
    const striped = ["a", "b", "a", "b", "a", "b", "a", "b", "a"];
    expect(shiftBetween(striped.slice(0, 8), striped.slice(1, 9), 1)).toBe(1);
    expect(shiftBetween(striped.slice(0, 8), striped.slice(1, 9), -1)).toBe(-1);
  });
});

describe("selección más alta que la pantalla", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("arrastrando hacia arriba junta todo lo que pasó, y resalta solo lo visible", async () => {
    const herdr = fakeHerdr();
    const selection = herdr.select({ x: 5, y: 8 }, { x: 0, y: 0 });
    selection.point({ x: 0, y: 0 });
    for (let i = 0; i < 10; i++) {
      selection.scrollBy(-1);
      await vi.advanceTimersByTimeAsync(5);
    }
    selection.point(null);
    expect(herdr.first()).toBe(60);
    expect(herdr.copied()).toEqual([...herdr.lines.slice(60, 98), "linea"]);
    expect(herdr.painted()).toEqual({ start: { x: 0, y: 0 }, end: { x: Infinity, y: 9 } });
  });

  it("ya soltada, moverse no cambia lo elegido: se apaga fuera de la vista y vuelve en su lugar", async () => {
    const herdr = fakeHerdr();
    const selection = herdr.select({ x: 0, y: 7 }, { x: 8, y: 8 });
    selection.scrollBy(-12);
    await vi.advanceTimersByTimeAsync(50);
    expect(herdr.first()).toBe(54);
    expect(herdr.painted()).toBeNull();
    expect(herdr.copied()).toEqual(["linea-97", "linea-98"]);
    selection.scrollBy(12);
    await vi.advanceTimersByTimeAsync(50);
    expect(herdr.painted()).toEqual({ start: { x: 0, y: 7 }, end: { x: 8, y: 8 } });
  });

  it("en la punta de la historia se queda quieta, y no pierde lo elegido", async () => {
    const herdr = fakeHerdr();
    const selection = herdr.select({ x: 0, y: 2 }, { x: 0, y: 2 });
    selection.scrollBy(-40);
    await vi.advanceTimersByTimeAsync(400);
    expect(herdr.first()).toBe(0);
    expect(selection.isIdle()).toBe(true);
    selection.point({ x: 0, y: 9 });
    expect(herdr.copied().slice(0, 2)).toEqual(["linea-9", "linea-10"]);
    expect(herdr.copied()).toHaveLength(84);
    expect(herdr.onLost).not.toHaveBeenCalled();
  });

  it("si la app contesta tarde, lo elegido sigue al texto igual", async () => {
    const herdr = fakeHerdr(400);
    const selection = herdr.select({ x: 0, y: 5 }, { x: 8, y: 6 });
    selection.scrollBy(-1);
    await vi.advanceTimersByTimeAsync(600);
    expect(herdr.first()).toBe(87);
    expect(herdr.painted()).toEqual({ start: { x: 0, y: 8 }, end: { x: 8, y: 9 } });
    expect(herdr.copied()).toEqual(["linea-95", "linea-96"]);
  });

  it("si la app dibuja otra cosa, avisa que la selección ya no vale", async () => {
    const herdr = fakeHerdr();
    const selection = herdr.select({ x: 0, y: 2 }, { x: 0, y: 4 });
    herdr.lines.splice(0, 100, ...Array.from({ length: 100 }, (_, i) => `menú ${i * 7}`));
    selection.scrollBy(-1);
    await vi.advanceTimersByTimeAsync(200);
    expect(herdr.onLost).toHaveBeenCalledTimes(1);
  });
});
