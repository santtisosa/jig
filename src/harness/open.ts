import { errorText, saveConfig, type HarnessRun, type Project } from "../api";
import { applyConfig } from "../boot";
import { useJig } from "../store";
import { toast } from "../ui/toast";

/**
 * Abre la tarea como un proyecto más de Jig, en su worktree: Cambios, diff,
 * commit y push ya están ahí, y la terminal retoma la conversación del agente.
 */
export async function openRunInJig(run: HarnessRun): Promise<void> {
  const s = useJig.getState();
  const config = s.config;
  if (!config) return;
  // Solo leer: no hay worktree; se va al proyecto original.
  if (!run.worktree) {
    s.activate(run.project_name);
    return;
  }
  const existing = config.projects.find((p) => p.path === run.cwd);
  if (existing) {
    s.activate(existing.name);
    return;
  }
  const base = config.projects.find((p) => p.name === run.project_name);
  const name = `${run.project_name} · ${run.title}`.slice(0, 60);
  const project: Project = {
    name: config.projects.some((p) => p.name === name) ? `${name} (${run.id})` : name,
    path: run.cwd,
    group: base?.group,
    color: base?.color,
    // Shell, no otro claude: "Seguir" en el tablero ya usa esta sesión. Para
    // retomarla a mano: claude --resume <id> (está en el detalle de la tarea).
    command: "$SHELL",
  };
  try {
    const saved = await saveConfig({ ...config, projects: [...config.projects, project] });
    applyConfig(saved);
    useJig.getState().activate(project.name);
    toast.ok("Tarea abierta como proyecto", "Revisá los cambios a la derecha. Para hablar con el agente, usá Seguir en el tablero.");
  } catch (e) {
    toast.error("No pude abrirla", errorText(e));
  }
}
