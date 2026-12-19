import { describe, expect, it } from "vitest";

import { AVATARS, avatarOf } from "./avatars";

const bots = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Bot ${i}`, bot: true }));
const all = (list: ReturnType<typeof bots>) => list.map((b) => avatarOf(list, b.name));

describe("avatarOf", () => {
  it("no repite mientras haya personajes libres", () => {
    const list = bots(AVATARS.length);
    expect(new Set(all(list)).size).toBe(AVATARS.length);
  });
  it("sumar un bot al final no cambia a los demás", () => {
    expect(all(bots(12)).slice(0, 11)).toEqual(all(bots(11)));
  });
  it("con más bots que personajes, repite en vez de trabarse", () => {
    expect(all(bots(AVATARS.length + 3))).toHaveLength(AVATARS.length + 3);
  });
  it("las plantillas tienen el suyo y los proyectos comunes no ocupan lugar", () => {
    const list = [{ name: "builder" }, ...bots(3), { name: "Revisor", bot: true }, { name: "Builder", bot: true }];
    expect(avatarOf(list, "Builder")).toBe("mech");
  });
});
