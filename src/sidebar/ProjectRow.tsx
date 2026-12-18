import { CircleDashed, CircleX, FileDiff, GitPullRequest } from "lucide-react";
import { type MouseEvent, type ReactNode } from "react";

import type { Project } from "../api";
import { isHooked, useAgent } from "../agent";
import { BotIcon, botIconKey } from "../bots/icons";
import { useGit } from "../gitStore";
import { useGithub } from "../github";
import { colorOf } from "../lib/colors";
import { totals } from "../lib/gitStatus";
import { relativeTime, shortAgo } from "../lib/time";
import { describeActivity, idleWorkLabel, shortReason, waitingLabel } from "../lib/activity";
import { usePeers } from "../peers";
import { portsOf, usePorts } from "../ports";
import { useJig } from "../store";
import { AsciiSpinner } from "../ui/Ascii";

/** Fila de la barra lateral (proyecto o bot) y sus piezas. */

/** Ícono del bot (martillo, pincel…). */
function BotMark({ project }: { project: Project }) {
  return (
    <span className="row-icon is-bot" aria-hidden>
      <BotIcon iconKey={botIconKey(project)} />
    </span>
  );
}

/** Punto con el color del proyecto (o el de su grupo); los bots llevan su ícono. */
export function ProjectDot({ project }: { project: Project }) {
  if (project.bot) return <BotMark project={project} />;
  return <ColorDot project={project} />;
}

function ColorDot({ project }: { project: Project }) {
  const groupColor = useJig(
    (s) => s.config?.groups.find((g) => g.name === project.group)?.color,
  );
  return (
    <span className="row-icon is-dot">
      <span
        className="row-dot"
        style={{ background: colorOf(project.color ?? groupColor) }}
      />
    </span>
  );
}

/** Estado de la derecha: Claude trabajando / esperándote, o CI fallando/corriendo. */
function RowStatus({ project }: { project: Project }) {
  const status = useAgent((s) => s.status[project.name] ?? "idle");
  const pr = useGithub((s) => s.prs[project.name]?.pr);
  if (status === "working") return <AsciiSpinner label="Claude trabajando" />;
  if (status === "attention" || status === "waiting")
    return (
      <span
        className="attention-dot"
        role="status"
        aria-label={status === "waiting" ? "Claude espera tu respuesta" : "Claude terminó y te espera"}
      />
    );
  if (pr?.state === "OPEN" && pr.checks === "failing")
    return (
      <CircleX
        size={13}
        strokeWidth={2.25}
        className="ci-bad"
        aria-label={`CI fallando en #${pr.number}`}
      />
    );
  if (pr?.state === "OPEN" && pr.checks === "pending")
    return (
      <CircleDashed
        size={13}
        strokeWidth={2.25}
        className="ci-pending"
        aria-label={`CI corriendo en #${pr.number}`}
      />
    );
  return null;
}

/** Trabajando: qué hace ahora (herramienta) y cuántos subagentes tiene corriendo. */
function WorkingDetail({ project }: { project: Project }) {
  const activity = useAgent((s) => s.activity[project.name]);
  const subagents = useAgent((s) => s.subagents[project.name]?.length ?? 0);
  return (
    <span
      className="row-detail is-accent is-working"
      title={activity ? describeActivity(activity) : undefined}
    >
      <span className="truncate">
        {activity ? describeActivity(activity) : idleWorkLabel(isHooked(project.name))}
      </span>
      {subagents > 0 && (
        <span className="row-subagents tabular">◇ {subagents}</span>
      )}
    </span>
  );
}

/**
 * A la derecha del nombre: lo que necesitás saber sin abrir el proyecto. Lo que no entra
 * no se muestra (empezando por el final: el tiempo, el puerto…). Prioridad:
 * Claude trabajando/esperando → rama y cambios → hace cuánto terminó Claude.
 */
export function RowDetail({ project }: { project: Project }) {
  const status = useAgent((s) => s.status[project.name] ?? "idle");
  const reason = useAgent((s) => s.reason[project.name]);
  const lastTurn = useAgent((s) => s.lastTurnEnd[project.name]);
  const firstPort = usePorts((s) => portsOf(s.all, project.path)[0]?.port);
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const pr = useGithub((s) => s.prs[project.name]?.pr);
  const isLive = useAgent((s) => s.live[project.name] ?? false);
  const servingFor = usePeers((s) => s.servingFor[project.name]);
  const queuedFrom = usePeers((s) => s.queue[project.name]?.[0]?.from);
  // Pedido de otro agente (jig-send): para quién trabaja, o quién espera turno.
  if (status === "working" && servingFor) {
    return (
      <span className="row-detail is-accent">
        <span className="truncate">Trabajando para {servingFor}</span>
      </span>
    );
  }
  // Un diálogo o permiso pendiente se muestra antes: es lo que traba la cola.
  const isBlockedByYou = status === "waiting" || (status === "attention" && reason);
  if (queuedFrom && status !== "working" && !isBlockedByYou) {
    return (
      <span className="row-detail is-accent">
        <span className="truncate">Pedido en cola de {queuedFrom}</span>
      </span>
    );
  }
  if (status === "working") return <WorkingDetail project={project} />;
  if (status === "waiting") {
    return (
      <span className="row-detail is-accent" title={reason}>
        <span className="truncate">{waitingLabel(reason)}</span>
      </span>
    );
  }
  if (status === "attention") {
    return (
      <span className="row-detail is-accent" title={reason}>
        <span className="truncate">
          {reason ? shortReason(reason) : "Terminó · te espera"}
        </span>
      </span>
    );
  }
  const t = repos ? totals(repos) : null;
  const branch =
    repos?.length === 1
      ? repos[0].branch.head
      : repos && repos.length > 1
        ? `${repos.length} repos`
        : null;
  const parts: React.ReactNode[] = [];
  // La rama de un bot no dice nada (siempre es la de su carpeta).
  if (branch && !project.bot)
    parts.push(
      <span key="b" className="mono truncate" title={branch}>
        {branch}
      </span>,
    );
  if (t && t.files > 0) {
    parts.push(
      <span key="c" className="tabular row-acc" title={`${t.files} ${t.files === 1 ? "cambio" : "cambios"} sin commitear`}>
        <FileDiff size={11} strokeWidth={1.75} aria-hidden />
        {t.files}
      </span>,
    );
  }
  if (pr?.state === "OPEN")
    parts.push(
      <span key="pr" className="tabular row-acc" title={`PR #${pr.number} abierto`}>
        <GitPullRequest size={11} strokeWidth={1.75} aria-hidden />
        {pr.number}
      </span>,
    );
  if (firstPort)
    parts.push(
      <span key="port" className="mono row-port">
        :{firstPort}
      </span>,
    );
  // Un bot sin pedido: disponible solo con señal de Claude (hooks o statusline). Sin señal no
  // se sabe si arranca, se cerró o corre con el puente apagado: se dice eso, no "Arrancando…".
  if (project.bot) parts.unshift(<span key="free">{isLive ? "Libre" : "Sin señal de Claude"}</span>);
  if (lastTurn)
    parts.push(
      <span key="t" className="tabular" title={`Claude terminó ${relativeTime(lastTurn)}`}>
        {shortAgo(lastTurn)}
      </span>,
    );
  if (parts.length === 0)
    return (
      <span className="row-detail">
        {repos?.length === 0 && !project.bot ? "sin git" : " "}
      </span>
    );
  return (
    <span className="row-detail">
      {parts.map((part, i) => (
        <span key={i} className="row-detail-part">
          {part}
        </span>
      ))}
    </span>
  );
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
  const shortcut = index < 9 ? `⌘${index + 1}` : undefined;
  return (
    <li className={children ? "has-menu" : undefined} onContextMenu={onContextMenu}>
      <button
        type="button"
        className={`project-row ${isActive ? "is-active" : ""}`}
        onClick={() => activate(project.name)}
        aria-current={isActive ? "page" : undefined}
        title={shortcut ? `${project.path}  ·  ${shortcut}` : project.path}
      >
        <ProjectDot project={project} />
        <span className="row-text">
          <span className="row-name truncate">{project.name}</span>
          <RowDetail project={project} />
        </span>
        <span className="row-meta">
          <RowStatus project={project} />
        </span>
      </button>
      {children}
    </li>
  );
}
