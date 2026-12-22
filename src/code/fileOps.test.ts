import { beforeEach, describe, expect, it, vi } from "vitest";

// Antes de los imports: `drafts` escucha `pagehide` y lee localStorage al cargarse.
const disk = vi.hoisted(() => {
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  return new Map<string, string>();
});
vi.mock("../api", async (original) => ({
  ...(await original<typeof import("../api")>()),
  readFile: async (p: string) => {
    if (!disk.has(p)) throw new Error("no existe");
    return disk.get(p);
  },
  writeFile: async (p: string, text: string) => void disk.set(p, text),
  renamePath: async () => undefined,
  trashPath: async () => undefined,
}));

import { useJig } from "../store";
import { useDrafts } from "./drafts";
import { movedPath, nameProblem, renameEntry, trashEntry } from "./fileOps";
import { saveAllDrafts } from "./saveAll";

describe("fileOps", () => {
  beforeEach(() => {
    disk.clear();
    useDrafts.setState({ drafts: {} });
    useJig.setState({
      tabs: { a: { tabs: [{ path: "/p/src/x.ts", mode: "edit" }, { path: "/p/src2/y.ts", mode: "edit" }], active: "/p/src/x.ts" } },
      expandedDirs: { a: ["/p/src"] },
    });
  });

  it("mueve lo de adentro y no lo que solo comparte el prefijo", () => {
    expect(movedPath("/p/src/x.ts", "/p/src", "/p/lib")).toBe("/p/lib/x.ts");
    expect(movedPath("/p/src2/y.ts", "/p/src", "/p/lib")).toBe("/p/src2/y.ts");
  });

  it("valida nombres", () => {
    expect(nameProblem("sub/a.ts", true)).toBeNull();
    expect(nameProblem("sub/a.ts", false)).not.toBeNull();
    expect(nameProblem("../a.ts", true)).not.toBeNull();
    expect(nameProblem("/a.ts", true)).not.toBeNull();
  });

  it("renombrar una carpeta lleva pestañas, carpetas abiertas y borradores", async () => {
    useDrafts.getState().setDraft("/p/src/x.ts", { base: "", text: "mío" });
    await renameEntry("/p/src", "/p/lib");
    const s = useJig.getState();
    expect(s.tabs.a.active).toBe("/p/lib/x.ts");
    expect(s.tabs.a.tabs.map((t) => t.path)).toEqual(["/p/lib/x.ts", "/p/src2/y.ts"]);
    expect(s.expandedDirs.a).toEqual(["/p/lib"]);
    expect(useDrafts.getState().drafts).toEqual({ "/p/lib/x.ts": { base: "", text: "mío" } });
  });

  it("borrar cierra sus pestañas y deja las otras", async () => {
    await trashEntry("/p/src");
    expect(useJig.getState().tabs.a.tabs.map((t) => t.path)).toEqual(["/p/src2/y.ts"]);
  });

  it("guardar todo no pisa un archivo que cambió en el disco", async () => {
    disk.set("/p/ok.ts", "base");
    disk.set("/p/otro.ts", "lo cambió Claude");
    useDrafts.setState({
      drafts: { "/p/ok.ts": { base: "base", text: "nuevo" }, "/p/otro.ts": { base: "base", text: "mío" } },
    });
    await saveAllDrafts();
    expect(disk.get("/p/ok.ts")).toBe("nuevo");
    expect(disk.get("/p/otro.ts")).toBe("lo cambió Claude");
    expect(Object.keys(useDrafts.getState().drafts)).toEqual(["/p/otro.ts"]);
  });
});
