import { describe, expect, it } from "vitest";

import { cellAt, clickSequence, isOnlyMouseModes, wheelSequence } from "./mouseOverride";

describe("mouse de herdr", () => {
  it("ignora solo los pedidos que son todos de mouse", () => {
    expect(isOnlyMouseModes([1000])).toBe(true);
    expect(isOnlyMouseModes([1002, 1006])).toBe(true);
    expect(isOnlyMouseModes([1049])).toBe(false);
    expect(isOnlyMouseModes([1049, 1000])).toBe(false);
    expect(isOnlyMouseModes([])).toBe(false);
  });

  it("arma la rueda en SGR", () => {
    expect(wheelSequence(true, 3, 7)).toBe("\x1b[<64;3;7M");
    expect(wheelSequence(false, 1, 1)).toBe("\x1b[<65;1;1M");
  });

  it("arma el clic en SGR (apretar y soltar)", () => {
    expect(clickSequence(5, 2)).toBe("\x1b[<0;5;2M\x1b[<0;5;2m");
  });

  it("ubica la celda bajo el mouse y la limita a la pantalla", () => {
    const screen = { left: 10, top: 20, width: 800, height: 400 }; // 80×20 celdas de 10×20
    expect(cellAt(10, 20, screen, 80, 20)).toEqual({ col: 1, row: 1 });
    expect(cellAt(35, 61, screen, 80, 20)).toEqual({ col: 3, row: 3 });
    expect(cellAt(5000, 5000, screen, 80, 20)).toEqual({ col: 80, row: 20 });
    expect(cellAt(0, 0, screen, 80, 20)).toEqual({ col: 1, row: 1 });
  });
});
