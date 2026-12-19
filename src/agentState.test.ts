import { describe, expect, it } from "vitest";

import { agentStateOf, needOf, type AgentSignals } from "./agentState";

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

  it("un turno terminado no cuenta como algo que te frena", () => {
    expect(needOf("attention", undefined)).toBeNull();
    expect(needOf("working", undefined)).toBeNull();
  });
});
