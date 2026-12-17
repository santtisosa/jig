import { create } from "zustand";

import { errorText, gitStatus, type Project, type RepoChanges } from "./api";
import { touches } from "./store";

export interface ProjectGit {
  repos: RepoChanges[] | null;
  error: string | null;
}

interface GitState {
  byProject: Record<string, ProjectGit>;
  refresh: (project: Project) => void;
  refreshTouched: (projects: readonly Project[], paths: readonly string[]) => void;
}

/** Una consulta en vuelo por proyecto; si llega otro pedido, se repite una vez al terminar. */
const inFlight = new Map<string, Promise<void>>();
/** El pedido pendiente guarda el Project más nuevo (la carpeta pudo cambiar en Ajustes). */
const pending = new Map<string, Project>();

export const useGit = create<GitState>()((set, get) => ({
  byProject: {},

  refresh: (project) => {
    const key = project.name;
    if (inFlight.has(key)) {
      pending.set(key, project);
      return;
    }
    const run = gitStatus(project.path)
      .then((repos) => set((s) => ({ byProject: { ...s.byProject, [key]: { repos, error: null } } })))
      .catch((e: unknown) =>
        set((s) => ({ byProject: { ...s.byProject, [key]: { repos: null, error: errorText(e) } } })),
      )
      .finally(() => {
        inFlight.delete(key);
        const next = pending.get(key);
        pending.delete(key);
        if (next) get().refresh(next);
      });
    inFlight.set(key, run);
  },

  refreshTouched: (projects, paths) => {
    for (const project of projects) {
      const repoRoots = get().byProject[project.name]?.repos?.map((r) => r.root) ?? [];
      // El repo puede estar por encima de la carpeta del proyecto (proyecto dentro de un monorepo).
      if (touches(paths, project.path) || repoRoots.some((root) => touches(paths, root))) {
        get().refresh(project);
      }
    }
  },
}));

/** Volver a la ventana varias veces seguidas no lanza un `git status` por proyecto cada vez. */
const FOCUS_REFRESH_GAP_MS = 5_000;

/**
 * Red de seguridad del watcher: al volver a Jig se vuelve a preguntar el estado de git de
 * todos los proyectos. FSEvents puede perder avisos (suspensión, discos externos) y hay
 * cambios que no pasan por ningún archivo vigilado.
 */
export function refreshGitOnFocus(projects: () => readonly Project[]): () => void {
  let last = Date.now();
  const onFocus = () => {
    if (Date.now() - last < FOCUS_REFRESH_GAP_MS) return;
    last = Date.now();
    for (const project of projects()) useGit.getState().refresh(project);
  };
  window.addEventListener("focus", onFocus);
  return () => window.removeEventListener("focus", onFocus);
}
