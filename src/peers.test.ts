import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ path: string; text: string }> = [];
vi.mock("./terminal/registry", () => ({
  sendRawToClaude: vi.fn(async (path: string, text: string) => {
    sent.push({ path, text });
    return true;
  }),
}));
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  botGrantDir: vi.fn(async () => undefined),
  bridgeRoster: vi.fn(async () => undefined),
}));

import { bindAgentPty, handleBridgeMsg, useAgent } from "./agent";
import { handlePeerMsg, startPeers, usePeers } from "./peers";
import { useJig } from "./store";

const flush = () => new Promise((r) => setTimeout(r, 0));
const peer = (pty: number, to: string, reply = false) =>
  ({ kind: "peer", pty, to, reply, body: "armá la pantalla", cwd: null }) as const;
/** Pedido de Atlas (pty 1) con `jig-send`. */
const ask = (to: string, body: string) => handlePeerMsg({ kind: "peer", pty: 1, to, reply: false, body, cwd: null });

describe("pedidos entre agentes", () => {
  beforeEach(() => {
    sent.length = 0;
    useJig.setState({
      config: {
        groups: [],
        projects: [
          { name: "Atlas", path: "/p/atlas" },
          { name: "Designer", path: "/b/Designer", bot: true },
          { name: "Writer", path: "/b/Writer", bot: true },
        ],
      },
    });
    bindAgentPty(1, "Atlas");
  });

  it("espera a que Claude esté vivo y entrega con quién lo pide", async () => {
    handlePeerMsg(peer(1, "Designer"));
    await flush();
    expect(sent).toEqual([]); // Designer todavía no arrancó Claude
    expect(usePeers.getState().queue.Designer).toHaveLength(1);
    expect(useJig.getState().started).toContain("Designer"); // se abrió en segundo plano

    bindAgentPty(2, "Designer");
    const start = { kind: "event", pty: 2, event: "start", ts: 0, message: null } as const;
    handleBridgeMsg(start);
    handlePeerMsg(start);
    await new Promise((r) => setTimeout(r, 1600)); // acceso a la carpeta de Atlas antes del pedido
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe("/b/Designer");
    expect(sent[0].text).toBe("[pedido de Atlas] (carpeta de Atlas: /p/atlas) armá la pantalla");
    expect(usePeers.getState().servingFor.Designer).toBe("Atlas");
  });

  it("el tope frena al destino y no se reanuda solo", async () => {
    vi.useFakeTimers();
    bindAgentPty(4, "Loop");
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Loop", path: "/p/loop" }] },
    }));
    handleBridgeMsg({ kind: "event", pty: 4, event: "start", ts: 0, message: null });
    for (let i = 0; i < 9; i++) {
      handlePeerMsg(peer(1, "Loop", true));
      await vi.advanceTimersByTimeAsync(6000); // pasa SETTLE_MS: queda libre otra vez
    }
    const toLoop = () => sent.filter((m) => m.path === "/p/loop").length;
    expect(toLoop()).toBe(8);
    expect(usePeers.getState().queue.Loop).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000); // la ventana pasa, pero sigue frenado
    expect(toLoop()).toBe(8);
    vi.useRealTimers();
  });

  it("un pedido queda en la actividad: en cola → en curso → listo", async () => {
    vi.useFakeTimers();
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Scribe", path: "/b/Scribe", bot: true }] },
    }));
    bindAgentPty(5, "Scribe");
    handleBridgeMsg({ kind: "event", pty: 5, event: "start", ts: 0, message: null });
    await vi.advanceTimersByTimeAsync(6000); // pasa SETTLE_MS de entregas anteriores
    ask("Scribe", "escribí el README");
    const last = () => usePeers.getState().log[usePeers.getState().log.length - 1];
    expect(last()).toMatchObject({ from: "Atlas", to: "Scribe", status: "working" });
    await vi.advanceTimersByTimeAsync(1600); // acceso a la carpeta de Atlas
    expect(sent[sent.length - 1]?.text).toBe("[pedido de Atlas] (carpeta de Atlas: /p/atlas) escribí el README");
    /** El camino real: primero el estado, después la cola (hotkeys.ts). */
    const arrive = (event: "prompt" | "stop" | "interrupt") => {
      const msg = { kind: "event", pty: 5, event, ts: 0, message: null } as const;
      handleBridgeMsg(msg);
      handlePeerMsg(msg);
    };
    arrive("prompt");
    await vi.advanceTimersByTimeAsync(6000);
    arrive("stop");
    expect(last().status).toBe("done");

    ask("Scribe", "ahora el changelog");
    await vi.advanceTimersByTimeAsync(1600);
    arrive("prompt");
    await vi.advanceTimersByTimeAsync(6000);
    arrive("interrupt"); // lo cortaste con Esc: no quedó hecho
    expect(last().status).toBe("failed");
    vi.useRealTimers();
  });

  it("un pedido que Claude nunca empieza termina en «falló», no en «listo»", async () => {
    vi.useFakeTimers();
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Quieto", path: "/b/Quieto", bot: true }] },
    }));
    bindAgentPty(6, "Quieto");
    handleBridgeMsg({ kind: "event", pty: 6, event: "start", ts: 0, message: null });
    await vi.advanceTimersByTimeAsync(6000);
    ask("Quieto", "hacé algo");
    const last = () => usePeers.getState().log[usePeers.getState().log.length - 1];
    expect(last().status).toBe("working");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last().status).toBe("working"); // libre pero nunca trabajó: todavía no es «listo»
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(last().status).toBe("failed");
    expect(usePeers.getState().servingFor.Quieto).toBeUndefined();
    vi.useRealTimers();
  });

  it("un destino que no existe no entra a la cola; un split se identifica por su carpeta", () => {
    const before = usePeers.getState().log.length;
    handlePeerMsg(peer(1, "Nadie"));
    expect(usePeers.getState().log.length).toBe(before);
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Lejos", path: "/b/Lejos", bot: true }] },
    }));
    handlePeerMsg({ kind: "peer", pty: 99, to: "Lejos", reply: false, body: "hola", cwd: "/p/atlas/src" });
    const last = usePeers.getState().log[usePeers.getState().log.length - 1];
    expect(last).toMatchObject({ from: "Atlas", to: "Lejos" });
  });

  it("un pedido que espera detrás de un trabajo largo se entrega, no falla", async () => {
    vi.useFakeTimers();
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Largo", path: "/b/Largo", bot: true }] },
    }));
    bindAgentPty(8, "Largo");
    handleBridgeMsg({ kind: "event", pty: 8, event: "start", ts: 0, message: null });
    useAgent.getState().setStatus("Largo", "working");
    ask("Largo", "cuando puedas");
    const last = () => usePeers.getState().log[usePeers.getState().log.length - 1];
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(last().status).toBe("queued");
    useAgent.getState().setStatus("Largo", "idle");
    await vi.advanceTimersByTimeAsync(6000);
    expect(last().status).toBe("working");
    vi.useRealTimers();
  });

  it("reiniciar el bot a mitad de un pedido lo marca «falló»", async () => {
    vi.useFakeTimers();
    const stop = startPeers();
    useJig.setState((s) => ({
      config: { groups: [], projects: [...(s.config?.projects ?? []), { name: "Corte", path: "/b/Corte", bot: true }] },
    }));
    bindAgentPty(7, "Corte");
    handleBridgeMsg({ kind: "event", pty: 7, event: "start", ts: 0, message: null });
    await vi.advanceTimersByTimeAsync(6000);
    ask("Corte", "hacé algo largo");
    const last = () => usePeers.getState().log[usePeers.getState().log.length - 1];
    expect(last().status).toBe("working");
    useJig.getState().restartClaude("Corte");
    expect(last().status).toBe("failed");
    expect(usePeers.getState().servingFor.Corte).toBeUndefined();
    stop();
    vi.useRealTimers();
  });

  it("una respuesta no deja al destino trabajando para nadie", async () => {
    bindAgentPty(3, "Writer");
    const start = { kind: "event", pty: 3, event: "start", ts: 0, message: null } as const;
    handleBridgeMsg(start);
    handlePeerMsg(peer(1, "Writer", true));
    await flush();
    expect(sent[sent.length - 1]?.text).toBe("[respuesta de Atlas] armá la pantalla");
    expect(usePeers.getState().servingFor.Writer).toBeUndefined();
  });
});
