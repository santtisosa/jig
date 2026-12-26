import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sent = vi.hoisted((): string[] => []);
vi.mock("./terminal/registry", () => ({
  isClaudeReady: vi.fn(async () => true),
  submitToAgent: vi.fn((_path: string, text: string) => {
    sent.push(text.split("\n")[0]);
    return true;
  }),
}));
const herdrStatuses = vi.hoisted(() => vi.fn());
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  bridgeRoster: vi.fn(async () => undefined),
  herdrStatuses,
}));

const KEY = "jig-peers";
const HOUR_MS = 60 * 60_000;
const disk = new Map<string, string>();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let closeJig: () => void = () => undefined;

/** Abre un Jig nuevo (memoria vacía) con lo que haya en el disco. `isLate`: la configuración llega después. */
async function openJig(isLate = true) {
  closeJig();
  vi.resetModules();
  const { useJig } = await import("./store");
  const { bindAgentPty } = await import("./agent");
  const { startHerdrStatus } = await import("./herdrStatus");
  const { toast } = await import("./ui/toast");
  const errors: string[] = [];
  vi.spyOn(toast, "error").mockImplementation((title: string) => void errors.push(title));
  const { handlePeerMsg, startPeers, usePeers } = await import("./peers");
  const projects = ["Atlas", "Bot"].map((name) => ({ name, path: `/p/${name}` }));
  const configure = () =>
    useJig.setState((s) => ({ config: { groups: [], projects }, prefs: { ...s.prefs, useHerdr: true } }));
  if (!isLate) configure();
  const stops = [startPeers(), startHerdrStatus()];
  closeJig = () => stops.forEach((stop) => stop());
  bindAgentPty(1, "Atlas");
  if (isLate) configure();
  await wait(0);
  return {
    errors,
    ask: (body: string) => handlePeerMsg({ kind: "peer", pty: 1, to: "Bot", reply: false, body, cwd: null }),
    log: () => usePeers.getState().log.map((r) => [r.body, r.status]),
  };
}
const herdrSays = (status: string, seq: number) => herdrStatuses.mockResolvedValue({ "/p/Bot": { status, seq } });

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  disk.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => void disk.set(key, value),
    removeItem: (key: string) => void disk.delete(key),
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  herdrSays("working", 1);
});
afterEach(() => {
  closeJig();
  closeJig = () => undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("los pedidos en cola siguen ahí al reabrir, en orden, y se entregan solos", async () => {
  const first = await openJig();
  first.ask("uno");
  first.ask("dos");
  await wait(20 * 60_000);
  const second = await openJig();
  await wait(4_000);
  expect(second.log()).toEqual([["uno", "queued"], ["dos", "queued"]]);
  // Lleva 20 minutos en cola, pero recién abriste Jig: no es para avisar que está trabado.
  expect(second.errors).toEqual([]);
  herdrSays("idle", 2);
  await wait(5_000);
  expect(sent).toEqual(["[pedido de Atlas] (carpeta de Atlas: /p/Atlas) uno"]);
});

it.each([true, false])("uno que estaba en curso no se entrega de nuevo: queda «falló» (config tarde: %s)", async (isLate) => {
  herdrSays("idle", 1);
  const first = await openJig(isLate);
  first.ask("uno");
  first.ask("dos");
  await wait(3_500);
  expect(first.log()).toEqual([["uno", "working"], ["dos", "queued"]]);
  herdrSays("working", 2);
  const second = await openJig(isLate);
  await wait(60_000);
  expect(second.log()).toEqual([["uno", "failed"], ["dos", "queued"]]);
  expect(second.errors).toEqual(["Se cortó el seguimiento de 1 pedido"]);
  expect(sent).toHaveLength(1);
  const third = await openJig(isLate); // el aviso no se repite
  expect(third.log()).toEqual([["dos", "queued"]]);
  expect(third.errors).toEqual([]);
});

it("uno de hace más de un día no se entrega", async () => {
  (await openJig()).ask("viejo");
  vi.setSystemTime(Date.now() + 25 * HOUR_MS);
  herdrSays("idle", 2);
  const { log, errors } = await openJig();
  await wait(10_000);
  expect(log()).toEqual([["viejo", "failed"]]);
  expect(errors).toEqual(["No entregué 1 pedido de hace más de un día"]);
  expect(sent).toEqual([]);
});

it("lo que no se entiende se descarta, sin impedir que Jig abra ni perder el resto", async () => {
  const good = { to: "Bot", from: "Atlas", body: "sano", isReply: false, queuedAt: Date.now(), isDelivered: false };
  for (const [text, expected] of [
    ["{roto", []],
    ['{"queue":1}', []],
    // Un nombre que ya existe en todo objeto rompería la cola, y Jig fallaría en cada apertura.
    [JSON.stringify([{ ...good, to: "constructor" }]).replace("}]", '},{"to":"__proto__","from":"a","body":"b","isReply":false,"queuedAt":1,"isDelivered":false}]'), []],
    [JSON.stringify([null, 3, { ...good, body: 7 }, { ...good, queuedAt: null }, good]), [["sano", "queued"]]],
  ] as const) {
    closeJig();
    disk.set(KEY, text);
    expect((await openJig()).log()).toEqual(expected);
  }
});

it("uno guardado para un proyecto que ya no está se descarta con aviso", async () => {
  const gone = { to: "Quitado", from: "Atlas", body: "x", isReply: false, queuedAt: Date.now(), isDelivered: false };
  disk.set(KEY, JSON.stringify([gone]));
  const { log, errors } = await openJig();
  expect(log()).toEqual([["x", "failed"]]);
  expect(errors).toEqual(["No pude entregarle 1 pedido(s) a Quitado"]);
  expect(JSON.parse(disk.get(KEY) ?? "")).toEqual([]);
});

it("si el disco se llena después de guardarlo en cola, al reabrir no se hace dos veces", async () => {
  const first = await openJig();
  first.ask("uno");
  await wait(1_000);
  expect(JSON.parse(disk.get(KEY) ?? "")).toHaveLength(1);
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  herdrSays("idle", 2);
  await wait(5_000);
  expect(sent).toHaveLength(1);
  await openJig();
  await wait(10_000);
  expect(sent).toHaveLength(1);
});

it("si el disco está lleno, el pedido se entrega igual", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => undefined,
  });
  herdrSays("idle", 1);
  (await openJig()).ask("uno");
  // El destino recién se abre: su estado llega en la próxima consulta.
  await wait(4_000);
  expect(sent).toHaveLength(1);
});
