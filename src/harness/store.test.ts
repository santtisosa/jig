import { describe, expect, it } from "vitest";

import type { HarnessRun } from "../api";
import { mergeSnapshot } from "./store";

const run = (id: string, status: HarnessRun["status"]) => ({ id, status }) as HarnessRun;

describe("mergeSnapshot", () => {
  it("un aviso que llegó antes que la foto inicial no se pisa con la foto", () => {
    const merged = mergeSnapshot([run("a", "running"), run("b", "review")], [run("a", "review"), run("c", "running")]);
    expect(merged.map((r) => `${r.id}:${r.status}`)).toEqual(["c:running", "a:review", "b:review"]);
  });
});
