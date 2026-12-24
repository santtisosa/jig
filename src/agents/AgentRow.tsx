import { motion } from "motion/react";

import type { Project } from "../api";
import { isHooked, useAgent } from "../agent";
import { isBlocked, STATE_LABEL, useQueueHint, type AgentState } from "../agentState";
import { useGit } from "../gitStore";
import { describeActivity, elapsed, idleWorkLabel, needText } from "../lib/activity";
import { relativeTime, shortAgo } from "../lib/time";
import { usePeers } from "../peers";
import { ProjectDot } from "../sidebar/ProjectRow";
import { useJig } from "../store";
import { AgentGlyph } from "./AgentGlyph";

/** Los mismos umbrales que usa el indicador de contexto del proyecto. */
const CONTEXT_WARN = 70;
const CONTEXT_FULL = 90;

const contextLevel = (pct: number): string =>
  pct >= CONTEXT_FULL ? "is-full" : pct >= CONTEXT_WARN ? "is-high" : "";

/** Qué hace, qué te pide o qué fue lo último: la columna ancha de la fila. */
function useHeadline(name: string, state: AgentState, now: number): string {
  const activity = useAgent((s) => s.activity[name]);
  const reason = useAgent((s) => s.reason[name]);
  const lastTurn = useAgent((s) => s.lastTurnEnd[name]);
  const failure = useAgent((s) => s.failure[name]);
  const servingFor = usePeers((s) => s.servingFor[name]);
  const queued = usePeers((s) => s.queue[name]?.length ?? 0);
  const queueHint = useQueueHint(name);
  if (isBlocked(state)) return `${STATE_LABEL[state]} · ${needText(reason)}`;
  if (state === "failed") return `El último turno se cortó · ${failure}`;
  if (state === "working") {
    const doing = activity ? describeActivity(activity) : idleWorkLabel(isHooked(name));
    return servingFor ? `Para ${servingFor} · ${doing}` : doing;
  }
  if (queued > 0) return [`${queued} ${queued === 1 ? "pedido" : "pedidos"} en cola`, queueHint].filter(Boolean).join(" · ");
  if (state === "offline") return "La terminal está abierta, pero no se sabe qué hace Claude";
  return lastTurn ? `Terminó ${relativeTime(lastTurn, now)}` : "Sin turnos todavía";
}

interface AgentRowProps {
  project: Project;
  state: AgentState;
  now: number;
}

export function AgentRow({ project, state, now }: AgentRowProps) {
  const { name } = project;
  const activate = useJig((s) => s.activate);
  const subagents = useAgent((s) => s.subagents[name]);
  const turnStart = useAgent((s) => s.turnStart[name]);
  const lastTurn = useAgent((s) => s.lastTurnEnd[name]);
  const since = useAgent((s) => s.since[name]);
  const meter = useAgent((s) => s.meter[name]);
  const branch = useGit((s) => {
    const repos = s.byProject[name]?.repos;
    return !project.bot && repos?.length === 1 ? repos[0].branch.head : null;
  });
  const headline = useHeadline(name, state, now);
  const context = meter?.contextPct ?? null;
  // Trabajando: cuánto lleva el turno. Frenado: cuánto hace que te espera. Libre: hace cuánto terminó.
  const time =
    state === "working"
      ? turnStart && elapsed(turnStart, now)
      : isBlocked(state)
        ? since && elapsed(since, now)
        : lastTurn && shortAgo(lastTurn, now);

  return (
    // layoutId: cuando un agente cambia de estado, su fila viaja al otro grupo.
    <motion.li
      layoutId={`agent-${name}`}
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className={`agent-row ${isBlocked(state) ? "is-blocked" : `is-${state}`}`}
      title={meter?.model ?? undefined}
    >
      <AgentGlyph state={state} />
      <span className="agent-who">
        <ProjectDot project={project} />
        {/* Botón estirado: toda la fila lleva a la terminal, con un nombre accesible corto. */}
        <button type="button" className="agent-open truncate" onClick={() => activate(name)} aria-label={`Ir a ${name}`}>
          {name}
        </button>
      </span>
      <span className="agent-headline truncate" title={headline}>
        {headline}
      </span>
      <span className="agent-branch mono truncate">{branch}</span>
      <span className={`agent-num tabular ${context === null ? "" : contextLevel(context)}`} title="Contexto usado">
        {context !== null && `ctx ${Math.round(context)}%`}
      </span>
      <span className="agent-num agent-cost tabular" title="Costo de la sesión">
        {meter?.costUsd ? `US$ ${meter.costUsd.toFixed(2).replace(".", ",")}` : ""}
      </span>
      <span className="agent-num tabular">{time || ""}</span>
      {subagents && subagents.length > 0 && (
        <ul className="agent-subs">
          {subagents.map((sub) => (
            <li key={sub.id}>
              <span aria-hidden>◇</span>
              <span className="truncate">{sub.type}</span>
              <span className="tabular">{elapsed(sub.since * 1000, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </motion.li>
  );
}
