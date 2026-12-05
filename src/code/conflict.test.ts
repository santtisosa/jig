import { describe, expect, it } from "vitest";

import { resolveDiskChange } from "./conflict";

describe("resolveDiskChange", () => {
  it("ignora el eco de nuestro propio guardado", () => {
    expect(resolveDiskChange("a", "a", "a")).toBe("ignore");
  });
  it("recarga sola si no hay cambios sin guardar", () => {
    expect(resolveDiskChange("claude", "a", "a")).toBe("reload");
  });
  it("muestra la barra si los dos cambiaron distinto", () => {
    expect(resolveDiskChange("claude", "a", "mío")).toBe("conflict");
  });
  it("avisa si el archivo se borró y no toca el buffer", () => {
    expect(resolveDiskChange(null, "a", "mío")).toBe("deleted");
  });
});
