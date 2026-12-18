import { describe, expect, it } from "vitest";

import { fixPrompt, parseFinding, sortFindings } from "./findings";

describe("findings", () => {
  it("lee la prioridad con o sin corchetes", () => {
    expect(parseFinding("P1 src/a.ts:3 — falla")).toEqual({ priority: 1, text: "src/a.ts:3 — falla" });
    expect(parseFinding("[P2] b.ts:9 — algo")).toEqual({ priority: 2, text: "b.ts:9 — algo" });
    expect(parseFinding("p3: menor")).toEqual({ priority: 3, text: "menor" });
    expect(parseFinding("sin prioridad")).toEqual({ priority: null, text: "sin prioridad" });
  });

  it("ordena por prioridad y deja los vacíos afuera", () => {
    const sorted = sortFindings(["P3 c", "x", "P1 a", "  ", "P1 b"]);
    expect(sorted.map((f) => f.text)).toEqual(["a", "b", "c", "x"]);
  });

  it("arma el pedido con un hallazgo por línea", () => {
    const prompt = fixPrompt([{ priority: 1, text: "a.ts:1 — rompe" }, { priority: null, text: "otro" }]);
    expect(prompt).toContain("- P1 a.ts:1 — rompe");
    expect(prompt).toContain("- otro");
  });
});
