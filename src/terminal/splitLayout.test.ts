import { describe, expect, it } from "vitest";
import { insertBeside, layoutOf, leaf, leafIds, moveLeaf, removeLeaf, setRatio, sideAt } from "./splitLayout";

describe("splitLayout", () => {
  const two = insertBeside(leaf("main"), "main", "s1", "right");

  it("inserta al lado pedido", () => {
    expect(two).toEqual({ kind: "split", dir: "row", ratio: 0.5, a: leaf("main"), b: leaf("s1") });
    expect(leafIds(insertBeside(two, "s1", "s2", "top"))).toEqual(["main", "s2", "s1"]);
  });

  it("al quitar, el hermano ocupa el lugar", () => {
    expect(removeLeaf(two, "s1")).toEqual(leaf("main"));
    expect(removeLeaf(leaf("main"), "main")).toBeNull();
  });

  it("mueve sin perder hojas; sobre sí misma no cambia nada", () => {
    const moved = moveLeaf(two, "s1", "main", "bottom");
    expect(moved).toEqual({ kind: "split", dir: "col", ratio: 0.5, a: leaf("main"), b: leaf("s1") });
    expect(moveLeaf(two, "s1", "s1", "left")).toBe(two);
    expect(moveLeaf(two, "x", "main", "left")).toBe(two);
  });

  it("calcula rectángulos y limita la proporción", () => {
    const l = layoutOf(setRatio(two, "", 0.75));
    expect(l.leaves.main).toEqual({ x: 0, y: 0, w: 0.75, h: 1 });
    expect(l.leaves.s1).toEqual({ x: 0.75, y: 0, w: 0.25, h: 1 });
    expect(l.dividers).toHaveLength(1);
    expect(layoutOf(setRatio(two, "", 1)).leaves.s1.w).toBeCloseTo(0.1);
  });

  it("elige el borde más cercano", () => {
    const r = { x: 0, y: 0, w: 100, h: 50 };
    expect(sideAt(r, 5, 25)).toBe("left");
    expect(sideAt(r, 95, 25)).toBe("right");
    expect(sideAt(r, 50, 2)).toBe("top");
    expect(sideAt(r, 50, 48)).toBe("bottom");
  });
});
