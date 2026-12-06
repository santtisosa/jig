import { create } from "zustand";

import { errorText, githubPr, githubSummary, type ContributionDay, type GithubSummary, type PullRequest } from "./api";

/** El resumen cambia poco: se pide cada 10 minutos como mucho. */
const SUMMARY_TTL_MS = 10 * 60_000;
/** El PR (checks, review) cambia seguido: cada 90 s para el proyecto que mirás. */
export const PR_TTL_MS = 90_000;
const PR_TTL_SLACK_MS = 10_000;

export type GithubError = "gh-missing" | "gh-no-auth" | string;

interface GithubState {
  summary: GithubSummary | null;
  error: GithubError | null;
  isLoading: boolean;
  loadedAt: number;
  prs: Record<string, { pr: PullRequest | null; at: number; branch: string }>;
  loadSummary: (force?: boolean) => void;
  /** `branch`: si cambió desde el último pedido, se descarta el PR viejo y se pide ya. */
  loadPr: (key: string, path: string, branch: string) => void;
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

  loadPr: (key, path, branch) => {
    const cached = get().prs[key];
    const force = cached?.branch !== branch;
    // Margen: `at` se marca al responder, y el intervalo de 90 s caería justo antes.
    if (!force && cached && Date.now() - cached.at < PR_TTL_MS - PR_TTL_SLACK_MS) return;
    const seq = (prRequestSeq.get(key) ?? 0) + 1;
    prRequestSeq.set(key, seq);
    // Forzado (cambio de rama): el PR viejo se borra ya, no queda mostrando otro.
    // Normal: se marca antes de pedir para que dos montajes no dupliquen la consulta.
    set((s) => ({ prs: { ...s.prs, [key]: { pr: force ? null : (cached?.pr ?? null), at: Date.now(), branch } } }));
    githubPr(path)
      .then((pr) => {
        if (prRequestSeq.get(key) === seq) set((s) => ({ prs: { ...s.prs, [key]: { pr, at: Date.now(), branch } } }));
      })
      .catch((e: unknown) => console.warn("[github] PR", errorText(e)));
  },
}));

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
