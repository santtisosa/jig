import { describe, expect, it } from "vitest";

import { bump, decayed, searchBonus, topIds, type FrecencyStore } from "./frecency";

const DAY = 24 * 60 * 60 * 1000;

describe("frecency", () => {
  it("cada uso suma y el puntaje se reduce a la mitad en 3 días", () => {
    const once = bump({}, "p:Atlas", 0);
    expect(decayed(once["p:Atlas"], 0)).toBe(1);
    expect(decayed(once["p:Atlas"], 3 * DAY)).toBeCloseTo(0.5);
    const twice = bump(once, "p:Atlas", 0);
    expect(decayed(twice["p:Atlas"], 0)).toBe(2);
  });

  it("no muta el store original", () => {
    const store: FrecencyStore = {};
    bump(store, "a", 0);
    expect(store).toEqual({});
  });

  it("ordena por uso reciente y frecuente, y solo entre los candidatos", () => {
    let store: FrecencyStore = {};
    store = bump(store, "viejo", 0);
    store = bump(store, "viejo", 0);
    store = bump(store, "nuevo", 10 * DAY);
    expect(topIds(store, ["viejo", "nuevo", "otro"], 10 * DAY, 5)).toEqual(["nuevo", "viejo"]);
    expect(topIds(store, ["viejo"], 10 * DAY, 5)).toEqual(["viejo"]);
  });

  it("el bonus de búsqueda tiene tope y es 0 sin usos", () => {
    let store: FrecencyStore = {};
    for (let i = 0; i < 1000; i++) store = bump(store, "a", 0);
    expect(searchBonus(store, "a", 0)).toBe(8);
    expect(searchBonus(store, "b", 0)).toBe(0);
  });
});
