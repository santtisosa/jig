import { hasDraft, isAsking, reportInput } from "./agent";
import { AGENT_NAME, agentOf, startupOf, type AgentKind } from "./agentKind";
import {
  agentConversation,
  agentConversationExists,
  codexInstalled,
  codexLoggedIn,
  errorText,
  saveConfig,
  type Project,
  type RepoChanges,
} from "./api";
import { applyConfig } from "./boot";
import { useGit } from "./gitStore";
import { herdrReading } from "./herdrStatus";
import { guardRestart } from "./lib/guardRestart";
import { useJig } from "./store";
import { terminalKey } from "./terminal/keys";
import { isAgentReady, pasteToAgent } from "./terminal/registry";
import { MAIN_PANE } from "./terminal/splitLayout";
import { toast } from "./ui/toast";

export const CODEX_INSTALL_HINT = "Instalalo con `brew install --cask codex` y volvé a probar.";

const MOVED = "El proyecto se renombró o se quitó mientras cambiaba.";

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
function handOff(name: string, to: AgentKind, text: string): void {
  /** Cambia con cada relanzamiento: el del agente solo y el del proyecto entero. */
  const launchOf = () => {
    const { mainRestarts, restarts } = useJig.getState();
    return `${mainRestarts[name] ?? 0}:${restarts[name] ?? 0}`;
  };
  const launch = launchOf();
  const startedAt = Date.now();
  let freeSince: number | null = null;
  const write = async (path: string): Promise<boolean> => {
    if (hasDraft(name) || isAsking(name) || !(await isAgentReady(path)) || !pasteToAgent(path, text)) return false;
    // Cuenta como un mensaje tuyo a medio escribir: un pedido en cola no se le pega encima.
    reportInput(name, `\x1b[200~${text}`);
    return true;
  };
  /** La misma terminal que abrió el cambio; si la relanzaste o volviste a cambiar, ya no va. */
  const target = () => {
    const project = projectNamed(name);
    return project && agentOf(project) === to && launchOf() === launch ? project : null;
  };
  const offer = () =>
    toast.error(`No le dejé el resumen a ${AGENT_NAME[to]}`, "No pude ver si estaba libre. Si ya podés escribirle, probá de nuevo.", [
      {
        label: "Escribir el resumen",
        run: () => {
          const project = target();
          if (!project) return;
          void write(project.path).then((isWritten) => {
            if (!isWritten) toast.error(`${AGENT_NAME[to]} no está libre`, "Tiene una pregunta abierta o un mensaje a medio escribir.");
          });
        },
      },
    ]);
  const poll = async () => {
    const project = target();
    if (!project) return;
    const seen = herdrReading(project.path);
    const isFree = seen?.agent === to && (seen.status === "idle" || seen.status === "done");
    freeSince = isFree ? (freeSince ?? Date.now()) : null;
    if (freeSince !== null && Date.now() - freeSince >= STABLE_MS) {
      // Sin cuenta, la pantalla de login de Codex también figura libre.
      const isReady = to === "claude" || (await codexLoggedIn().catch(() => false));
      // Mientras contestaba pudiste relanzar o cambiar de nuevo.
      if (isReady && target() && (await write(project.path))) return;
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
    // Se lee de nuevo: mientras tanto pudo cambiar en Ajustes.
    const { config } = useJig.getState();
    if (!config?.projects.some((p) => p.name === name)) throw new Error(MOVED);
    const agent = to === "codex" ? "codex" : undefined;
    const saved = await saveConfig({ ...config, projects: config.projects.map((p) => (p.name === name ? { ...p, agent } : p)) });
    const project = saved.projects.find((p) => p.name === name);
    if (!project) throw new Error(MOVED);
    const repos = useGit.getState().byProject[name]?.repos ?? [];
    if (left) useJig.getState().setConversation(project.path, from, left.id);
    // Antes que la config: el comando elegido gana, y la terminal se relanza una sola vez.
    useJig.getState().setSessionStartup(name, startupOf(project, conversation));
    applyConfig(saved);
    const summary = summaryOf(from, repos, left?.last_prompt ?? null);
    if (summary) handOff(name, to, summary);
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
