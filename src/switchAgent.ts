import { hasDraft, isAsking, reportInput } from "./agent";
import { AGENT_NAME, agentOf, startupOf, type AgentKind } from "./agentKind";
import {
  agentConversation,
  agentConversationExists,
  codexInstalled,
  codexLoggedIn,
  errorText,
  type Config,
  type Project,
  type RepoChanges,
} from "./api";
import { changeConfig } from "./configWrites";
import { useGit } from "./gitStore";
import { herdrReading } from "./herdrStatus";
import { guardRestart } from "./lib/guardRestart";
import { useJig } from "./store";
import { terminalKey } from "./terminal/keys";
import { isAgentReady, pasteToAgent } from "./terminal/registry";
import { MAIN_PANE } from "./terminal/splitLayout";
import { toast } from "./ui/toast";

export const CODEX_INSTALL_HINT = "Instalalo con `brew install --cask codex` y volvé a probar.";

const MOVED = "El proyecto se renombró, se movió o se quitó mientras cambiaba.";

const MAX_FILES = 12;
const POLL_MS = 500;
/** Codex figura libre un instante antes de abrir un diálogo (confianza, actualización): se espera que siga así. */
const STABLE_MS = 4_000;
const GIVE_UP_MS = 45_000;

/** Proyectos a medio cambiar: un segundo clic no arranca otro cambio. */
const switching = new Set<string>();

const projectNamed = (name: string): Project | undefined =>
  useJig.getState().config?.projects.find((p) => p.name === name);

/** En qué estabas, para el agente que entra. `null` si no hay nada para contar. */
export function summaryOf(
  from: AgentKind,
  repos: readonly Pick<RepoChanges, "root" | "branch" | "files">[],
  lastPrompt: string | null,
): string | null {
  // Con varios repos en la carpeta, cada dato dice de cuál es.
  const label = (root: string, separator: string) =>
    repos.length > 1 ? root.slice(root.lastIndexOf("/") + 1) + separator : "";
  const files = repos.flatMap((r) => r.files.map((f) => label(r.root, "/") + f.rel));
  if (files.length === 0 && !lastPrompt) return null;
  const branches = repos.flatMap(({ root, branch }) => (branch.head ? label(root, ": ") + branch.head : []));
  const rest = files.length - MAX_FILES;
  const listed = files.slice(0, MAX_FILES).join(", ") + (rest > 0 ? ` y ${rest} más` : "");
  return [
    `Venía trabajando en esto con ${AGENT_NAME[from]}:`,
    ...(branches.length > 0 ? [`- Rama: ${branches.join(", ")}`] : []),
    ...(files.length > 0 ? [`- Archivos con cambios sin commitear: ${listed}`] : []),
    ...(lastPrompt ? [`- Mi último pedido: ${lastPrompt}`] : []),
    "",
  ].join("\n");
}

/**
 * Deja `text` en el input del agente que entró, sin enviarlo. Espera a que herdr lo vea libre: con
 * un diálogo abierto, las teclas lo contestarían. Si no se puede saber, ofrece escribirlo con un botón.
 */
function handOff({ name, path }: Project, to: AgentKind, text: string): void {
  /** Cambia con cada relanzamiento: el del agente solo y el del proyecto entero. */
  const launchOf = () => {
    const { mainRestarts, restarts } = useJig.getState();
    return `${mainRestarts[name] ?? 0}:${restarts[name] ?? 0}`;
  };
  const launch = launchOf();
  const startedAt = Date.now();
  let freeSince: number | null = null;
  /** ¿Sigue la misma terminal que abrió el cambio? Si la relanzaste, la moviste o volviste a cambiar, ya no va. */
  const isCurrent = () => {
    const project = projectNamed(name);
    return project?.path === path && agentOf(project) === to && launchOf() === launch;
  };
  const write = async (): Promise<boolean> => {
    // Primero la espera: mientras contesta pudiste empezar a escribir.
    if (!(await isAgentReady(path)) || !isCurrent()) return false;
    if (hasDraft(name) || isAsking(name) || !pasteToAgent(path, text)) return false;
    // Cuenta como un mensaje tuyo a medio escribir: un pedido en cola no se le pega encima.
    reportInput(name, `\x1b[200~${text}`);
    return true;
  };
  const offer = () =>
    toast.error(`No le dejé el resumen a ${AGENT_NAME[to]}`, "No pude ver si estaba libre. Si ya podés escribirle, probá de nuevo.", [
      {
        label: "Escribir el resumen",
        run: () => {
          if (!isCurrent()) return;
          void write().then((isWritten) => {
            if (!isWritten) toast.error(`${AGENT_NAME[to]} no está libre`, "Tiene una pregunta abierta o un mensaje a medio escribir.");
          });
        },
      },
    ]);
  const poll = async () => {
    if (!isCurrent()) return;
    const seen = herdrReading(path);
    const isFree = seen?.agent === to && (seen.status === "idle" || seen.status === "done");
    freeSince = isFree ? (freeSince ?? Date.now()) : null;
    if (freeSince !== null && Date.now() - freeSince >= STABLE_MS) {
      // Sin cuenta, la pantalla de login de Codex también figura libre.
      const isReady = to === "claude" || (await codexLoggedIn().catch(() => false));
      if (isReady && (await write())) return;
      freeSince = null;
    }
    if (Date.now() - startedAt > GIVE_UP_MS) return offer();
    setTimeout(() => void poll(), POLL_MS);
  };
  void poll();
}

/** La conversación guardada de `to`, si todavía existe. */
async function savedConversation(path: string, to: AgentKind): Promise<string | undefined> {
  const id = useJig.getState().conversations[path]?.[to];
  if (!id || (await agentConversationExists(path, id, to === "codex"))) return id;
  toast.error(`La conversación de ${AGENT_NAME[to]} ya no existe`, "Abro la última de esta carpeta o, si no hay, una nueva.");
  return undefined;
}

async function run(name: string, to: AgentKind): Promise<void> {
  const before = projectNamed(name);
  if (!before || agentOf(before) === to || switching.has(name)) return;
  const from = agentOf(before);
  switching.add(name);
  try {
    if (to === "codex" && !(await codexInstalled())) throw new Error(`No encontré Codex. ${CODEX_INSTALL_HINT}`);
    const { useHerdr } = useJig.getState().prefs;
    const left = await agentConversation(before.path, terminalKey(before.path, MAIN_PANE), from === "codex", useHerdr);
    const conversation = await savedConversation(before.path, to);
    const agent = to === "codex" ? "codex" : undefined;
    // Mientras tanto pudo cambiar en Ajustes: las conversaciones son de la carpeta de antes.
    const thisOne = (config: Config): Project => {
      const project = config.projects.find((p) => p.name === name && p.path === before.path);
      if (!project) throw new Error(MOVED);
      return project;
    };
    const change = (config: Config): Config => {
      const project = thisOne(config);
      return { ...config, projects: config.projects.map((p) => (p === project ? { ...p, agent } : p)) };
    };
    await changeConfig(change, (saved) => {
      const project = thisOne(saved);
      if (left) useJig.getState().setConversation(project.path, from, left.id);
      // Antes que la config: el comando elegido gana, y la terminal se relanza una sola vez.
      useJig.getState().setSessionStartup(name, startupOf(project, conversation));
    });
    const repos = useGit.getState().byProject[name]?.repos ?? [];
    const summary = summaryOf(from, repos, left?.last_prompt ?? null);
    if (summary) handOff(before, to, summary);
  } catch (e) {
    toast.error(`No pude cambiar a ${AGENT_NAME[to]}`, errorText(e));
  } finally {
    switching.delete(name);
  }
}

/** Cierra el agente de la terminal principal y abre el otro en su propia conversación. */
export function switchAgent(name: string, to: AgentKind): void {
  if (agentOf(projectNamed(name)) === to) return;
  guardRestart(name, () => void run(name, to));
}
