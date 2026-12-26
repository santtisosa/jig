import { beforeEach, expect, it, vi } from "vitest";

const sent = vi.hoisted((): string[] => []);
const isAgentReady = vi.hoisted(() => vi.fn());
const codexLoggedIn = vi.hoisted(() => vi.fn());
vi.mock("../terminal/registry", () => ({
  isAgentReady,
  submitToAgent: vi.fn((_path: string, text: string) => sent.push(text) > 0),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), codexLoggedIn }));

const project = { name: "Atlas", path: "/p/atlas", agent: "codex" };

/** Jig recién abierto: todavía no se sabe si Codex tiene la sesión iniciada. */
async function openJig() {
  vi.resetModules();
  const { reportInput } = await import("../agent");
  const { toast } = await import("../ui/toast");
  const error = vi.spyOn(toast, "error").mockImplementation(() => 0 as never);
  const { sendPrompt } = await import("./askClaude");
  return { error, reportInput, send: () => sendPrompt(project, "hola") };
}

beforeEach(() => {
  sent.length = 0;
  isAgentReady.mockReset().mockResolvedValue(true);
  codexLoggedIn.mockReset().mockResolvedValue(true);
});

it("sin sesión iniciada en Codex no manda nada; si no la necesitás, no vuelve a preguntar", async () => {
  const { error, send } = await openJig();
  codexLoggedIn.mockResolvedValue(false);
  expect(await send()).toBe(false);
  expect([sent, error.mock.calls[0][0]]).toEqual([[], "No pude confirmar la sesión de Codex"]);
  error.mock.calls[0][2]?.[0].run();
  expect(await send()).toBe(true);
  expect([sent, codexLoggedIn.mock.calls.length]).toEqual([["hola"], 1]);
});

it("si Codex sale mientras se fija la sesión, no escribe en el shell", async () => {
  const { send } = await openJig();
  codexLoggedIn.mockImplementation(async () => {
    isAgentReady.mockResolvedValue(false);
    return true;
  });
  expect(await send()).toBe(false);
  expect(sent).toEqual([]);
});

it("si empezás a escribir mientras confirma que está listo, no lo mezcla", async () => {
  const { send, reportInput } = await openJig();
  isAgentReady.mockImplementation(async () => {
    reportInput("Atlas", "lo mío");
    return true;
  });
  expect(await send()).toBe(false);
  expect(sent).toEqual([]);
});
