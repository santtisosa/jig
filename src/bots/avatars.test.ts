import { describe, expect, it } from "vitest";

import { avatarOf } from "./avatars";

describe("avatarOf", () => {
  it("las plantillas tienen la suya, sin importar mayúsculas", () => {
    expect(avatarOf({ name: "Builder" })).toMatchObject({ shape: "hexagon", color: "clay" });
  });
  it("sin plantilla sale del nombre, siempre igual", () => {
    expect(avatarOf({ name: "Ventas" })).toEqual(avatarOf({ name: "Ventas" }));
  });
  it("lo elegido gana, y un valor desconocido vuelve al de por defecto", () => {
    const look = avatarOf({ name: "Builder", avatar: { color: "moss", shape: "estrella" } });
    expect(look.color).toBe("moss");
    expect(look.shape).toBe("squircle");
  });
  it("no devuelve opciones de comportamiento", () => {
    expect(Object.keys(avatarOf({ name: "x" })).sort()).toEqual(["color", "eyeColor", "eyes", "fill", "shape"]);
  });
});
