import { describe, expect, it, vi } from "vitest";

import {
  acknowledge,
  bindAgentPty,
  freshLimits,
  handleBridgeMsg,
  hasDraft,
  mergeLimits,
  reconcileAgent,
  reportActivity,
  reportInput,
  reportScreen,
  useAgent,
  type BridgeMsg,
} from "./agent";
import { needOf } from "./agentState";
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

const event = (pty: number, name: "start" | "prompt" | "stop" | "interrupt" | "notification" | "end"): BridgeMsg => ({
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

  it("un permiso viejo repetido no levanta 'te espera': es un turno sin terminar", () => {
    bindAgentPty(42, "r2");
    handleBridgeMsg(event(42, "notification"), true);
    expect(useAgent.getState().status.r2).toBe("working");
    expect(useAgent.getState().reason.r2).toBeUndefined();
    handleBridgeMsg(event(42, "end"));
  });

  const { getState } = useAgent;
  const permission = (pty: number, ts = 100): BridgeMsg => ({
    kind: "event",
    pty,
    event: "permission",
    ts,
    message: "npm publish",
    tool: "Bash",
  });
  const tool = (pty: number, since: number, name: string | null = "Bash", agent: string | null = null): BridgeMsg => ({
    kind: "tool",
    pty,
    tool: name,
    target: null,
    agent,
    since,
  });

  it("un permiso dice qué quiere hacer, y mirarlo no lo contesta", () => {
    bindAgentPty(50, "s0");
    handleBridgeMsg(event(50, "prompt"));
    handleBridgeMsg(permission(50));
    expect(getState().reason.s0).toBe("Permiso: $ npm publish");
    // Todavía no lo hizo: va en infinitivo.
    handleBridgeMsg({ ...permission(50), tool: "Edit", message: "/a/src/api.ts" } as BridgeMsg);
    expect(getState().reason.s0).toBe("Permiso: Editar api.ts");
    acknowledge("s0");
    expect(needOf(getState().status.s0, getState().reason.s0)).toBe("permission");
    // La herramienta que lo pidió arrancó antes: no significa que lo contestaste.
    handleBridgeMsg(tool(50, 99));
    expect(needOf(getState().status.s0, getState().reason.s0)).toBe("permission");
    // Terminó de correr: lo aprobaste (aunque haya sido desde otro lado).
    handleBridgeMsg(tool(50, 0, null));
    expect(getState().status.s0).toBe("working");
    handleBridgeMsg(event(50, "end"));
  });

  it("cortarlo con Esc lo deja en reposo, sin decir que terminó", () => {
    bindAgentPty(51, "s1");
    handleBridgeMsg(event(51, "prompt"));
    handleBridgeMsg(event(51, "interrupt"));
    expect(getState().status.s1).toBe("idle");
    expect(getState().lastTurnEnd.s1).toBeUndefined();
    expect(getState().lastInterrupt.s1).toBeGreaterThan(0);
  });

  it("rechazar un permiso en un Claude sin 'Interrupt' no queda trabajando para siempre", () => {
    vi.useFakeTimers();
    bindAgentPty(52, "s2");
    handleBridgeMsg(event(52, "prompt"));
    reportScreen("s2", "Do you want to proceed?");
    reportScreen("s2", null);
    expect(getState().status.s2).toBe("working");
    vi.advanceTimersByTime(13_000);
    expect(getState().status.s2).toBe("idle");
    vi.useRealTimers();
  });

  it("un error de la API es una falla, no un turno terminado, hasta el próximo mensaje", () => {
    bindAgentPty(53, "s3");
    handleBridgeMsg(event(53, "prompt"));
    handleBridgeMsg({ kind: "event", pty: 53, event: "failure", ts: 1, message: "rate_limit" });
    expect(getState().failure.s3).toBe("Límite de uso");
    handleBridgeMsg(event(53, "prompt"));
    expect(getState().failure.s3).toBeUndefined();
    handleBridgeMsg(event(53, "end"));
  });

  it("si 'terminó' pero sigue usando herramientas, trabaja; las de un subagente no cuentan", () => {
    bindAgentPty(54, "s4");
    handleBridgeMsg({ kind: "event", pty: 54, event: "stop", ts: 200, message: null });
    handleBridgeMsg(tool(54, 201, "Read", "Explore"));
    expect(getState().status.s4).not.toBe("working");
    handleBridgeMsg(tool(54, 201, "Read"));
    expect(getState().status.s4).toBe("working");
    handleBridgeMsg(event(54, "end"));
  });

  it("suspender la Mac no cuenta como silencio", () => {
    vi.useFakeTimers();
    bindAgentPty(55, "s5");
    handleBridgeMsg(event(55, "prompt"));
    reportActivity("s5");
    vi.setSystemTime(Date.now() + 3_600_000); // el reloj salta sin que corran los timers
    vi.advanceTimersByTime(12_000);
    expect(getState().status.s5).toBe("working");
    vi.advanceTimersByTime(13_000);
    expect(getState().status.s5).toBe("idle");
    vi.useRealTimers();
  });

  it("los subagentes en segundo plano siguen a la vista después de terminar el turno", () => {
    bindAgentPty(56, "s6");
    handleBridgeMsg({ kind: "subagents", pty: 56, list: [{ id: "a", type: "Explore", since: 1 }] });
    handleBridgeMsg({ kind: "event", pty: 56, event: "stop", ts: 1, message: null, background: 1 });
    expect(getState().subagents.s6).toHaveLength(1);
    handleBridgeMsg({ kind: "event", pty: 56, event: "stop", ts: 2, message: null, background: 0 });
    expect(getState().subagents.s6).toBeUndefined();
  });

  it("sabe si dejaste un mensaje a medio escribir", () => {
    reportInput("s7", "hola");
    expect(hasDraft("s7")).toBe(true);
    reportInput("s7", "\x1b[A"); // una flecha no escribe
    for (const _ of "hola") reportInput("s7", "\x7f");
    expect(hasDraft("s7")).toBe(false);
    reportInput("s7", "otra cosa");
    reportInput("s7", "\r");
    expect(hasDraft("s7")).toBe(false);
    for (const key of ["\x01", "\x05", "\t", "\x0c"]) reportInput("s7", key); // ⌃A, ⌃E, Tab, ⌃L
    expect(hasDraft("s7")).toBe(false);
    reportInput("s7", "dos palabras");
    reportInput("s7", "\x17"); // ⌥⌫
    expect(hasDraft("s7")).toBe(true);
    reportInput("s7", "\x17");
    expect(hasDraft("s7")).toBe(false);
    reportInput("s7", "me arrepentí");
    reportInput("s7", "\x1b");
    reportInput("s7", "\x1b"); // Esc Esc borra el input
    expect(hasDraft("s7")).toBe(false);
  });

  it("contestar un permiso con un número no deja un borrador falso", () => {
    bindAgentPty(57, "s8");
    handleBridgeMsg(event(57, "prompt"));
    handleBridgeMsg(permission(57));
    reportInput("s8", "1");
    handleBridgeMsg(event(57, "interrupt"));
    expect(hasDraft("s8")).toBe(false);
  });

  it("una herramienta de un subagente que termina no contesta el permiso pendiente", () => {
    bindAgentPty(58, "s9");
    handleBridgeMsg(event(58, "prompt"));
    handleBridgeMsg(permission(58));
    handleBridgeMsg(tool(58, 105, "Read", "Explore"));
    handleBridgeMsg(tool(58, 0, null));
    expect(needOf(getState().status.s9, getState().reason.s9)).toBe("permission");
    handleBridgeMsg(event(58, "end"));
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
  it("un informe atrasado no hace retroceder el uso; una ventana nueva sí lo reinicia", () => {
    const at = (fiveHourPct: number, fiveHourResets: string) => ({ fiveHourPct, fiveHourResets, sevenDayPct: 30, sevenDayResets: "9000", at: 0 });
    expect(mergeLimits(at(70, "5000"), at(20, "5000")).fiveHourPct).toBe(70);
    expect(mergeLimits(at(70, "5000"), at(2, "8000")).fiveHourPct).toBe(2);
    expect(mergeLimits(at(2, "8000"), at(70, "5000")).fiveHourPct).toBe(2);
  });

  it("una ventana ya renovada no muestra su porcentaje viejo", () => {
    const limits = { fiveHourPct: 80, fiveHourResets: "1000", sevenDayPct: 30, sevenDayResets: "9000", at: 0 };
    const now = 2000 * 1000; // segundos → ms: pasó la de 5 horas, no la semanal
    expect(freshLimits(limits, now)).toMatchObject({ fiveHourPct: null, sevenDayPct: 30, sevenDayResets: "9000" });
    expect(freshLimits(limits, 500 * 1000)).toEqual(limits);
    expect(freshLimits(null, now)).toBeNull();
  });
});
