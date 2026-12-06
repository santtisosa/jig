import { describe, expect, it } from "vitest";

import { macEditSequence } from "./macKeys";

const key = (k: string, mods: Partial<{ metaKey: boolean; altKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...mods,
});

describe("macEditSequence", () => {
  it("⌘← ⌘→ ⌘⌫: inicio, fin y borrar línea", () => {
    expect(macEditSequence(key("ArrowLeft", { metaKey: true }))).toBe("\x01");
    expect(macEditSequence(key("ArrowRight", { metaKey: true }))).toBe("\x05");
    expect(macEditSequence(key("Backspace", { metaKey: true }))).toBe("\x15");
  });

  it("⌥← ⌥→ ⌥⌫: palabras", () => {
    expect(macEditSequence(key("ArrowLeft", { altKey: true }))).toBe("\x1bb");
    expect(macEditSequence(key("ArrowRight", { altKey: true }))).toBe("\x1bf");
    expect(macEditSequence(key("Backspace", { altKey: true }))).toBe("\x17");
  });

  it("lo demás lo maneja xterm (flechas, Tab, ⌘K, ⌘C, Shift+⌘←)", () => {
    expect(macEditSequence(key("ArrowLeft"))).toBeNull();
    expect(macEditSequence(key("Tab"))).toBeNull();
    expect(macEditSequence(key("k", { metaKey: true }))).toBeNull();
    expect(macEditSequence(key("c", { metaKey: true }))).toBeNull();
    expect(macEditSequence(key("ArrowLeft", { metaKey: true, shiftKey: true }))).toBeNull();
  });
});
