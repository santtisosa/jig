import { create } from "zustand";

import { errorText, gitFollowed, gitStatus, type Followed, type Project, type RepoChanges } from "./api";
import { touches } from "./store";

export interface ProjectGit {
  repos: RepoChanges[] | null;
  error: string | null;
  /** Repos de afuera donde edita Claude. Aparte de `repos`: rama, PR y checkpoints son del proyecto. */
  followed?: Followed | null;
  followedError?: string | null;
}

/** Todos los repos con trabajo del proyecto: los suyos y donde edita Claude. Para contar y revisar. */
export function workRepos(git: ProjectGit | undefined): RepoChanges[] {
  return [...(git?.repos ?? []), ...(git?.followed?.repos ?? [])];
}

interface GitState {
  byProject: Record<string, ProjectGit>;
  refresh: (project: Project) => void;
  refreshTouched: (projects: readonly Project[], paths: readonly string[]) => void;
}

/** Una consulta en vuelo por proyecto; si llega otro pedido, se repite una vez al terminar. */
function oneAtATime(load: (project: Project) => Promise<void>) {
  const inFlight = new Set<string>();
  /** El pedido pendiente guarda el Project más nuevo (la carpeta pudo cambiar en Ajustes). */
  const pending = new Map<string, Project>();
  const ask = (project: Project): void => {
    const key = project.name;
    if (inFlight.has(key)) {
      pending.set(key, project);
      return;
    }
    inFlight.add(key);
    void load(project).finally(() => {
      inFlight.delete(key);
      const next = pending.get(key);
      pending.delete(key);
      if (next) ask(next);
    });
  };
  return { ask, isBusy: (project: Project) => inFlight.has(project.name) };
}

const EMPTY: ProjectGit = { repos: null, error: null };

function patch(name: string, next: Partial<ProjectGit>): void {
  useGit.setState((s) => ({ byProject: { ...s.byProject, [name]: { ...EMPTY, ...s.byProject[name], ...next } } }));
}

/** Última consulta de repos seguidos por proyecto: una vieja que llega tarde no pisa a la nueva. */
const followedSeq = new Map<string, number>();

/** `seen`: huella de lo último que se mostró, para preguntar "¿hay algo nuevo?" sin correr git. */
async function loadFollowed(project: Project, seen: string | null): Promise<void> {
  const seq = (followedSeq.get(project.name) ?? 0) + 1;
  followedSeq.set(project.name, seq);
  const isLatest = () => followedSeq.get(project.name) === seq;
  try {
    const followed = await gitFollowed(project.path, seen);
    if (!isLatest()) return;
    if (followed) patch(project.name, { followed, followedError: null });
    // Sin novedades también es una respuesta: el error anterior ya pasó.
    else if (useGit.getState().byProject[project.name]?.followedError) patch(project.name, { followedError: null });
  } catch (e) {
    // Lo último que se supo queda a la vista, junto con el error.
    if (isLatest()) patch(project.name, { followedError: errorText(e) });
  }
}

// Cada uno por su lado: leer una conversación larga por primera vez tarda, y no puede frenar los
// cambios del propio proyecto.
const own = oneAtATime(({ name, path }) =>
  gitStatus(path)
    .then((repos) => patch(name, { repos, error: null }))
    // Un fallo pasajero (index.lock mientras Claude commitea) no borra lo último que se supo:
    // sin `repos`, la fila pierde rama y PR, y no se vigila el CI después de un push.
    .catch((e: unknown) => patch(name, { error: errorText(e) })),
);
const outside = oneAtATime((project) => loadFollowed(project, null));

export const useGit = create<GitState>()((_set, get) => ({
  byProject: {},

  refresh: (project) => {
    own.ask(project);
    outside.ask(project);
  },

  refreshTouched: (projects, paths) => {
    for (const project of projects) {
      const repoRoots = workRepos(get().byProject[project.name]).map((r) => r.root);
      // El repo puede estar por encima de la carpeta del proyecto (proyecto dentro de un monorepo).
      if (touches(paths, project.path) || repoRoots.some((root) => touches(paths, root))) {
        get().refresh(project);
      }
    }
  },
}));

/** Un archivo que Claude edita en un repo nuevo tiene que verse en 3 s o menos. */
const FOLLOW_POLL_MS = 2_000;

/**
 * El watcher avisa de los repos que ya se siguen; de uno nuevo, no. Por eso se le pregunta a la
 * conversación del proyecto que estás mirando, y solo con la ventana a la vista.
 */
export function followActiveProject(active: () => Project | undefined): () => void {
  // De a una: si preguntara de nuevo antes de la respuesta, en un repo lento descartaría todas.
  let isAsking = false;
  const timer = setInterval(() => {
    const project = active();
    if (!project || isAsking || document.visibilityState !== "visible" || outside.isBusy(project)) return;
    isAsking = true;
    const seen = useGit.getState().byProject[project.name]?.followed?.fingerprint ?? null;
    void loadFollowed(project, seen).finally(() => (isAsking = false));
  }, FOLLOW_POLL_MS);
  return () => clearInterval(timer);
}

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
