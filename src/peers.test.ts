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

import { bindAgentPty, handleBridgeMsg } from "./agent";
import { handlePeerMsg, usePeers } from "./peers";
import { useJig } from "./store";

const flush = () => new Promise((r) => setTimeout(r, 0));
const peer = (pty: number, to: string, reply = false) =>
  ({ kind: "peer", pty, to, reply, body: "armá la pantalla" }) as const;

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
