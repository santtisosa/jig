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
        // Un fallo pasajero (index.lock mientras Claude commitea) no borra lo último que se supo:
        // sin `repos`, la fila pierde rama y PR, y no se vigila el CI después de un push.
        set((s) => ({
          byProject: { ...s.byProject, [key]: { repos: s.byProject[key]?.repos ?? null, error: errorText(e) } },
        })),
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

/** Volver a la ventana varias veces seguidas no lanza un `git status` cada vez. */
const FOCUS_REFRESH_GAP_MS = 5_000;

/**
 * Red de seguridad del watcher (FSEvents puede perder avisos): se vuelve a preguntar el
 * estado de git del proyecto que estás mirando, al volver a la ventana y al cambiar de
 * proyecto. Solo el activo: con muchos proyectos, uno por cada uno en cada foco era caro.
 */
export function reconcileActiveGit(active: () => Project | undefined, onSwitch: (listener: () => void) => () => void): () => void {
  let last = Date.now();
  const refreshActive = () => {
    const project = active();
    if (project) useGit.getState().refresh(project);
  };
  const onFocus = () => {
    if (Date.now() - last < FOCUS_REFRESH_GAP_MS) return;
    last = Date.now();
    refreshActive();
  };
  window.addEventListener("focus", onFocus);
  const stopSwitch = onSwitch(refreshActive);
  return () => {
    window.removeEventListener("focus", onFocus);
    stopSwitch();
  };
}
