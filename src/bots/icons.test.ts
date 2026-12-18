import { describe, expect, it } from "vitest";

import { botIconKey } from "./icons";

describe("botIconKey", () => {
  it("usa el ícono elegido", () => {
    expect(botIconKey({ name: "Builder", icon: "rocket" })).toBe("rocket");
  });
  it("sin ícono, toma el de la plantilla con el mismo nombre", () => {
    expect(botIconKey({ name: "Builder" })).toBe("hammer");
    expect(botIconKey({ name: " designer " })).toBe("paintbrush");
  });
  it("un ícono desconocido o un bot propio caen en el genérico", () => {
    expect(botIconKey({ name: "Mi bot", icon: "no-existe" })).toBe("bot");
    expect(botIconKey({ name: "Mi bot" })).toBe("bot");
  });
});
