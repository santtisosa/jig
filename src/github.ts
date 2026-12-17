import { create } from "zustand";

import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

import { errorText, githubPr, githubSummary, type ContributionDay, type GithubSummary, type PullRequest } from "./api";

/** El resumen cambia poco: se pide cada 10 minutos como mucho. */
const SUMMARY_TTL_MS = 10 * 60_000;
/** El PR (checks, review) cambia seguido: cada 90 s para el proyecto que mirás. */
export const PR_TTL_MS = 90_000;
/** Con checks corriendo el resultado está por llegar: se mira más seguido. */
export const PR_PENDING_TTL_MS = 30_000;
const PR_TTL_SLACK_MS = 10_000;

export type GithubError = "gh-missing" | "gh-no-auth" | string;

export interface PrEntry {
  pr: PullRequest | null;
  /** Último pedido (no respuesta): evita consultas duplicadas. */
  at: number;
  branch: string;
  /** El último pedido falló: `pr` es lo que se sabía a las `okAt`, no el estado de ahora. */
  error?: string | null;
  /** Última respuesta buena de `gh`. */
  okAt?: number;
}

interface GithubState {
  summary: GithubSummary | null;
  error: GithubError | null;
  isLoading: boolean;
  loadedAt: number;
  prs: Record<string, PrEntry>;
  loadSummary: (force?: boolean) => void;
  /** `branch`: si cambió desde el último pedido, se descarta el PR viejo y se pide ya. */
  /** `siblings`: otras pestañas con el mismo repo y rama; reciben la misma respuesta. */
  /** `ttlMs`: cada cuánto vale la pena volver a preguntar (más corto con checks corriendo). */
  loadPr: (key: string, path: string, branch: string, siblings?: readonly string[], ttlMs?: number) => void;
}

/** Lunes de esta semana en tu zona horaria, `YYYY-MM-DD`. */
export function weekStart(today = new Date()): string {
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

/** Solo la respuesta del último pedido por proyecto vale (un checkout cambia la rama). */
const prRequestSeq = new Map<string, number>();

export const useGithub = create<GithubState>()((set, get) => ({
  summary: null,
  error: null,
  isLoading: false,
  loadedAt: 0,
  prs: {},

  loadSummary: (force = false) => {
    const { isLoading, loadedAt } = get();
    if (isLoading || (!force && Date.now() - loadedAt < SUMMARY_TTL_MS)) return;
    set({ isLoading: true });
    githubSummary(weekStart())
      .then((summary) => set({ summary, error: null, loadedAt: Date.now() }))
      .catch((e: unknown) => set({ error: errorText(e), loadedAt: Date.now() }))
      .finally(() => set({ isLoading: false }));
  },

  loadPr: (key, path, branch, siblings = [], ttlMs = PR_TTL_MS) => {
    const cached = get().prs[key];
    const force = cached?.branch !== branch;
    // Margen: `at` se marca al responder, y el intervalo caería justo antes.
    if (!force && cached && Date.now() - cached.at < ttlMs - PR_TTL_SLACK_MS) {
      // La pestaña que mirás se refresca sola y siempre está al día: las hermanas igual
      // tienen que recibir lo que ya se sabe.
      if (siblings.length > 0) set((s) => ({ prs: withSiblings(s.prs, cached, siblings) }));
      return;
    }
    const seq = (prRequestSeq.get(key) ?? 0) + 1;
    prRequestSeq.set(key, seq);
    // Forzado (cambio de rama): el PR viejo se borra ya, no queda mostrando otro.
    // Normal: se marca antes de pedir para que dos montajes no dupliquen la consulta.
    const pending: PrEntry = force ? { pr: null, at: Date.now(), branch } : { ...cached, pr: cached?.pr ?? null, at: Date.now(), branch };
    set((s) => ({ prs: { ...s.prs, [key]: pending } }));
    const keys = [key, ...siblings];
    githubPr(path)
      .then((pr) => {
        if (prRequestSeq.get(key) !== seq) return;
        const now = Date.now();
        set((s) => ({ prs: withSiblings(s.prs, { pr, at: now, branch, error: null, okAt: now }, keys) }));
      })
      .catch((e: unknown) => {
        console.warn("[github] PR", errorText(e));
        if (prRequestSeq.get(key) !== seq) return;
        // El PR viejo queda a la vista, pero marcado: no es el estado de ahora.
        set((s) => ({ prs: withSiblings(s.prs, { ...pending, error: errorText(e) }, keys) }));
      });
  },
}));

/** `prs` con la misma entrada copiada a cada pestaña de `keys` (inmutable). */
export function withSiblings<T>(prs: Record<string, T>, entry: T, keys: readonly string[]): Record<string, T> {
  return { ...prs, ...Object.fromEntries(keys.map((k) => [k, entry])) };
}

export interface WeekStats {
  contributions: number;
  activeDays: number;
}

/** Días de esta semana (desde el lunes) en el calendario. */
export function thisWeek(weeks: ContributionDay[][], start = weekStart()): WeekStats {
  const days = weeks.flat().filter((d) => d.date >= start);
  return { contributions: days.reduce((n, d) => n + d.count, 0), activeDays: days.filter((d) => d.count > 0).length };
}

/** Racha actual: días seguidos con contribuciones, sin cortar si hoy todavía no hay. */
export function currentStreak(weeks: ContributionDay[][]): number {
  const days = weeks.flat();
  let i = days.length - 1;
  if (days[i]?.count === 0) i -= 1;
  let streak = 0;
  for (; i >= 0 && days[i].count > 0; i -= 1) streak += 1;
  return streak;
}

/** Cada cuánto se revisan los PRs de todos los proyectos (no solo el que mirás). */
const WATCH_EVERY_MS = 5 * 60_000;

type Repo = { root: string; branch: { head: string | null } };

/** Qué avisar cuando cambia el estado de un PR (null = nada). */
export function prTransition(before: PullRequest | null | undefined, after: PullRequest | null): string | null {
  if (!before || !after || before.number !== after.number) return null;
  if (before.checks !== "failing" && after.checks === "failing") return `#${after.number}: falló el CI`;
  if (before.checks !== "passing" && after.checks === "passing") return `#${after.number}: CI en verde`;
  if (before.review !== "APPROVED" && after.review === "APPROVED") return `#${after.number}: aprobado`;
  if (before.review !== "CHANGES_REQUESTED" && after.review === "CHANGES_REQUESTED") return `#${after.number}: piden cambios`;
  if (before.state === "OPEN" && after.state === "MERGED") return `#${after.number}: mergeado`;
  return null;
}

/** Notificación del sistema si ya hay permiso (no lo pide: eso lo hace agent.ts al primer aviso). */
export async function notify(title: string, body: string): Promise<void> {
  try {
    if (await isPermissionGranted()) sendNotification({ title, body });
  } catch (e) {
    console.warn("[notificación]", e);
  }
}

/** Una consulta por repo+rama: la primera pestaña pregunta, el resto (`siblings`) recibe. */
export function prGroups(
  projects: Array<{ name: string; repos: Repo[] | undefined }>,
): Array<{ name: string; path: string; branch: string; siblings: string[] }> {
  const groups = new Map<string, { name: string; path: string; branch: string; siblings: string[] }>();
  for (const { name, repos } of projects) {
    const repo = repos?.length === 1 ? repos[0] : null;
    const branch = repo?.branch.head;
    if (!repo || !branch) continue;
    const id = `${repo.root}@${branch}`;
    const group = groups.get(id);
    groups.set(id, group ? { ...group, siblings: [...group.siblings, name] } : { name, path: repo.root, branch, siblings: [] });
  }
  return [...groups.values()];
}

/**
 * Vigía: refresca el PR de la rama de cada proyecto cada 5 min y avisa (macOS)
 * cuando el CI falla o pasa, lo aprueban o lo mergean. Devuelve cómo apagarlo.
 */
export function startPrWatcher(projects: () => Array<{ name: string; repos: Repo[] | undefined }>): () => void {
  const tick = () => {
    // Las pestañas que comparten repo y rama (monorepo) se consultan una sola vez, y la
    // respuesta va a todas: antes solo la primera se enteraba (las otras seguían "abierto"
    // después del merge).
    for (const { name, path, branch, siblings } of prGroups(projects())) {
      useGithub.getState().loadPr(name, path, branch, siblings);
    }
  };
  // El mismo cambio de un PR llega por cada pestaña que lo muestra: se avisa una vez.
  const notified = new Set<string>();
  const unsubscribe = useGithub.subscribe((state, prev) => {
    for (const [key, entry] of Object.entries(state.prs)) {
      const message = prTransition(prev.prs[key]?.pr, entry.pr);
      const id = `${entry.pr?.url}:${message}`;
      if (!message || notified.has(id)) continue;
      notified.add(id);
      void notify(key, message);
    }
  });
  const first = setTimeout(tick, 15_000);
  const timer = setInterval(tick, WATCH_EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    unsubscribe();
  };
}
