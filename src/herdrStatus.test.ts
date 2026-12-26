import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Config } from "./api";

const herdrStatuses = vi.hoisted(() => vi.fn());
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), herdrStatuses }));

const { useAgent } = await import("./agent");
const { startHerdrStatus } = await import("./herdrStatus");
const { useJig } = await import("./store");

const seen = () => useAgent.getState().herdr;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let stop: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  useAgent.setState({ herdr: {}, status: {} });
  const projects = [
    { name: "a", path: "/x/a" },
    { name: "b", path: "/x/a/b" },
    { name: "cerrado", path: "/x/cerrado" },
  ];
  useJig.setState((s) => ({
    config: { groups: [], projects } as unknown as Config,
    started: ["a", "b"],
    prefs: { ...s.prefs, useHerdr: true },
  }));
  herdrStatuses.mockReset().mockResolvedValue({ "/x/a": { status: "idle", seq: 1 }, "/x/cerrado": { status: "working", seq: 2 } });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("cada proyecto abierto recibe lo suyo; los que no abriste, nada", async () => {
  stop = startHerdrStatus();
  await wait(0);
  expect(seen()).toEqual({ a: "idle" });
  expect(useAgent.getState().status.cerrado).toBeUndefined();
});

it("recién pasado a Codex, lo que diga del Claude que se cerró no cuenta", async () => {
  const projects = [{ name: "a", path: "/x/a", agent: "codex" }];
  useJig.setState({ config: { groups: [], projects } });
  herdrStatuses.mockResolvedValue({ "/x/a": { status: "working", seq: 1, agent: "claude" } });
  stop = startHerdrStatus();
  await wait(0);
  expect(seen()).toEqual({});
  herdrStatuses.mockResolvedValue({ "/x/a": { status: "idle", seq: 2, agent: "codex" } });
  await wait(2_000);
  expect(seen()).toEqual({ a: "idle" });
});

it("si apagás «Usar herdr» mientras contesta, la respuesta se descarta", async () => {
  let answer: (v: unknown) => void = () => undefined;
  herdrStatuses.mockReturnValueOnce(new Promise((r) => (answer = r)));
  stop = startHerdrStatus();
  useJig.setState((s) => ({ prefs: { ...s.prefs, useHerdr: false } }));
  answer({ "/x/a": { status: "working", seq: 1 } });
  await wait(0);
  expect(seen()).toEqual({});
});

it("un cambio se ve en menos de 3 segundos", async () => {
  stop = startHerdrStatus();
  await wait(0);
  herdrStatuses.mockResolvedValue({ "/x/a": { status: "working", seq: 3 } });
  await wait(2_900);
  expect(useAgent.getState().status.a).toBe("working");
});

it("si herdr falla, el último dato vale 10 segundos", async () => {
  stop = startHerdrStatus();
  await wait(0);
  herdrStatuses.mockRejectedValue(new Error("colgado"));
  await wait(9_000);
  expect(seen()).toEqual({ a: "idle" });
  await wait(4_000);
  expect(seen()).toEqual({});
});

it("una falla que se repite se anota una sola vez", async () => {
  // El store también avisa acá (no tiene dónde guardar la sesión): solo cuentan los de herdr.
  const warnings = () => vi.mocked(console.warn).mock.calls.filter(([tag]) => String(tag).startsWith("[herdr]"));
  herdrStatuses.mockRejectedValue(new Error("sin snapshot"));
  stop = startHerdrStatus();
  await wait(20_000);
  expect(warnings()).toHaveLength(1);
  herdrStatuses.mockResolvedValueOnce({});
  await wait(4_000);
  expect(warnings()).toHaveLength(2);
});

it("una consulta colgada no se encima con otra, y su dato también vence", async () => {
  stop = startHerdrStatus();
  await wait(0);
  herdrStatuses.mockReturnValue(new Promise(() => undefined));
  await wait(20_000);
  expect(herdrStatuses).toHaveBeenCalledTimes(2);
  expect(seen()).toEqual({});
});

it("al despertar la Mac, un dato fresco reemplaza al viejo sin pasar por «sin dato»", async () => {
  stop = startHerdrStatus();
  await wait(0);
  const drops: unknown[] = [];
  const unsubscribe = useAgent.subscribe((s) => void (s.herdr.a === undefined && drops.push(s)));
  vi.setSystemTime(Date.now() + 3_600_000);
  await wait(2_000);
  unsubscribe();
  expect(drops).toHaveLength(0);
  expect(seen()).toEqual({ a: "idle" });
});

it("con «Usar herdr» apagado no pregunta y olvida lo que sabía", async () => {
  stop = startHerdrStatus();
  await wait(0);
  useJig.setState((s) => ({ prefs: { ...s.prefs, useHerdr: false } }));
  await wait(5_000);
  expect(herdrStatuses).toHaveBeenCalledTimes(1);
  expect(seen()).toEqual({});
});
