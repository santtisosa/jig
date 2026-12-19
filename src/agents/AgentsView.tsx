import { useEffect, useState } from "react";
import { AnimatePresence, LayoutGroup } from "motion/react";

import { claudeAgents, errorText, type BackgroundAgent, type Project } from "../api";
import { freshLimits, useAgent } from "../agent";
import { useAgentStates, type AgentState } from "../agentState";
import { parseInstant, relativeTime, shortAgo, useNow } from "../lib/time";
import { useJig } from "../store";
import type { GlyphState } from "../ui/StateGlyph";
import { ViewShell } from "../views/ViewShell";
import { AgentGlyph } from "./AgentGlyph";
import { AgentRow } from "./AgentRow";
import "./agents.css";

/** Las sesiones en segundo plano se miran seguido solo con esta vista abierta. */
const BACKGROUND_POLL_MS = 10_000;
const MAX_BACKGROUND = 40;
/** Referencia fija: un `[]` nuevo en el selector redibujaría sin parar. */
const NO_PROJECTS: Project[] = [];
const BG_STATE: Record<string, { glyph: GlyphState; label: string }> = {
  running: { glyph: "working", label: "Trabajando" },
  blocked: { glyph: "question", label: "Te espera" },
  idle: { glyph: "idle", label: "En reposo" },
  completed: { glyph: "done", label: "Terminó" },
  failed: { glyph: "failed", label: "Falló" },
};

/** De lo que te frena a lo que no necesita nada. */
const GROUPS: Array<{ title: string; states: AgentState[] }> = [
  { title: "Te esperan", states: ["permission", "question"] },
  { title: "Terminaron", states: ["done"] },
  { title: "Trabajando", states: ["working"] },
  { title: "En reposo", states: ["idle", "queued"] },
  { title: "Sin señal", states: ["offline"] },
];

function useBackgroundAgents(): {
  agents: BackgroundAgent[] | null;
  error: string | null;
} {
  const [agents, setAgents] = useState<BackgroundAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let isLive = true;
    const load = () =>
      claudeAgents()
        .then((list) => {
          if (!isLive) return;
          setAgents(list);
          setError(null);
        })
        .catch((e: unknown) => {
          if (isLive) setError(errorText(e));
        });
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, BACKGROUND_POLL_MS);
    return () => {
      isLive = false;
      clearInterval(timer);
    };
  }, []);
  return { agents, error };
}

function BackgroundAgents() {
  const { agents, error } = useBackgroundAgents();
  const projects = useJig((s) => s.config?.projects ?? NO_PROJECTS);
  const activeProject = useJig((s) => s.activeProject);
  const runTask = useJig((s) => s.runTask);
  const activate = useJig((s) => s.activate);

  /** Abre `claude attach` en las terminales del proyecto de esa carpeta (o el activo). */
  const attach = (a: BackgroundAgent) => {
    const owner = projects.find(
      (p) => a.cwd && (a.cwd === p.path || a.cwd.startsWith(`${p.path}/`)),
    );
    const target = owner?.name ?? activeProject;
    if (!target) return;
    runTask(target, {
      label: `claude · ${a.name ?? a.id}`,
      command: `claude attach ${a.id}`,
      cwd: a.cwd ?? owner?.path ?? "",
    });
    activate(target);
  };

  return (
    <section>
      <h2 className="agent-group-title" title="Sesiones en segundo plano: claude --bg y la vista de agentes de Claude Code">
        Fuera de Jig
        {agents && agents.length > 0 && <span className="tabular">{agents.length}</span>}
      </h2>
      {error && <p className="agents-note">{error}</p>}
      {!agents && !error && <p className="agents-note">Buscando sesiones…</p>}
      {agents?.length === 0 && <p className="agents-note">No hay sesiones en segundo plano.</p>}
      <ul className="agent-list">
        {agents?.slice(0, MAX_BACKGROUND).map((a) => {
          const { glyph, label } = BG_STATE[a.state ?? ""] ?? { glyph: "idle", label: a.state ?? "Sin estado" };
          return (
            <li key={a.id} className="agent-row">
              <AgentGlyph state={glyph} isMuted />
              <span className="agent-who">
                <button
                  type="button"
                  className="agent-open truncate"
                  onClick={() => attach(a)}
                  title={`claude attach ${a.id}`}
                  aria-label={`Abrir ${a.name ?? a.id}`}
                >
                  {a.name ?? a.id}
                </button>
              </span>
              <span className={`agent-headline truncate ${a.state === "failed" ? "is-failed" : ""}`}>{label}</span>
              <span className="agent-branch truncate">{a.cwd?.split("/").slice(-2).join("/")}</span>
              <span className="agent-num" />
              <span className="agent-num agent-cost" />
              <span className="agent-num tabular">{a.started_ms ? shortAgo(a.started_ms) : ""}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Sin dato (o ventana ya renovada) se dice "—": un 0 % inventado parecería una medición. */
const pctText = (pct: number | null | undefined) => (pct == null ? "—" : `${Math.round(pct)}%`);

function AccountLimits({ now }: { now: number }) {
  const limits = freshLimits(useAgent((s) => s.limits), now);
  if (!limits) return null;
  const reset = parseInstant(limits.fiveHourResets);
  return (
    <span className="agents-limits tabular" title={reset ? `Las 5 horas se renuevan ${relativeTime(reset, now)}` : undefined}>
      5 horas <b>{pctText(limits.fiveHourPct)}</b>
      <i aria-hidden />
      Semana <b>{pctText(limits.sevenDayPct)}</b>
    </span>
  );
}

/** En qué está cada Claude, de lo que te frena a lo que no necesita nada. */
export function AgentsView() {
  const projects = useJig((s) => s.config?.projects ?? NO_PROJECTS);
  const stateOf = useAgentStates();
  const now = useNow();
  const open = projects.map((project) => ({ project, state: stateOf(project.name) })).filter((a) => a.state !== "closed");

  return (
    <ViewShell title="Agentes" pattern={null} actions={<AccountLimits now={now} />}>
      <div className="agent-groups">
        <LayoutGroup>
          {GROUPS.map(({ title, states }) => {
            const members = open.filter((a) => states.includes(a.state));
            if (members.length === 0) return null;
            return (
              <section key={title}>
                <h2 className="agent-group-title">
                  {title}
                  <span className="tabular">{members.length}</span>
                </h2>
                <ul className="agent-list">
                  <AnimatePresence initial={false}>
                    {members.map(({ project, state }) => (
                      <AgentRow key={project.name} project={project} state={state} now={now} />
                    ))}
                  </AnimatePresence>
                </ul>
              </section>
            );
          })}
        </LayoutGroup>
        {open.length === 0 && <p className="agents-note">Abrí un proyecto: su Claude aparece acá.</p>}
        <BackgroundAgents />
      </div>
    </ViewShell>
  );
}
