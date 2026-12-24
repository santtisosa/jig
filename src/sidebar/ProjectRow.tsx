import { CircleDashed, CircleX, GitPullRequest } from "lucide-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";

import type { Project } from "../api";
import { isHooked, useAgent } from "../agent";
import { STATE_LABEL, useAgentState, useQueueHint } from "../agentState";
import { BotFace } from "../bots/BotFace";
import { useGit, workRepos } from "../gitStore";
import { useGithub } from "../github";
import { colorOf } from "../lib/colors";
import { totals } from "../lib/gitStatus";
import { relativeTime } from "../lib/time";
import { describeActivity, idleWorkLabel, needText } from "../lib/activity";
import { usePeers } from "../peers";
import { portsOf, usePorts } from "../ports";
import { useJig } from "../store";
import { StateGlyph } from "../ui/StateGlyph";

/** Fila de la barra lateral (proyecto o bot) y sus piezas. */

/** Personaje del bot, de 24 px: se mueve solo mientras trabaja. */
function BotMark({ project }: { project: Project }) {
  return (
    <span className="row-icon is-bot" aria-hidden>
      <BotFace bot={project} size={24} isStillUnlessWorking />
    </span>
  );
}

/** Punto con el color del proyecto (o el de su grupo); los bots llevan su personaje. */
export function ProjectDot({ project }: { project: Project }) {
  if (project.bot) return <BotMark project={project} />;
  return <ColorDot project={project} />;
}

function ColorDot({ project }: { project: Project }) {
  const groupColor = useJig(
    (s) => s.config?.groups.find((g) => g.name === project.group)?.color,
  );
  const isOpened = useJig((s) => s.started.includes(project.name));
  return (
    <span className="row-icon is-dot">
      {/* Hueco = todavía no lo abriste en esta sesión. */}
      <span
        className={`row-dot ${isOpened ? "" : "is-hollow"}`}
        style={{ "--dot": colorOf(project.color ?? groupColor) } as CSSProperties}
      />
    </span>
  );
}

/** Trabajando: qué hace ahora (herramienta) y cuántos subagentes tiene corriendo. */
function WorkingDetail({ project }: { project: Project }) {
  const activity = useAgent((s) => s.activity[project.name]);
  const subagents = useAgent((s) => s.subagents[project.name]?.length ?? 0);
  const servingFor = usePeers((s) => s.servingFor[project.name]);
  const now = activity ? describeActivity(activity) : idleWorkLabel(isHooked(project.name));
  return (
    <span className="row-detail is-working" title={now}>
      <span className="truncate">{servingFor ? `Para ${servingFor}` : now}</span>
      {subagents > 0 && <span className="row-subagents tabular">◇ {subagents}</span>}
    </span>
  );
}

const DEFAULT_BRANCHES = ["main", "master"];

/**
 * Agente libre: un solo dato del proyecto, el que más importa. CI fallando, CI corriendo,
 * PR abierto, puerto, cambios sin commitear y, si nada de eso, la rama que no es la principal.
 */
function ProjectFact({ project }: { project: Project }) {
  const port = usePorts((s) => portsOf(s.all, project.path)[0]?.port);
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const files = useGit((s) => totals(workRepos(s.byProject[project.name])).files);
  const pr = useGithub((s) => s.prs[project.name]?.pr);
  if (project.bot) return null;
  if (pr?.state === "OPEN") {
    if (pr.checks === "failing")
      return (
        <span className="row-fact tabular ci-bad" title={`CI fallando en #${pr.number}`}>
          <CircleX size={12} strokeWidth={2} aria-hidden /> CI #{pr.number}
        </span>
      );
    if (pr.checks === "pending")
      return (
        <span className="row-fact tabular ci-pending" title={`CI corriendo en #${pr.number}`}>
          <CircleDashed size={12} strokeWidth={2} aria-hidden /> CI #{pr.number}
        </span>
      );
    return (
      <span className="row-fact tabular" title={`PR #${pr.number} abierto`}>
        <GitPullRequest size={12} strokeWidth={1.75} aria-hidden /> {pr.number}
      </span>
    );
  }
  if (port) return <span className="row-fact mono row-port">:{port}</span>;
  if (files > 0)
    return (
      <span className="row-fact tabular" title={`${files} ${files === 1 ? "cambio" : "cambios"} sin commitear`}>
        ±{files}
      </span>
    );
  const branch = repos?.length === 1 ? repos[0].branch.head : null;
  if (branch && !DEFAULT_BRANCHES.includes(branch)) return <span className="mono truncate">{branch}</span>;
  return null;
}

interface RowDetailProps {
  project: Project;
  /** En la página y la vista de un bot: dice también "En reposo" o "Sin abrir". */
  hasLabel?: boolean;
}

/** A la derecha del nombre: una palabra sobre el estado o, con el agente libre, un dato del proyecto. */
export function RowDetail({ project, hasLabel = false }: RowDetailProps) {
  const state = useAgentState(project.name);
  const reason = useAgent((s) => s.reason[project.name]);
  const failure = useAgent((s) => s.failure[project.name]);
  const queued = usePeers((s) => s.queue[project.name]?.length ?? 0);
  const queueHint = useQueueHint(project.name);
  switch (state) {
    case "working":
      return <WorkingDetail project={project} />;
    case "permission":
    case "question":
      return (
        <span className="row-detail is-accent" title={`${STATE_LABEL[state]} · ${needText(reason)}`}>
          <span className="truncate">{needText(reason)}</span>
        </span>
      );
    case "failed":
      return (
        <span className="row-detail is-failed" title={`El último turno se cortó: ${failure}`}>
          <span className="truncate">{failure}</span>
        </span>
      );
    case "done":
      return <span className="row-detail is-done">Terminó</span>;
    case "queued":
      return (
        <span className="row-detail" title={queueHint}>
          {queued} en cola
        </span>
      );
    case "offline":
      return (
        <span className="row-detail" title={queueHint ?? "La terminal está abierta, pero no se sabe qué hace Claude"}>
          {queued > 0 ? `${queued} en cola` : "Sin señal"}
        </span>
      );
    default:
      return (
        <span className="row-detail">
          {hasLabel ? STATE_LABEL[state] : <ProjectFact project={project} />}
        </span>
      );
  }
}

/** Lo que no entra en la fila: ruta, rama, cambios, pedidos en cola y hace cuánto terminó Claude. */
function useRowTitle(project: Project, shortcut: string | undefined): string {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const lastTurn = useAgent((s) => s.lastTurnEnd[project.name]);
  const queued = usePeers((s) => s.queue[project.name]?.length ?? 0);
  const files = useGit((s) => totals(workRepos(s.byProject[project.name])).files);
  return [
    shortcut ? `${project.path}  ·  ${shortcut}` : project.path,
    !project.bot && repos?.length === 1 && `Rama ${repos[0].branch.head}`,
    files > 0 && `${files} sin commitear`,
    queued > 0 && `${queued} en cola`,
    lastTurn && `Claude terminó ${relativeTime(lastTurn)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

interface ProjectRowProps {
  project: Project;
  index: number;
  /** Extra al costado de la fila (ej. el menú ⋯ de un bot). */
  children?: ReactNode;
  onContextMenu?: (e: MouseEvent) => void;
}

export function ProjectRow({ project, index, children, onContextMenu }: ProjectRowProps) {
  const isActive = useJig(
    (s) => s.activeProject === project.name && s.route === "workspace",
  );
  const activate = useJig((s) => s.activate);
  const title = useRowTitle(project, index < 9 ? `⌘${index + 1}` : undefined);
  const state = useAgentState(project.name);
  return (
    <li className={children ? "has-menu" : undefined} onContextMenu={onContextMenu}>
      <button
        type="button"
        className={`project-row is-${state} ${isActive ? "is-active" : ""}`}
        onClick={() => activate(project.name)}
        aria-current={isActive ? "page" : undefined}
        title={title}
      >
        <ProjectDot project={project} />
        <span className="row-text">
          <span className="row-name truncate">{project.name}</span>
          <RowDetail project={project} />
        </span>
        <StateGlyph state={state} />
      </button>
      {children}
    </li>
  );
}
