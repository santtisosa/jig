import { create } from "zustand";

import { errorText, githubPr, githubSummary, type ContributionDay, type GithubSummary, type PullRequest } from "./api";

/** El resumen cambia poco: se pide cada 10 minutos como mucho. */
const SUMMARY_TTL_MS = 10 * 60_000;
/** El PR (checks, review) cambia seguido: cada 90 s para el proyecto que mirás. */
export const PR_TTL_MS = 90_000;

export type GithubError = "gh-missing" | "gh-no-auth" | string;

interface GithubState {
  summary: GithubSummary | null;
  error: GithubError | null;
  isLoading: boolean;
  loadedAt: number;
  prs: Record<string, { pr: PullRequest | null; at: number }>;
  loadSummary: (force?: boolean) => void;
  loadPr: (key: string, path: string, force?: boolean) => void;
}

/** Lunes de esta semana en tu zona horaria, `YYYY-MM-DD`. */
export function weekStart(today = new Date()): string {
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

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

  loadPr: (key, path, force = false) => {
    const cached = get().prs[key];
    if (!force && cached && Date.now() - cached.at < PR_TTL_MS) return;
    // Se marca antes de pedir: dos montajes seguidos no disparan dos consultas.
    set((s) => ({ prs: { ...s.prs, [key]: { pr: cached?.pr ?? null, at: Date.now() } } }));
    githubPr(path)
      .then((pr) => set((s) => ({ prs: { ...s.prs, [key]: { pr, at: Date.now() } } })))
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
