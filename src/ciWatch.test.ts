import { describe, expect, it } from "vitest";

import type { CiRun } from "./api";
import { isGitPush, verdict } from "./ciWatch";

const run = (status: string, conclusion = ""): CiRun =>
  ({ databaseId: 1, workflowName: "ci", displayTitle: "", status, conclusion, headSha: "", url: "", createdAt: "", event: "push" });

describe("ciWatch", () => {
  it("detecta pushes, no otros comandos git", () => {
    expect(isGitPush("git push")).toBe(true);
    expect(isGitPush("cd api && git push origin main")).toBe(true);
    expect(isGitPush("git push-hooks")).toBe(false);
    expect(isGitPush("git status")).toBe(false);
    expect(isGitPush("echo git push")).toBe(false);
  });
  it("espera a que terminen todas y separa las fallidas", () => {
    expect(verdict([])).toBeNull();
    expect(verdict([run("completed", "success"), run("in_progress")])).toBeNull();
    expect(verdict([run("completed", "success"), run("completed", "failure")])?.failed).toHaveLength(1);
  });
});
