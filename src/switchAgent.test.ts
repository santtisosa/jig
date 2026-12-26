import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pasted = vi.hoisted(() => [] as string[]);
const herdr = vi.hoisted(() => ({ now: undefined as { agent: string; status: string; seq: number } | undefined }));

vi.mock("./terminal/registry", () => ({
  isAgentReady: vi.fn(async () => true),
  pasteToAgent: vi.fn((_path: string, text: string) => pasted.push(text) > 0),
}));
vi.mock("./herdrStatus", () => ({ herdrReading: () => herdr.now }));
vi.mock("./boot", async () => {
  const { useJig } = await import("./store");
  return { applyConfig: (config: Config) => useJig.setState({ config }) };
});
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  agentConversation: vi.fn(),
  agentConversationExists: vi.fn(),
  codexInstalled: vi.fn(),
  codexLoggedIn: vi.fn(),
  saveConfig: vi.fn(),
}));

import { bindAgentPty, handleBridgeMsg, hasDraft, isHooked, reportHerdr, reportInput, resetAgent } from "./agent";
import { agentOf, mainStartup, startupOf } from "./agentKind";
import {
  agentConversation,
  agentConversationExists,
  codexInstalled,
  codexLoggedIn,
  saveConfig,
  type Config,
} from "./api";
import { useJig } from "./store";
import { summaryOf, switchAgent } from "./switchAgent";
import { isAgentReady } from "./terminal/registry";
import { toast } from "./ui/toast";

const PATH = "/p/atlas";
const project = () => useJig.getState().config?.projects[0];
const startup = () => useJig.getState().sessionStartup.Atlas;
const see = (agent: string, status: string) => void (herdr.now = { agent, status, seq: 1 });
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("con qué arranca la terminal", () => {
  it("Claude usa el comando propio del proyecto; Codex no", () => {
    expect(startupOf({ command: "claude --verbose" }, "a1")).toBe("claude --verbose --resume a1");
    expect(startupOf({ command: "" })).toBe("claude");
    expect(startupOf({ command: "claude --verbose", agent: "codex" }, "a1")).toBe("codex resume a1");
    expect(startupOf({ agent: "codex" })).toBe("codex");
  });

  it("una conversación elegida del otro agente no vale", () => {
    expect(mainStartup({}, "claude --resume a1")).toBe("claude --resume a1");
    expect(mainStartup({}, "codex resume a1")).toBe("claude");
    expect(mainStartup({ agent: "codex" }, "codex resume a1")).toBe("codex resume a1");
    expect(mainStartup({ agent: "codex" }, "claude --resume a1")).toBe("codex");
    expect(mainStartup({ command: "claude --verbose" })).toBe("claude --verbose");
  });

  it("un bot es siempre de Claude, y un agente desconocido también", () => {
    expect(agentOf({ agent: "codex", bot: true })).toBe("claude");
    expect(agentOf({ agent: "otro" })).toBe("claude");
    expect(agentOf(undefined)).toBe("claude");
  });
});

describe("resumen para el otro agente", () => {
  const repo = (root: string, head: string, paths: string[]) => ({
    root,
    branch: { head, upstream: null, ahead: 0, behind: 0 },
    files: paths.map((rel) => ({ rel, path: `${root}/${rel}` }) as never),
  });

  it("con varios repos dice de cuál es cada cosa", () => {
    const text = summaryOf("claude", [repo("/p/api", "main", ["a.go"]), repo("/p/web", "dev", ["b.ts"])], null);
    expect(text).toContain("- Rama: api: main, web: dev\n- Archivos con cambios sin commitear: api/a.go, web/b.ts\n");
  });

  it("dice rama, archivos y último pedido", () => {
    expect(summaryOf("claude", [repo(PATH, "fix/iva", ["a.ts", "b.ts"])], "arreglá el IVA")).toBe(
      "Venía trabajando en esto con Claude:\n- Rama: fix/iva\n- Archivos con cambios sin commitear: a.ts, b.ts\n- Mi último pedido: arreglá el IVA\n",
    );
  });

  it("con muchos archivos lista los primeros y cuenta el resto", () => {
    const paths = Array.from({ length: 15 }, (_, i) => `f${i}.ts`);
    expect(summaryOf("codex", [repo(PATH, "main", paths)], null)).toContain("f11.ts y 3 más\n");
  });

  it("sin cambios ni pedidos no hay nada que contar", () => {
    expect(summaryOf("claude", [repo(PATH, "main", [])], null)).toBeNull();
  });
});

describe("cambiar de agente", () => {
  const error = vi.spyOn(toast, "error").mockImplementation(() => 0 as never);
  const titles = () => error.mock.calls.map(([title]) => title);

  beforeEach(() => {
    vi.useFakeTimers();
    error.mockClear();
    pasted.length = 0;
    herdr.now = undefined;
    vi.mocked(agentConversation).mockReset().mockResolvedValue({ id: "c1", last_prompt: "arreglá el IVA" });
    vi.mocked(agentConversationExists).mockReset().mockResolvedValue(true);
    vi.mocked(codexInstalled).mockReset().mockResolvedValue(true);
    vi.mocked(codexLoggedIn).mockReset().mockResolvedValue(true);
    vi.mocked(saveConfig).mockReset().mockImplementation(async (config) => config);
    resetAgent("Atlas");
    useJig.setState({
      config: { groups: [], projects: [{ name: "Atlas", path: PATH }] },
      sessionStartup: {},
      mainRestarts: {},
      conversations: {},
    });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("abre Codex, y al volver retoma la conversación de cada uno", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    expect([project()?.agent, startup()]).toEqual(["codex", "codex"]);
    expect(agentConversation).toHaveBeenCalledWith(PATH, `${PATH}/main`, false, expect.any(Boolean));

    vi.mocked(agentConversation).mockResolvedValue({ id: "x1", last_prompt: null });
    switchAgent("Atlas", "claude");
    await wait(0);
    expect([project()?.agent, startup()]).toEqual([undefined, "claude --resume c1"]);

    switchAgent("Atlas", "codex");
    await wait(0);
    expect(startup()).toBe("codex resume x1");
  });

  it("si la conversación guardada ya no existe, avisa y abre sin ella", async () => {
    useJig.setState({ conversations: { [PATH]: { codex: "vieja" } } });
    vi.mocked(agentConversationExists).mockResolvedValue(false);
    switchAgent("Atlas", "codex");
    await wait(0);
    expect(startup()).toBe("codex");
    expect(titles()).toEqual(["La conversación de Codex ya no existe"]);
  });

  it("sin Codex instalado, o si no se pudo guardar, no toca nada", async () => {
    vi.mocked(codexInstalled).mockResolvedValueOnce(false);
    switchAgent("Atlas", "codex");
    await wait(0);
    vi.mocked(saveConfig).mockRejectedValueOnce(new Error("disco lleno"));
    switchAgent("Atlas", "codex");
    await wait(0);
    expect([project()?.agent, startup(), useJig.getState().conversations]).toEqual([undefined, undefined, {}]);
    expect(titles()).toEqual(["No pude cambiar a Codex", "No pude cambiar a Codex"]);
  });

  it("si Codex espera un permiso, pregunta antes de cerrarlo", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    reportHerdr("Atlas", "blocked");
    switchAgent("Atlas", "claude");
    await wait(0);
    expect(project()?.agent).toBe("codex");
    expect(titles()).toEqual(["Atlas está en medio de un turno"]);
    error.mock.calls[0][2]?.[0].run();
    await wait(0);
    expect(project()?.agent).toBeUndefined();
  });

  it("si el proyecto se quita a mitad del cambio, lo dice", async () => {
    vi.mocked(agentConversation).mockImplementationOnce(async () => {
      useJig.setState({ config: { groups: [], projects: [] } });
      return null;
    });
    switchAgent("Atlas", "codex");
    await wait(0);
    expect(titles()).toEqual(["No pude cambiar a Codex"]);
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it("no pega el resumen en la pantalla de login de Codex, y sí al iniciar sesión", async () => {
    vi.mocked(codexLoggedIn).mockResolvedValue(false);
    switchAgent("Atlas", "codex");
    await wait(0);
    see("codex", "idle");
    await wait(20_000);
    expect(pasted).toEqual([]);
    vi.mocked(codexLoggedIn).mockResolvedValue(true);
    await wait(6_000);
    expect(pasted).toHaveLength(1);
  });

  it("si relanzás el proyecto entero, el resumen pendiente no se escribe", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    useJig.getState().restartProject("Atlas");
    see("codex", "idle");
    await wait(60_000);
    expect([pasted, titles()]).toEqual([[], []]);
  });

  it("dos proyectos que cambian a la vez no se deshacen entre sí", async () => {
    const projects = ["Atlas", "Nimbus"].map((name) => ({ name, path: `/p/${name}` }));
    useJig.setState({ config: { groups: [], projects } });
    vi.mocked(saveConfig).mockImplementation(async (config) => {
      await new Promise((r) => setTimeout(r, 100));
      return config;
    });
    switchAgent("Atlas", "codex");
    switchAgent("Nimbus", "codex");
    await wait(500);
    expect(useJig.getState().config?.projects.map((p) => p.agent)).toEqual(["codex", "codex"]);
  });

  it("si le cambiás la carpeta a mitad del cambio, no guarda; después, no escribe el resumen", async () => {
    const move = () => useJig.setState({ config: { groups: [], projects: [{ ...project()!, path: "/p/otra" }] } });
    vi.mocked(agentConversation).mockImplementationOnce(async () => {
      move();
      return null;
    });
    switchAgent("Atlas", "codex");
    await wait(0);
    expect([titles(), vi.mocked(saveConfig).mock.calls.length]).toEqual([["No pude cambiar a Codex"], 0]);

    useJig.setState({ config: { groups: [], projects: [{ name: "Atlas", path: PATH }] } });
    switchAgent("Atlas", "codex");
    await wait(0);
    move();
    see("codex", "idle");
    await wait(60_000);
    expect(pasted).toEqual([]);
  });

  it("si empezás a escribir mientras confirma que está listo, no te lo pega encima", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    vi.mocked(isAgentReady).mockImplementation(async () => {
      reportInput("Atlas", "hola");
      return true;
    });
    see("codex", "idle");
    await wait(10_000);
    vi.mocked(isAgentReady).mockImplementation(async () => true);
    expect(pasted).toEqual([]);
  });

  it("dos clics seguidos hacen un solo cambio", async () => {
    switchAgent("Atlas", "codex");
    switchAgent("Atlas", "codex");
    await wait(0);
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  it("escribe el resumen cuando Codex sigue libre, no en el hueco antes de un diálogo", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    see("claude", "idle"); // lectura vieja: todavía es el Claude que se cierra
    await wait(5_000);
    see("codex", "idle");
    await wait(1_500);
    see("codex", "blocked"); // «Trust this folder?»
    await wait(10_000);
    expect(pasted).toEqual([]);
    see("codex", "idle");
    await wait(5_000);
    expect(pasted).toEqual([expect.stringContaining("Mi último pedido: arreglá el IVA")]);
    expect(hasDraft("Atlas")).toBe(true);
    await wait(60_000);
    expect(pasted).toHaveLength(1);
  });

  it("no lo pega sobre algo que ya estabas escribiendo, y ofrece hacerlo después", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    see("codex", "idle");
    reportInput("Atlas", "hola");
    await wait(60_000);
    expect(pasted).toEqual([]);
    expect(titles()).toEqual(["No le dejé el resumen a Codex"]);

    reportInput("Atlas", "\r");
    error.mock.calls[0][2]?.[0].run();
    await wait(0);
    expect(pasted).toHaveLength(1);
  });

  it("si volvés a cambiar antes, el resumen del cambio anterior no se escribe", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    vi.mocked(agentConversation).mockResolvedValue(null);
    switchAgent("Atlas", "claude");
    await wait(0);
    see("codex", "idle");
    await wait(60_000);
    expect([pasted, titles()]).toEqual([[], []]);
  });

  it("un aviso tardío del Claude cerrado no tapa el estado de Codex", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    bindAgentPty(7, "Atlas");
    handleBridgeMsg({ kind: "event", pty: 7, event: "stop", ts: 0, message: null });
    expect(isHooked("Atlas")).toBe(false);
  });

  it("al cambiar de cuenta de Claude no se relanza Codex, salvo que se paren todos", async () => {
    switchAgent("Atlas", "codex");
    await wait(0);
    useJig.setState({ started: ["Atlas"], mainRestarts: {} });
    useJig.getState().restartAllClaude();
    expect(useJig.getState().mainRestarts).toEqual({});
    useJig.getState().restartAllClaude("all");
    expect(useJig.getState().mainRestarts).toEqual({ Atlas: 1 });
  });
});
