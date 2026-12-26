import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: () => Promise.resolve(true),
  requestPermission: () => Promise.resolve("granted"),
  sendNotification,
}));

import {
  acknowledge,
  bindAgentPty,
  handleBridgeMsg,
  renameAgent,
  reportActivity,
  reportHerdr,
  reportScreen,
  resetAgent,
  useAgent,
} from "./agent";
import { useJig } from "./store";

const statusOf = (project: string) => useAgent.getState().status[project] ?? "idle";
const reasonOf = (project: string) => useAgent.getState().reason[project];
const event = (pty: number, name: "start" | "prompt" | "stop") =>
  handleBridgeMsg({ kind: "event", pty, event: name, ts: 0, message: null });
const statusline = (pty: number) =>
  handleBridgeMsg({
    kind: "status",
    pty,
    model: null,
    contextPct: null,
    costUsd: null,
    linesAdded: null,
    linesRemoved: null,
    fiveHourPct: null,
    fiveHourResets: null,
    sevenDayPct: null,
    sevenDayResets: null,
  });
/** Deja pasar el tiempo y las promesas de `notify`. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("estado leído por herdr (Claude sin avisos)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sendNotification.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useJig.setState((s) => ({ activeProject: null, prefs: { ...s.prefs, notifyWhenDone: true } }));
  });

  it("un turno que termina avisa una sola vez, y mirarlo lo borra", async () => {
    reportHerdr("h1", "idle");
    reportHerdr("h1", "working");
    expect(statusOf("h1")).toBe("working");
    await wait(10_000);
    reportHerdr("h1", "done");
    await wait(0);
    expect(statusOf("h1")).toBe("attention");
    reportHerdr("h1", "done");
    reportHerdr("h1", "idle");
    await wait(0);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(statusOf("h1")).toBe("attention");
    acknowledge("h1");
    reportHerdr("h1", "done");
    expect(statusOf("h1")).toBe("idle");
  });

  it("lo primero que se lee no avisa", async () => {
    reportHerdr("h2", "done");
    reportHerdr("h3", "blocked");
    await wait(0);
    expect(statusOf("h2")).toBe("idle");
    expect(reasonOf("h3")).toBe("Claude te está esperando.");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("los redibujos del arranque no cuentan como un turno", async () => {
    reportActivity("h4");
    await wait(2_000);
    reportActivity("h4");
    await wait(2_000);
    reportActivity("h4");
    await wait(2_000);
    reportHerdr("h4", "idle");
    await wait(10_000);
    expect(statusOf("h4")).toBe("idle");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("si pregunta en pleno turno avisa, y al contestarle sigue trabajando", async () => {
    reportHerdr("h5", "working");
    await wait(5_000);
    reportHerdr("h5", "blocked");
    reportHerdr("h5", "blocked");
    await wait(0);
    expect(statusOf("h5")).toBe("attention");
    expect(reasonOf("h5")).toBe("Claude te está esperando.");
    expect(sendNotification).toHaveBeenCalledTimes(1);
    reportHerdr("h5", "working");
    expect(statusOf("h5")).toBe("working");
    expect(reasonOf("h5")).toBeUndefined();
  });

  it("el diálogo que Jig lee en pantalla gana y dice qué pregunta", async () => {
    reportHerdr("h6", "working");
    reportHerdr("h6", "blocked");
    reportScreen("h6", "Do you want to proceed?");
    reportHerdr("h6", "blocked");
    expect(statusOf("h6")).toBe("waiting");
    expect(reasonOf("h6")).toBe("Do you want to proceed?");
    reportScreen("h6", null);
    // Sin reloj de silencio: sigue trabajando hasta que herdr diga otra cosa.
    await wait(10_000);
    expect(statusOf("h6")).toBe("working");
  });

  it("con dato de herdr, la salida de la terminal no cambia el estado", () => {
    reportHerdr("h7", "idle");
    reportActivity("h7");
    expect(statusOf("h7")).toBe("idle");
  });

  it("si herdr deja de contestar en pleno turno, se vuelve a adivinar por la salida", async () => {
    reportHerdr("h8", "working");
    await wait(5_000);
    reportHerdr("h8", null);
    expect(statusOf("h8")).toBe("working");
    expect(useAgent.getState().herdr.h8).toBeUndefined();
    await wait(3_000);
    expect(statusOf("h8")).toBe("attention");
  });

  it("si herdr deja de contestar, una pregunta suya no queda pegada", () => {
    reportHerdr("h9", "blocked");
    reportHerdr("h9", null);
    expect(statusOf("h9")).toBe("idle");
    expect(reasonOf("h9")).toBeUndefined();
  });

  it("si los avisos llegan después, lo que dijo herdr no queda pegado", async () => {
    bindAgentPty(911, "h11");
    reportHerdr("h11", "blocked"); // ej. el diálogo de confianza, antes de que Claude arranque
    event(911, "start");
    expect(statusOf("h11")).toBe("idle");
    expect(reasonOf("h11")).toBeUndefined();
    bindAgentPty(912, "h12");
    reportHerdr("h12", "working");
    event(912, "start");
    await wait(15_000);
    expect(statusOf("h12")).toBe("idle");
  });

  it("si al abrir Jig llega la statusline y después el inicio, «Trabajando» tampoco queda pegado", async () => {
    bindAgentPty(941, "h41");
    reportHerdr("h41", "working");
    statusline(941);
    event(941, "start");
    expect(statusOf("h41")).toBe("working");
    await wait(15_000);
    expect(statusOf("h41")).toBe("idle");
  });

  it("sin herdr, un silencio de Codex no es un fin de turno", async () => {
    useJig.setState({ config: { groups: [], projects: [{ name: "h42", path: "/p/h42", agent: "codex" }] } });
    reportActivity("h42");
    await wait(10_000);
    expect(statusOf("h42")).toBe("idle");
    reportHerdr("h42", "idle");
    reportHerdr("h42", "working");
    await wait(10_000);
    reportHerdr("h42", null);
    reportActivity("h42");
    await wait(10_000);
    expect(sendNotification).not.toHaveBeenCalled();
    // Cuando herdr vuelve, el turno que terminó en el medio sí avisa.
    reportHerdr("h42", "done");
    await wait(0);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    useJig.setState({ config: null });
  });

  it("una consulta sin dato en pleno turno no se come el aviso", async () => {
    reportHerdr("h13", "working");
    reportHerdr("h14", "working");
    await wait(10_000);
    reportHerdr("h13", null);
    reportHerdr("h14", null);
    await wait(2_000);
    reportHerdr("h13", "idle");
    reportHerdr("h14", "blocked");
    await wait(0);
    expect(statusOf("h13")).toBe("attention");
    expect(reasonOf("h13")).toBeUndefined();
    expect(reasonOf("h14")).toBe("Claude te está esperando.");
    expect(sendNotification).toHaveBeenCalledTimes(2);
  });

  it("una consulta sin dato en plena pregunta no la avisa de nuevo", async () => {
    reportHerdr("h15", "working");
    await wait(5_000);
    reportHerdr("h15", "blocked");
    reportHerdr("h15", null);
    reportHerdr("h15", "blocked");
    await wait(0);
    expect(reasonOf("h15")).toBe("Claude te está esperando.");
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("renombrar en pleno turno no pierde el aviso; relanzar empieza de cero", async () => {
    reportHerdr("h16", "working");
    reportHerdr("h17", "working");
    await wait(10_000);
    renameAgent("h16", "h16b");
    reportHerdr("h16b", "done");
    resetAgent("h17");
    reportHerdr("h17", "done");
    await wait(0);
    expect(statusOf("h16b")).toBe("attention");
    expect(statusOf("h17")).toBe("idle");
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("la statusline sola no borra una pregunta; una sesión nueva sí", () => {
    bindAgentPty(918, "h18");
    reportHerdr("h18", "working");
    reportHerdr("h18", "blocked");
    statusline(918);
    expect(reasonOf("h18")).toBe("Claude te está esperando.");
    event(918, "start");
    expect(reasonOf("h18")).toBeUndefined();
  });

  it("no notifica si lo estás mirando ni con las notificaciones apagadas", async () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    useJig.setState({ route: "workspace", activeProject: "h19" });
    reportHerdr("h19", "working");
    await wait(10_000);
    reportHerdr("h19", "idle");
    expect(statusOf("h19")).toBe("idle");
    useJig.setState((s) => ({ activeProject: null, prefs: { ...s.prefs, notifyWhenDone: false } }));
    reportHerdr("h20", "working");
    await wait(10_000);
    reportHerdr("h20", "idle");
    await wait(0);
    expect(statusOf("h20")).toBe("attention");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("con avisos de Claude mandan ellos, y pasar de una fuente a la otra no repite el aviso", async () => {
    bindAgentPty(910, "h10");
    reportHerdr("h10", "working");
    await wait(5_000);
    event(910, "prompt");
    reportHerdr("h10", "idle");
    expect(statusOf("h10")).toBe("working");
    await wait(5_000);
    event(910, "stop");
    reportHerdr("h10", "working");
    reportHerdr("h10", "done");
    await wait(0);
    expect(statusOf("h10")).toBe("attention");
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });
});
