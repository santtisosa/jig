import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { RefreshCw, Search, Sparkles } from "lucide-react";

import { claudeStats, errorText, type ClaudeStats } from "../api";
import { useJig } from "../store";
import { AsciiSpinner } from "../ui/Ascii";
import { BarList, Columns, WeekHeatmap } from "../views/charts";
import { Card, Stat, ViewShell } from "../views/ViewShell";
import { compact, dailyTotals, modelName, money, sinceDays, streak, weekGrid } from "./aggregate";
import { LiveCard } from "./LiveCard";
import "./claude.css";

const CHART_DAYS = 30;
const MAX_SKILL_ROWS = 120;
const DAY_LABEL = new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "short" });
const SINCE = new Intl.DateTimeFormat("es-UY", { month: "long", year: "numeric" });

interface StatsState {
  stats: ClaudeStats | null;
  progress: { done: number; total: number } | null;
  error: string | null;
  isLoading: boolean;
  load: () => Promise<void>;
}

/** Se calcula al abrir la vista; el backend solo relee lo que cambió. */
export const useClaudeStats = create<StatsState>()((set, get) => ({
  stats: null,
  progress: null,
  error: null,
  isLoading: false,
  load: async () => {
    if (get().isLoading) return;
    set({ isLoading: true, error: null, progress: null });
    try {
      const stats = await claudeStats((done, total) => set({ progress: { done, total } }));
      set({ stats, isLoading: false, progress: null });
    } catch (e) {
      set({ error: errorText(e), isLoading: false });
    }
  },
}));

const PLAN_LABEL: Record<string, string> = {
  claude_max: "Claude Max",
  claude_pro: "Claude Pro",
  claude_team: "Claude Team",
  claude_enterprise: "Claude Enterprise",
};

function projectLabel(cwd: string, projects: Array<{ name: string; path: string }>): string {
  const exact = projects.find((p) => p.path === cwd);
  if (exact) return exact.name;
  return cwd.split("/").filter(Boolean).slice(-2).join("/");
}

function Loading() {
  const progress = useClaudeStats((s) => s.progress);
  return (
    <div className="claude-loading">
      <AsciiSpinner kind="bars" label="Leyendo tus conversaciones" />
      <span>
        {progress
          ? `Leyendo conversaciones… ${progress.done.toLocaleString("es-UY")} de ${progress.total.toLocaleString("es-UY")}`
          : "Leyendo tus conversaciones de Claude Code…"}
      </span>
    </div>
  );
}

type SkillFilter = "all" | "used" | "unused";
const SKILL_FILTERS: ReadonlyArray<readonly [SkillFilter, string]> = [
  ["all", "Todas"],
  ["used", "Usadas"],
  ["unused", "Nunca"],
];

function SkillsCard({ stats }: { stats: ClaudeStats }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SkillFilter>("all");
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stats.installed
      .map((s) => ({ ...s, uses: stats.skills_used[s.name] ?? 0 }))
      .filter((s) => (filter === "used" ? s.uses > 0 : filter === "unused" ? s.uses === 0 : true))
      .filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
  }, [stats, query, filter]);
  const used = stats.installed.filter((s) => (stats.skills_used[s.name] ?? 0) > 0).length;
  return (
    <Card
      title="Skills y comandos instalados"
      hint={`${stats.installed.length} disponibles · ${used} usados alguna vez · ${stats.plugins.length} plugins`}
      className="span-6"
    >
      <div className="skills-toolbar">
        <label className="skills-search">
          <Search size={13} strokeWidth={1.75} aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar skill" aria-label="Buscar skill" />
        </label>
        <div className="segmented" role="radiogroup" aria-label="Filtrar skills">
          {SKILL_FILTERS.map(([id, text]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={filter === id}
              className={filter === id ? "is-on" : ""}
              onClick={() => setFilter(id)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <ul className="skills-list">
        {rows.slice(0, MAX_SKILL_ROWS).map((s) => (
          <li key={`${s.source}:${s.name}`} className="skill-row">
            <div className="skill-text">
              <span className="skill-name mono">/{s.name}</span>
              <span className="skill-desc truncate" title={s.description}>
                {s.description || "Sin descripción"}
              </span>
            </div>
            <span className="skill-source">{s.source}</span>
            <span className={`skill-uses tabular ${s.uses > 0 ? "is-used" : ""}`}>{s.uses > 0 ? `${s.uses}×` : "—"}</span>
          </li>
        ))}
        {rows.length > MAX_SKILL_ROWS && <li className="bar-more">y {rows.length - MAX_SKILL_ROWS} más: buscá para filtrar</li>}
        {rows.length === 0 && <li className="chart-empty">Nada coincide.</li>}
      </ul>
    </Card>
  );
}

const counts = (record: Record<string, number>) =>
  Object.entries(record)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => ({ key: k, label: k, value: n, display: n.toLocaleString("es-UY") }));

function Kpis({ stats }: { stats: ClaudeStats }) {
  const today = sinceDays(stats.hours, 1);
  const week = sinceDays(stats.hours, 7);
  const month = sinceDays(stats.hours, 30);
  const runStreak = streak(stats.hours);
  const t = stats.total;
  const read = t.input + t.cache_read + t.cache_write;
  const cacheShare = read > 0 ? Math.round((t.cache_read / read) * 100) : 0;
  return (
    <div className="stats">
      <Stat label="Hoy" value={money(today.cost)} detail={`${compact(today.output)} tokens de salida · ${today.messages} respuestas`} />
      <Stat label="Últimos 7 días" value={money(week.cost)} detail={`${compact(week.output)} de salida`} />
      <Stat label="Últimos 30 días" value={money(month.cost)} detail={`${compact(month.output)} de salida`} />
      <Stat
        label={stats.first ? `Desde ${SINCE.format(new Date(stats.first))}` : "Todo lo registrado"}
        value={money(t.cost)}
        detail={`${stats.sessions.toLocaleString("es-UY")} conversaciones · ${stats.subagent_runs.toLocaleString("es-UY")} subagentes`}
      />
      <Stat label="Racha" value={`${runStreak} ${runStreak === 1 ? "día" : "días"}`} detail={`${cacheShare}% de lo leído vino del caché`} />
    </div>
  );
}

function Dashboard({ stats }: { stats: ClaudeStats }) {
  const projects = useJig((s) => s.config?.projects ?? []);
  const days = dailyTotals(stats.hours, CHART_DAYS);
  return (
    <>
      <Kpis stats={stats} />
      <Card
        title="Gasto por día"
        hint="Costo equivalente a precios de la API, últimos 30 días. Con tu plan no lo pagás así: sirve para ver cuánto usás."
        className="span-8"
      >
        <Columns
          caption="Gasto por día"
          columns={days.map(({ day, t }) => ({
            key: day,
            label: DAY_LABEL.format(new Date(`${day}T12:00:00`)),
            value: t.cost,
            display: money(t.cost),
            detail: `${compact(t.output)} de salida · ${t.messages} respuestas`,
          }))}
        />
      </Card>
      <Card title="Modelos" hint="Por costo equivalente" className="span-4">
        <BarList
          rows={Object.entries(stats.models)
            .sort((a, b) => b[1].cost - a[1].cost)
            .map(([id, t]) => ({
              key: id,
              label: modelName(id),
              value: t.cost,
              display: money(t.cost),
              detail: `${t.messages.toLocaleString("es-UY")} respuestas`,
            }))}
        />
      </Card>
      <Card title="Cuándo trabajás con Claude" hint="Respuestas por día y hora (tu zona horaria)" className="span-8">
        <WeekHeatmap grid={weekGrid(stats.hours)} unit="respuestas" />
      </Card>
      <Card title="Subagentes" hint="Qué tipos lanzaste más" className="span-4">
        <BarList rows={counts(stats.agents_used)} max={8} empty="Todavía no usaste subagentes." />
      </Card>
      <Card title="Proyectos" hint="Dónde se va el uso" className="span-6">
        <BarList
          rows={stats.projects.map((p) => ({
            key: p.cwd,
            label: projectLabel(p.cwd, projects),
            value: p.tokens.cost,
            display: money(p.tokens.cost),
            detail: `${p.sessions} conversaciones · ${p.cwd}`,
          }))}
        />
      </Card>
      <SkillsCard stats={stats} />
      <Card title="Skills que usaste" hint="Veces que Claude las invocó" className="span-6">
        <BarList rows={counts(stats.skills_used)} max={12} empty="Todavía no hay skills usadas." />
      </Card>
      <Card title="Herramientas" hint="Las que más usa Claude" className="span-6">
        <BarList rows={counts(stats.tools_used)} max={12} />
      </Card>
      <LiveCard />
    </>
  );
}

function AccountLine({ stats }: { stats: ClaudeStats | null }) {
  const account = stats?.account;
  if (!account) return <>Tu cuenta, tu uso y tus herramientas de Claude Code.</>;
  const plan = account.plan ? (PLAN_LABEL[account.plan] ?? account.plan) : null;
  const since = account.member_since ? SINCE.format(new Date(account.member_since)) : null;
  return (
    <>
      {account.name ?? "Tu cuenta"}
      {plan && <span className="claude-plan">{plan}</span>}
      {account.organization && <span className="claude-sub"> · {account.organization}</span>}
      {since && <span className="claude-sub"> · desde {since}</span>}
      {stats.version && <span className="claude-sub"> · Claude Code {stats.version.replace(" (Claude Code)", "")}</span>}
    </>
  );
}

/** Todo sobre tu Claude: cuenta, uso, costo, modelos, skills y subagentes. */
export function ClaudeView() {
  const { stats, error, isLoading, load } = useClaudeStats();
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ViewShell
      title="Claude"
      pattern="plasma"
      subtitle={<AccountLine stats={stats} />}
      actions={
        <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={isLoading}>
          {isLoading ? <AsciiSpinner label="Actualizando" /> : <RefreshCw size={13} strokeWidth={1.75} aria-hidden />}
          Actualizar
        </button>
      }
    >
      {error && (
        <Card>
          <p className="form-error">{error}</p>
        </Card>
      )}
      {!stats && isLoading && (
        <Card>
          <Loading />
        </Card>
      )}
      {stats && stats.sessions === 0 && (
        <Card>
          <div className="claude-loading">
            <Sparkles size={16} strokeWidth={1.75} aria-hidden />
            <span>Todavía no hay conversaciones de Claude Code en esta máquina.</span>
          </div>
        </Card>
      )}
      {stats && stats.sessions > 0 && <Dashboard stats={stats} />}
    </ViewShell>
  );
}
