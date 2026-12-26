import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Followed, Project } from "./api";

const api = vi.hoisted(() => ({ gitStatus: vi.fn(), gitFollowed: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), ...api }));

const { followActiveProject, useGit, workRepos } = await import("./gitStore");

const project = { name: "web", path: "/dev/web" } as Project;
const worktree = { root: "/dev/worktrees/uno", branch: { head: "uno" }, files: [], is_partial: false };
const followed = (fingerprint: string) =>
  ({ is_known: true, repos: [worktree], committed: [], without_git: [], fingerprint }) as unknown as Followed;
const state = () => useGit.getState().byProject.web;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { visibilityState: "visible" });
  useGit.setState({ byProject: {} });
  api.gitStatus.mockReset().mockResolvedValue([]);
  api.gitFollowed.mockReset().mockResolvedValue(followed("a"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("un cambio en un repo seguido refresca su proyecto", async () => {
  useGit.getState().refresh(project);
  await vi.runAllTimersAsync();
  expect(state()?.followed?.repos[0]?.root).toBe(worktree.root);
  useGit.getState().refreshTouched([project], ["/dev/otro/a.ts"]);
  expect(api.gitStatus).toHaveBeenCalledTimes(1);
  useGit.getState().refreshTouched([project], [`${worktree.root}/a.ts`]);
  expect(api.gitStatus).toHaveBeenCalledTimes(2);
  await vi.runAllTimersAsync();
});

it("el trabajo del proyecto suma sus repos y los de afuera", async () => {
  expect(workRepos(undefined)).toEqual([]);
  api.gitStatus.mockResolvedValue([{ root: project.path, branch: { head: "main" }, files: [] }]);
  useGit.getState().refresh(project);
  await vi.runAllTimersAsync();
  expect(workRepos(state()).map((r) => r.root)).toEqual([project.path, worktree.root]);
});

it("si falla, conserva lo último y dice el error", async () => {
  useGit.getState().refresh(project);
  await vi.runAllTimersAsync();
  api.gitFollowed.mockRejectedValue("sin permiso");
  useGit.getState().refresh(project);
  await vi.runAllTimersAsync();
  expect(state()).toMatchObject({ followedError: "sin permiso", followed: { fingerprint: "a" }, repos: [] });
});

it("después de un error vuelve a pedir todo, y el error se va recién cuando sale bien", async () => {
  useGit.setState({ byProject: { web: { repos: [], error: null, followed: followed("a"), followedError: "ocupado" } } });
  api.gitFollowed.mockRejectedValueOnce("sigue ocupado");
  const stop = followActiveProject(() => project);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(state()).toMatchObject({ followedError: "sigue ocupado", followed: { fingerprint: "a" } });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(api.gitFollowed.mock.calls.map(([, seen]) => seen)).toEqual([null, null]);
  expect(state()?.followedError).toBeNull();
  stop();
});

it("una conversación lenta no frena los cambios del proyecto", async () => {
  let answer = (_: Followed | null) => {};
  api.gitFollowed.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  useGit.getState().refresh(project);
  await vi.advanceTimersByTimeAsync(0);
  useGit.getState().refresh(project);
  expect(api.gitStatus).toHaveBeenCalledTimes(2);
  expect(api.gitFollowed).toHaveBeenCalledTimes(1);
  api.gitFollowed.mockResolvedValue(followed("b"));
  answer(null);
  await vi.runAllTimersAsync();
  expect(state()?.followed?.fingerprint).toBe("b");
});

it("pregunta por novedades con la última huella, y no con la ventana tapada", async () => {
  const stop = followActiveProject(() => project);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(api.gitFollowed).toHaveBeenLastCalledWith(project.path, null);
  api.gitFollowed.mockResolvedValue(null);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(api.gitFollowed).toHaveBeenLastCalledWith(project.path, "a");
  expect(state()?.followed?.fingerprint).toBe("a");
  vi.stubGlobal("document", { visibilityState: "hidden" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.gitFollowed).toHaveBeenCalledTimes(2);
  stop();
});

it("una respuesta lenta se muestra igual", async () => {
  let answer: (value: Followed) => void = () => undefined;
  api.gitFollowed.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const stop = followActiveProject(() => project);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(api.gitFollowed).toHaveBeenCalledTimes(1);
  answer(followed("lenta"));
  await vi.advanceTimersByTimeAsync(0);
  expect(state()?.followed?.fingerprint).toBe("lenta");
  stop();
});

it("un pedido completo espera a la consulta en curso, y manda lo último", async () => {
  let answerOld: (value: Followed) => void = () => undefined;
  api.gitFollowed.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
  const stop = followActiveProject(() => project);
  await vi.advanceTimersByTimeAsync(2_000);
  api.gitFollowed.mockResolvedValueOnce(followed("nueva")).mockResolvedValue(null);
  useGit.getState().refresh(project);
  await vi.advanceTimersByTimeAsync(0);
  // Juntas, la vieja podría terminar última y sacarle el permiso a un repo nuevo.
  expect(api.gitFollowed).toHaveBeenCalledTimes(1);
  answerOld(followed("vieja"));
  await vi.advanceTimersByTimeAsync(0);
  expect(state()?.followed?.fingerprint).toBe("nueva");
  stop();
});
