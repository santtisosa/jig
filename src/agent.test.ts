import { describe, expect, it } from "vitest";

import { bindAgentPty, freshLimits, handleBridgeMsg, reconcileAgent, reportActivity, reportScreen, useAgent, type BridgeMsg } from "./agent";
import { shownTerminal, useJig } from "./store";

describe("estado esperando tu respuesta", () => {
  it("un diálogo pone 'waiting' con su título y los redibujos no lo pisan", () => {
    reportScreen("p1", "This session belongs to another account");
    expect(useAgent.getState().status.p1).toBe("waiting");
    expect(useAgent.getState().reason.p1).toBe("This session belongs to another account");
    reportActivity("p1"); // el menú se redibuja
    expect(useAgent.getState().status.p1).toBe("waiting");
  });

  it("al contestar, sin turno en curso, vuelve a reposo", () => {
    reportScreen("p2", "Do you want to proceed?");
    reportScreen("p2", null);
    expect(useAgent.getState().status.p2).toBe("idle");
    expect(useAgent.getState().reason.p2).toBeUndefined();
  });

  it("sin diálogo no toca otros estados", () => {
    useAgent.getState().setStatus("p3", "attention");
    reportScreen("p3", null);
    expect(useAgent.getState().status.p3).toBe("attention");
  });
});

const event = (pty: number, name: "start" | "prompt" | "stop" | "notification" | "end"): BridgeMsg => ({
  kind: "event",
  pty,
  event: name,
  ts: 0,
  message: null,
});
const status = (pty: number): BridgeMsg => ({
  kind: "status",
  pty,
  model: "opus",
  contextPct: 40,
  costUsd: 1,
  linesAdded: 0,
  linesRemoved: 0,
  fiveHourPct: null,
  fiveHourResets: null,
  sevenDayPct: null,
  sevenDayResets: null,
});

describe("estado real de Claude", () => {
  it("la configuración de un bot tapa su terminal: ahí también avisa", () => {
    const at = { route: "workspace" as const, activeProject: "Bot" };
    expect(shownTerminal({ ...at, botTab: {} })).toBe("Bot");
    expect(shownTerminal({ ...at, botTab: { Bot: "config" } })).toBeNull();
    expect(shownTerminal({ ...at, route: "agents", botTab: {} })).toBeNull();
  });

  it("un permiso del proyecto activo avisa si estás en otra vista", () => {
    bindAgentPty(40, "r0");
    const before = useJig.getState();
    useJig.setState({ activeProject: "r0", route: "agents" });
    handleBridgeMsg({ ...event(40, "notification"), message: "Claude needs your permission to use Bash" } as BridgeMsg);
    expect(useAgent.getState().status.r0).toBe("attention");
    useJig.setState({ activeProject: before.activeProject, route: before.route });
  });

  it("un 'stop' repetido al reabrir Jig no avisa ni inventa la hora del fin", () => {
    bindAgentPty(41, "r1");
    handleBridgeMsg(event(41, "stop"), true);
    expect(useAgent.getState().status.r1).toBe("idle");
    expect(useAgent.getState().lastTurnEnd.r1).toBeUndefined();
    expect(useAgent.getState().live.r1).toBe(true);
  });

  it("un permiso viejo repetido no levanta 'te espera'", () => {
    bindAgentPty(42, "r2");
    handleBridgeMsg(event(42, "notification"), true);
    expect(useAgent.getState().status.r2 ?? "idle").toBe("idle");
  });

  it("si el proceso de la terminal ya no es Claude, la sesión se da por terminada", async () => {
    bindAgentPty(43, "r3");
    handleBridgeMsg(status(43));
    handleBridgeMsg(event(43, "prompt"), true);
    expect(useAgent.getState().status.r3).toBe("working");
    await reconcileAgent("r3", () => Promise.resolve(null)); // no se sabe: no toca nada
    expect(useAgent.getState().live.r3).toBe(true);
    await reconcileAgent("r3", () => Promise.resolve(false));
    expect(useAgent.getState().live.r3).toBe(false);
    expect(useAgent.getState().status.r3).toBe("idle");
    expect(useAgent.getState().meter.r3).toBeUndefined();
  });

  it("con Claude en primer plano no cambia nada", async () => {
    bindAgentPty(44, "r4");
    handleBridgeMsg(event(44, "prompt"), true);
    await reconcileAgent("r4", () => Promise.resolve(true));
    expect(useAgent.getState().status.r4).toBe("working");
    handleBridgeMsg(event(44, "end"));
  });
});

describe("límites de la cuenta", () => {
  it("una ventana ya renovada no muestra su porcentaje viejo", () => {
    const limits = { fiveHourPct: 80, fiveHourResets: "1000", sevenDayPct: 30, sevenDayResets: "9000", at: 0 };
    const now = 2000 * 1000; // segundos → ms: pasó la de 5 horas, no la semanal
    expect(freshLimits(limits, now)).toMatchObject({ fiveHourPct: null, sevenDayPct: 30, sevenDayResets: "9000" });
    expect(freshLimits(limits, 500 * 1000)).toEqual(limits);
    expect(freshLimits(null, now)).toBeNull();
  });
});
