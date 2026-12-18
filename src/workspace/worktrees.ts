import { errorText, gitWorktreeAdd, gitWorktreeRemove, saveConfig, type Project } from "../api";
import { applyConfig } from "../boot";
import { useGit } from "../gitStore";
import { useJig } from "../store";
import { toast } from "../ui/toast";

export const isJigWorktree = (project: Project) => project.path.includes("/.jig-worktrees/");

/**
 * Otro Claude en paralelo: worktree nuevo en una rama nueva, agregado como un
 * proyecto más (mismo grupo y color). Hereda todo: terminal, Cambios, checkpoints.
 */
export async function createWorktreeAgent(base: Project, branch: string): Promise<void> {
  const s = useJig.getState();
  const config = s.config;
  // El repo que contiene la carpeta del proyecto (no uno anidado adentro).
  const repo = useGit
    .getState()
    .byProject[base.name]?.repos?.find((r) => base.path === r.root || base.path.startsWith(`${r.root}/`));
  if (!config || !repo) {
    toast.error("Este proyecto no tiene un repo git");
    return;
  }
  const progress = toast.progress(`Creando el worktree ${branch}…`);
  try {
    const root = await gitWorktreeAdd(repo.root, branch);
    // Proyecto que es subcarpeta del repo (billing en monorepo): la misma subcarpeta en el worktree.
    const path = root + base.path.slice(repo.root.length);
    const name = `${base.name} · ${branch}`;
    const project: Project = { name, path, group: base.group, color: base.color, command: base.command };
    const saved = await saveConfig({ ...config, projects: [...config.projects, project] });
    applyConfig(saved);
    useJig.getState().activate(name);
    progress.ok(`Agente en ${branch}`, path);
  } catch (e) {
    progress.error("No pude crear el worktree", errorText(e));
  }
}

/** Quita el worktree (si no tiene cambios sin commitear) y el proyecto de la lista. */
export async function removeWorktreeAgent(project: Project): Promise<void> {
  const config = useJig.getState().config;
  if (!config || !isJigWorktree(project)) return;
  try {
    await gitWorktreeRemove(project.path);
    const saved = await saveConfig({ ...config, projects: config.projects.filter((p) => p.name !== project.name) });
    applyConfig(saved);
    toast.ok("Worktree quitado", "La rama sigue existiendo en el repo.");
  } catch (e) {
    toast.error("No pude quitar el worktree", errorText(e));
  }
}
