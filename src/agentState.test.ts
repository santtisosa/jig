import { describe, expect, it } from "vitest";

import { useAgent } from "./agent";
import { agentStateOf, hasSignal, needOf, nextNeedy, type AgentSignals } from "./agentState";

const signals = (over: Partial<AgentSignals>): AgentSignals => ({
  isStarted: true,
  status: "idle",
  isLive: true,
  queued: 0,
  ...over,
});

describe("agentStateOf", () => {
  it("distingue permiso, pregunta y turno terminado", () => {
    const permission = "Claude needs your permission to use Bash";
    expect(agentStateOf(signals({ status: "attention", reason: permission }))).toBe("permission");
    expect(agentStateOf(signals({ status: "waiting", reason: "Do you want to proceed?" }))).toBe("permission");
    expect(agentStateOf(signals({ status: "waiting", reason: "¿Qué base uso?" }))).toBe("question");
    expect(agentStateOf(signals({ status: "waiting" }))).toBe("question");
    expect(agentStateOf(signals({ status: "attention" }))).toBe("done");
  });

  it("sin señal de Claude no es lo mismo que en reposo ni que sin abrir", () => {
    expect(agentStateOf(signals({}))).toBe("idle");
    expect(agentStateOf(signals({ isLive: false }))).toBe("offline");
    expect(agentStateOf(signals({ isLive: false, isStarted: false }))).toBe("closed");
  });

  it("la cola solo se ve en un agente libre", () => {
    expect(agentStateOf(signals({ queued: 2 }))).toBe("queued");
    expect(agentStateOf(signals({ queued: 2, status: "working" }))).toBe("working");
    expect(agentStateOf(signals({ queued: 2, isLive: false }))).toBe("offline");
  });

  it("un turno que falló no figura como terminado", () => {
    expect(agentStateOf(signals({ status: "attention", failure: "Límite de uso" }))).toBe("failed");
    expect(agentStateOf(signals({ status: "working", failure: "Límite de uso" }))).toBe("working");
  });

  it("⌘⇧J recorre a todos: frenados (el que espera hace más, primero), fallados y terminados", () => {
    useAgent.setState({
      status: { a: "attention", b: "attention", c: "attention", d: "attention", e: "working" },
      reason: { b: "Permiso: $ x", c: "¿Cuál?" },
      failure: { d: "Límite de uso" },
      since: { a: 1, b: 20, c: 10, d: 5, e: 1 },
      live: {},
    });
    const names = ["a", "b", "c", "d", "e"];
    const walk = [nextNeedy(names, "e")];
    for (let i = 0; i < 4; i++) walk.push(nextNeedy(names, walk[i]));
    expect(walk).toEqual(["c", "b", "d", "a", "c"]);
    expect(nextNeedy(["a"], "a")).toBeNull();
    expect(nextNeedy(["e"], null)).toBeNull();
  });

  it("sin avisos de Claude alcanza con lo que lee herdr", () => {
    const store = { live: { conAvisos: true, sinNada: false }, herdr: { conHerdr: "idle" as const } };
    expect(hasSignal(store, "conAvisos")).toBe(true);
    expect(hasSignal(store, "conHerdr")).toBe(true);
    expect(hasSignal(store, "sinNada")).toBe(false);
  });

  it("un turno terminado no cuenta como algo que te frena", () => {
    expect(needOf("attention", undefined)).toBeNull();
    expect(needOf("working", undefined)).toBeNull();
  });
});
