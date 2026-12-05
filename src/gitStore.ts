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
const pending = new Set<string>();

export const useGit = create<GitState>()((set, get) => ({
  byProject: {},

  refresh: (project) => {
    const key = project.name;
    if (inFlight.has(key)) {
      pending.add(key);
      return;
    }
    const run = gitStatus(project.path)
      .then((repos) => set((s) => ({ byProject: { ...s.byProject, [key]: { repos, error: null } } })))
      .catch((e: unknown) =>
        set((s) => ({ byProject: { ...s.byProject, [key]: { repos: null, error: errorText(e) } } })),
      )
      .finally(() => {
        inFlight.delete(key);
        if (pending.delete(key)) get().refresh(project);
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
