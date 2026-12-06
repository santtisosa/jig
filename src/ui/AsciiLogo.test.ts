import { describe, expect, it } from "vitest";

import { bayer, revealFrame } from "./AsciiLogo";

describe("AsciiLogo", () => {
  it("los umbrales Bayer cubren 0..1 sin repetirse en un bloque 4×4", () => {
    const cells = Array.from({ length: 16 }, (_, i) => bayer(i % 4, Math.floor(i / 4)));
    expect(new Set(cells).size).toBe(16);
    expect(Math.min(...cells)).toBeGreaterThan(0);
    expect(Math.max(...cells)).toBeLessThan(1);
  });
  it("al empezar no hay tinta; al terminar aparece toda", () => {
    const ink = [0, 1, 0.5, 0, 1, 1, 0, 0.2];
    expect(revealFrame(ink, 4, 0).trim()).toBe("");
    const full = revealFrame(ink, 4, 1);
    expect(full.split("\n")).toHaveLength(3);
    expect(full.replace(/[\s]/g, "")).toHaveLength(5);
  });
});
