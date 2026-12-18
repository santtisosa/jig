import { describe, expect, it } from "vitest";

import { step } from "./boardKeys";

describe("step", () => {
  const ids = ["a", "b", "c"];
  it("sin selección arranca por la punta", () => {
    expect(step(ids, null, 1)).toBe("a");
    expect(step(ids, null, -1)).toBe("c");
  });
  it("avanza y se queda en los bordes", () => {
    expect(step(ids, "a", 1)).toBe("b");
    expect(step(ids, "c", 1)).toBe("c");
    expect(step(ids, "a", -1)).toBe("a");
  });
  it("una selección que ya no está vuelve a la punta; lista vacía, nada", () => {
    expect(step(ids, "zz", 1)).toBe("a");
    expect(step([], "a", 1)).toBeNull();
  });
});
