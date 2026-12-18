import { beforeAll, expect, it, vi } from "vitest";

import type { Draft } from "./drafts";

let draftsWithin: typeof import("./drafts").draftsWithin;

beforeAll(async () => {
  // El módulo escucha `pagehide` al cargarse.
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  ({ draftsWithin } = await import("./drafts"));
});

const draft = (length: number): Draft => ({ base: "", text: "x".repeat(length) });

it("un borrador gigante no deja sin respaldo a los demás", () => {
  const kept = draftsWithin({ "a.ts": draft(10), "enorme.json": draft(5_000), "b.ts": draft(10) }, 1_000);
  expect(Object.keys(kept)).toEqual(["a.ts", "b.ts"]);
});

it("si no entran todos, quedan los últimos editados", () => {
  const kept = draftsWithin({ "viejo.ts": draft(400), "nuevo.ts": draft(400) }, 500);
  expect(Object.keys(kept)).toEqual(["nuevo.ts"]);
});
