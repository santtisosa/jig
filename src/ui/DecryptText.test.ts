import { describe, expect, it } from "vitest";

import { scramble } from "./DecryptText";

describe("scramble", () => {
  it("al terminar es el texto final; al empezar no deja ninguna letra fija", () => {
    expect(scramble("Listo", 1, 3)).toBe("Listo");
    const start = scramble("Listo", 0, 3);
    expect(start).toHaveLength(5);
    expect(start).not.toBe("Listo");
  });
  it("fija de izquierda a derecha y respeta los espacios", () => {
    const half = scramble("Para revisar", 0.5, 1);
    expect(half.slice(0, 6)).toBe("Para r");
    expect(half[4]).toBe(" ");
    expect(half).toHaveLength("Para revisar".length);
  });
});
