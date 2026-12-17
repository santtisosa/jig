import { describe, expect, it } from "vitest";

import type { HarnessRun } from "../api";
import { prGroups } from "../github";
import { mergeSnapshot } from "./store";

const run = (id: string, status: HarnessRun["status"]) => ({ id, status }) as HarnessRun;

describe("mergeSnapshot", () => {
  it("un aviso que llegó antes que la foto inicial no se pisa con la foto", () => {
    const merged = mergeSnapshot([run("a", "running"), run("b", "review")], [run("a", "review"), run("c", "running")]);
    expect(merged.map((r) => `${r.id}:${r.status}`)).toEqual(["c:running", "a:review", "b:review"]);
  });
});

describe("prGroups", () => {
  it("las pestañas con el mismo repo y rama comparten una consulta", () => {
    const repo = (root: string, head: string | null) => [{ root, branch: { head } }];
    const groups = prGroups([
      { name: "web", repos: repo("/mono", "main") },
      { name: "api", repos: repo("/mono", "main") },
      { name: "otro", repos: repo("/otro", "feat") },
      { name: "sin-rama", repos: repo("/x", null) },
      { name: "sin-git", repos: undefined },
    ]);
    expect(groups).toEqual([
      { name: "web", path: "/mono", branch: "main", siblings: ["api"] },
      { name: "otro", path: "/otro", branch: "feat", siblings: [] },
    ]);
  });
});
