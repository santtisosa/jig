import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("../code/mention", () => ({ mentionInClaude: vi.fn() }));

import { matchesShortcut } from "./itemActions";

const key = (k: string, mods: Partial<Record<"metaKey" | "shiftKey" | "altKey" | "ctrlKey", boolean>> = {}) => ({
  key: k,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  ...mods,
});

describe("matchesShortcut", () => {
  it("toma la tecla sin importar mayúsculas", () => {
    expect(matchesShortcut(key("C", { metaKey: true, shiftKey: true }), "⌘⇧C")).toBe(true);
    expect(matchesShortcut(key("x", { ctrlKey: true }), "⌃X")).toBe(true);
  });
  it("los modificadores tienen que coincidir exactos", () => {
    expect(matchesShortcut(key("c", { metaKey: true }), "⌘⇧C")).toBe(false);
    expect(matchesShortcut(key("e", { metaKey: true, shiftKey: true }), "⌘E")).toBe(false);
    expect(matchesShortcut(key("e"), "⌘E")).toBe(false);
  });
});
