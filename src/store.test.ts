import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Config } from "./api";
import { findRenames } from "./boot";
import { debouncedStorage, flushSaves, migrateSession, splitPanes, useJig } from "./store";
import { insertBeside, leaf, setRatio } from "./terminal/splitLayout";

describe("pestañas del editor", () => {
  beforeEach(() => useJig.setState({ tabs: {} }));

  it("al cerrar la activa enfoca la vecina, como VS Code", () => {
    const { openTab, closeTab } = useJig.getState();
    openTab("api", { path: "/a", mode: "edit" });
    openTab("api", { path: "/b", mode: "edit" });
    openTab("api", { path: "/c", mode: "edit" });
    useJig.getState().focusTab("api", "/b");
    closeTab("api", "/b");
    expect(useJig.getState().tabs.api).toEqual({
      tabs: [
        { path: "/a", mode: "edit" },
        { path: "/c", mode: "edit" },
      ],
      active: "/c",
    });
    closeTab("api", "/c");
    expect(useJig.getState().tabs.api.active).toBe("/a");
  });

  it("reabrir una pestaña existente cambia su modo sin duplicarla", () => {
    const { openTab } = useJig.getState();
    openTab("api", { path: "/a", mode: "diff" });
    openTab("api", { path: "/a", mode: "edit" });
    expect(useJig.getState().tabs.api.tabs).toEqual([{ path: "/a", mode: "edit" }]);
  });
});

describe("migración de la sesión", () => {
  it("v1 (un archivo por proyecto) pasa a pestañas", () => {
    const v1 = { activeProject: "api", view: "files", openFiles: { api: { path: "/a", mode: "diff" } } };
    expect(migrateSession(v1, 1)).toEqual({
      activeProject: "api",
      collapsedGroups: [],
      codeView: "files",
      tabs: { api: { tabs: [{ path: "/a", mode: "diff" }], active: "/a" } },
    });
  });

  it("v2 queda igual", () => {
    const v2 = { activeProject: "x" };
    expect(migrateSession(v2, 2)).toBe(v2);
  });
});

describe("renombres de proyectos", () => {
  const config = (names: Array<[string, string]>): Config => ({
    groups: [],
    projects: names.map(([name, path]) => ({ name, path })),
  });

  it("mismo proyecto = misma carpeta", () => {
    const before = config([["api", "/p/api"], ["web", "/p/web"]]);
    const after = config([["api-v2", "/p/api"], ["web", "/p/web"]]);
    expect([...findRenames(before, after)]).toEqual([["api", "api-v2"]]);
  });

  it("sin config previa no hay renombres", () => {
    expect(findRenames(null, config([["api", "/p/api"]])).size).toBe(0);
  });
});

describe("sesión guardada con pausa", () => {
  it("junta cambios seguidos en una escritura y escribe lo pendiente al cerrar", async () => {
    vi.useFakeTimers();
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
      removeItem: (k: string) => saved.delete(k),
    });
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    const writes = vi.spyOn(globalThis.localStorage, "setItem");
    const storage = debouncedStorage<{ n: number }>();

    void storage.setItem("s", { state: { n: 1 }, version: 2 });
    void storage.setItem("s", { state: { n: 2 }, version: 2 });
    expect(writes).not.toHaveBeenCalled();
    expect(await storage.getItem("s")).toEqual({ state: { n: 2 }, version: 2 }); // lo pendiente, antes de escribir
    vi.advanceTimersByTime(300);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(saved.get("s") ?? "")).toEqual({ state: { n: 2 }, version: 2 });

    void storage.setItem("s", { state: { n: 3 }, version: 2 });
    win.dispatchEvent(new Event("pagehide")); // cerrar la ventana no espera la pausa
    expect(JSON.parse(saved.get("s") ?? "")).toEqual({ state: { n: 3 }, version: 2 });

    void storage.setItem("s", { state: { n: 4 }, version: 2 });
    flushSaves(); // lo urgente (splits) no espera ni la pausa ni el cierre
    expect(JSON.parse(saved.get("s") ?? "")).toEqual({ state: { n: 4 }, version: 2 });

    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});

describe("lotes del watcher", () => {
  it("dos lotes seguidos se entregan los dos a quien escucha", () => {
    const seen: string[][] = [];
    const stop = useJig.subscribe((s, prev) => {
      if (s.fsSeq !== prev.fsSeq) seen.push(s.fsChanged);
    });
    useJig.getState().pushFsChanges(["/p/a.ts"]);
    useJig.getState().pushFsChanges(["/p/b.ts"]);
    stop();
    expect(seen).toEqual([["/p/a.ts"], ["/p/b.ts"]]);
  });
});

describe("guardado urgente de splits", () => {
  it("abrir un split cuenta como cambio; arrastrar el divisor no", () => {
    const one = { api: leaf("main") };
    const two = { api: insertBeside(one.api, "main", "s1", "right") };
    const dragged = { api: setRatio(two.api, "", 0.7) };
    expect(splitPanes(two)).not.toBe(splitPanes(one));
    expect(dragged.api).not.toBe(two.api);
    expect(splitPanes(dragged)).toBe(splitPanes(two));
  });
});
