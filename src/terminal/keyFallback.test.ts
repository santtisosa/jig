import { describe, expect, it } from "vitest";

import { keyRoute, type KeyContext } from "./keyFallback";

const key = (k: string, mods: Partial<{ metaKey: boolean; altKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...mods,
});
const free: KeyContext = { isTerminalScreen: true, hasFocusOwner: false, hasOverlay: false };

describe("keyRoute", () => {
  it("sin foco en nada: flechas, Tab, Enter y Ctrl+letra se repiten en la terminal", () => {
    for (const k of ["ArrowUp", "ArrowDown", "Tab", "Enter", "Backspace", "Home", "PageDown"]) {
      expect(keyRoute(key(k), free)).toBe("redispatch");
    }
    expect(keyRoute(key("Tab", { shiftKey: true }), free)).toBe("redispatch");
    expect(keyRoute(key("c", { ctrlKey: true }), free)).toBe("redispatch");
    expect(keyRoute(key("ArrowLeft", { altKey: true }), free)).toBe("redispatch");
  });

  it("texto: alcanza con enfocar (lo escribe el navegador, incluidos acentos y Option+2)", () => {
    expect(keyRoute(key("a"), free)).toBe("focus");
    expect(keyRoute(key("A", { shiftKey: true }), free)).toBe("focus");
    expect(keyRoute(key("@", { altKey: true }), free)).toBe("focus");
    expect(keyRoute(key("Dead"), free)).toBe("focus");
  });

  it("Esc nunca se reenvía: cortaría el turno de Claude sin querer", () => {
    expect(keyRoute(key("Escape"), free)).toBe("none");
  });

  it("⌘V sin foco enfoca la terminal para que el pegado caiga ahí", () => {
    expect(keyRoute(key("v", { metaKey: true }), free)).toBe("focus");
    expect(keyRoute(key("v", { metaKey: true, shiftKey: true }), free)).toBe("none");
    expect(keyRoute(key("v", { metaKey: true }), { ...free, hasFocusOwner: true })).toBe("none");
  });

  it("no toca ⌘algo ni los modificadores sueltos", () => {
    expect(keyRoute(key("c", { metaKey: true }), free)).toBe("none");
    expect(keyRoute(key("Shift", { shiftKey: true }), free)).toBe("none");
  });

  it("no roba teclas si hay dueño, un diálogo abierto u otra vista", () => {
    expect(keyRoute(key("ArrowUp"), { ...free, hasFocusOwner: true })).toBe("none");
    expect(keyRoute(key("Escape"), { ...free, hasOverlay: true })).toBe("none");
    expect(keyRoute(key("ArrowUp"), { ...free, isTerminalScreen: false })).toBe("none");
  });
});
