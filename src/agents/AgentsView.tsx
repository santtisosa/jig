import { useEffect, useState } from "react";
import {
  ArrowRight,
  Bell,
  CircleDot,
  Moon,
  SquareTerminal,
} from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";

import {
  claudeAgents,
  errorText,
  type BackgroundAgent,
  type Project,
} from "../api";
import { isHooked, useAgent, type AgentStatus } from "../agent";
import { useGit } from "../gitStore";
import { describeActivity, elapsed, idleWorkLabel, shortReason, waitingLabel } from "../lib/activity";
import { colorOf } from "../lib/colors";
import { parseInstant, relativeTime } from "../lib/time";
import { useJig } from "../store";
import { AsciiSpinner } from "../ui/Ascii";
import { DecryptText } from "../ui/DecryptText";
import { Card, Stat, ViewShell } from "../views/ViewShell";
import "./agents.css";

/** Las sesiones en segundo plano se miran seguido solo con esta vista abierta. */
const BACKGROUND_POLL_MS = 10_000;
/** El reloj de los turnos en curso. */
const TICK_MS = 1000;
const MAX_BACKGROUND = 40;
const BG_STATE_LABEL: Record<string, string> = {
  running: "Trabajando",
  blocked: "Te espera",
  idle: "En reposo",
  completed: "Terminó",
  failed: "Falló",
};
const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const STATE_LABEL: Record<AgentStatus, string> = {
  attention: "Te espera",
  waiting: "Te pregunta",
  working: "Trabajando",
  idle: "En reposo",
};

function useHeadline(
  project: Project,
  status: AgentStatus,
  now: number,
): string {
  const activity = useAgent((s) => s.activity[project.name]);
  const reason = useAgent((s) => s.reason[project.name]);
  const lastTurn = useAgent((s) => s.lastTurnEnd[project.name]);
  if (status === "waiting") return waitingLabel(reason);
  if (status === "attention")
    return reason ? shortReason(reason) : "Terminó y te espera";
  if (status === "working")
    return activity ? describeActivity(activity) : idleWorkLabel(isHooked(project.name));
  return lastTurn
    ? `Último turno ${relativeTime(lastTurn, now)}`
    : "Sin turnos todavía";
}

interface AgentCardProps {
  project: Project;
  status: AgentStatus;
  now: number;
}

function AgentCard({ project, status, now }: AgentCardProps) {
  const activate = useJig((s) => s.activate);
  const groupColor = useJig(
    (s) => s.config?.groups.find((g) => g.name === project.group)?.color,
  );
  const subagents = useAgent((s) => s.subagents[project.name]);
  const turnStart = useAgent((s) => s.turnStart[project.name]);
  const meter = useAgent((s) => s.meter[project.name]);
  const branch = useGit((s) => {
    const repos = s.byProject[project.name]?.repos;
    return repos?.length === 1 ? repos[0].branch.head : null;
  });
  const headline = useHeadline(project, status, now);

  return (
    // layoutId: cuando un agente pasa de "Trabajando" a "Te esperan", la tarjeta viaja de grupo.
    <motion.article
      layoutId={`agent-${project.name}`}
      layout="position"
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      className={`agent-card is-${status}`}
    >
      <header className="agent-card-head">
        <span
          className="row-dot"
          style={{ background: colorOf(project.color ?? groupColor) }}
          aria-hidden
        />
        {/* Botón estirado: toda la tarjeta lleva a la terminal, con un nombre accesible corto. */}
        <button
          type="button"
          className="agent-name agent-open truncate"
          onClick={() => activate(project.name)}
          aria-label={`Ir a ${project.name}`}
        >
          {project.name}
        </button>
        {branch && <span className="agent-branch mono truncate">{branch}</span>}
        <span className="agent-state">
          {status === "working" && <AsciiSpinner label="Trabajando" />}
          {(status === "attention" || status === "waiting") && <Bell size={12} aria-hidden />}
          <DecryptText text={STATE_LABEL[status]} />
        </span>
      </header>
      <p
        className={`agent-headline ${status === "working" ? "mono" : ""} truncate`}
        title={headline}
      >
        {headline}
      </p>
      {subagents && subagents.length > 0 && (
        <ul className="agent-subs">
          {subagents.map((sub) => (
            <li key={sub.id}>
              <span className="agent-sub-mark" aria-hidden>
                ◇
              </span>
              <span className="truncate">{sub.type}</span>
              <span className="tabular">{elapsed(sub.since * 1000, now)}</span>
            </li>
          ))}
        </ul>
      )}
      <footer className="agent-card-foot tabular">
        {status === "working" && turnStart && (
          <span>{elapsed(turnStart, now)}</span>
        )}
        {meter?.contextPct != null && (
          <span>contexto {Math.round(meter.contextPct)}%</span>
        )}
        {meter?.costUsd != null && meter.costUsd > 0 && (
          <span>US$ {meter.costUsd.toFixed(2).replace(".", ",")}</span>
        )}
        {meter?.model && <span>{meter.model}</span>}
        <span className="agent-go" aria-hidden>
          <ArrowRight size={13} strokeWidth={1.75} />
        </span>
      </footer>
    </motion.article>
  );
}

interface GroupProps {
  title: string;
  icon: React.ReactNode;
  projects: Project[];
  status: AgentStatus;
  now: number;
}

function Group({ title, icon, projects, status, now }: GroupProps) {
  const statuses = useAgent((s) => s.status);
  if (projects.length === 0) return null;
  return (
    <section className="agent-group">
      <h2 className="agent-group-title">
        {icon}
        {title}
        <span className="tabular">{projects.length}</span>
      </h2>
      <div className="agent-grid">
        <AnimatePresence initial={false}>
          {projects.map((p) => (
            <AgentCard key={p.name} project={p} status={statuses[p.name] === "waiting" ? "waiting" : status} now={now} />
          ))}
        </AnimatePresence>
      </div>
    </section>
  );
}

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
  const projects = useJig((s) => s.config?.projects ?? []);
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
    <Card
      title="Fuera de Jig"
      hint="Sesiones de Claude en segundo plano (claude --bg y la vista de agentes de Claude Code)."
    >
      {error && <p className="chart-empty">{error}</p>}
      {!agents && !error && <p className="chart-empty">Buscando sesiones…</p>}
      {agents?.length === 0 && (
        <p className="chart-empty">No hay sesiones en segundo plano.</p>
      )}
      <ul className="bg-agents">
        {agents?.slice(0, MAX_BACKGROUND).map((a) => (
          <li key={a.id} className="bg-agent">
            <span className={`bg-state is-${a.state ?? "unknown"}`}>
              {a.state ? (BG_STATE_LABEL[a.state] ?? a.state) : "—"}
            </span>
            <div className="bg-text">
              <span className="truncate">{a.name ?? a.id}</span>
              <span className="pv-sub truncate">
                {a.cwd?.split("/").slice(-2).join("/")}
                {a.started_ms ? ` · ${relativeTime(a.started_ms)}` : ""}
              </span>
            </div>
            <button
              type="button"
              className="btn is-small btn-ghost"
              onClick={() => attach(a)}
              title={`claude attach ${a.id}`}
            >
              <SquareTerminal size={12} strokeWidth={1.75} aria-hidden />
              Abrir
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function LimitsStat() {
  const limits = useAgent((s) => s.limits);
  if (!limits)
    return (
      <Stat
        label="Límites de tu cuenta"
        value="—"
        detail="Aparecen después de la primera respuesta de Claude"
      />
    );
  const reset = parseInstant(limits.fiveHourResets);
  return (
    <Stat
      label="Límites de tu cuenta"
      value={`${Math.round(limits.fiveHourPct ?? 0)}% · ${Math.round(limits.sevenDayPct ?? 0)}%`}
      detail={`5 horas · semana${reset ? ` · se renueva ${relativeTime(reset)}` : ""}`}
    />
  );
}

/** En qué está cada Claude: te esperan, trabajando y en reposo, más los de segundo plano. */
export function AgentsView() {
  const config = useJig((s) => s.config);
  const started = useJig((s) => s.started);
  const statuses = useAgent((s) => s.status);
  const subagents = useAgent((s) => s.subagents);
  const now = useNow();
  const projects = (config?.projects ?? []).filter((p) =>
    started.includes(p.name),
  );
  const by = (st: AgentStatus) =>
    projects.filter((p) => (statuses[p.name] ?? "idle") === st);
  // Un diálogo esperando tu respuesta también "te espera".
  const attention = [...by("waiting"), ...by("attention")];
  const working = by("working");
  const idle = by("idle");
  const subCount = Object.values(subagents).reduce(
    (n, list) => n + list.length,
    0,
  );

  return (
    <ViewShell
      title="Agentes"
      pattern="rain"
      subtitle="En qué está cada Claude, en todos tus proyectos. Tocá uno para ir a su terminal."
    >
      <div className="stats">
        <Stat
          label="Te esperan"
          value={attention.length}
          detail="Permisos o turnos terminados"
        />
        <Stat
          label="Trabajando"
          value={working.length}
          detail={`${plural(subCount, "subagente corriendo", "subagentes corriendo")}`}
        />
        <Stat
          label="En reposo"
          value={idle.length}
          detail={plural(
            projects.length,
            "terminal abierta",
            "terminales abiertas",
          )}
        />
        <LimitsStat />
      </div>
      <LayoutGroup>
        <div className="agent-groups">
          <Group
            title="Te esperan"
            icon={<Bell size={14} strokeWidth={1.75} aria-hidden />}
            projects={attention}
            status="attention"
            now={now}
          />
          <Group
            title="Trabajando"
            icon={<CircleDot size={14} strokeWidth={1.75} aria-hidden />}
            projects={working}
            status="working"
            now={now}
          />
          <Group
            title="En reposo"
            icon={<Moon size={14} strokeWidth={1.75} aria-hidden />}
            projects={idle}
            status="idle"
            now={now}
          />
          {projects.length === 0 && (
            <p className="chart-empty">
              Abrí un proyecto: su Claude aparece acá.
            </p>
          )}
        </div>
      </LayoutGroup>
      <BackgroundAgents />
    </ViewShell>
  );
}
