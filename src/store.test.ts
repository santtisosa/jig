import { beforeEach, describe, expect, it } from "vitest";

import type { Config } from "./api";
import { findRenames } from "./boot";
import { migrateSession, useJig } from "./store";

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
