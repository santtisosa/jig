import {
  Activity,
  ChevronRight,
  CircleDashed,
  CircleX,
  PanelLeftClose,
  Search,
  Sparkles,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import { useEffect } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";

import type { Config, Project } from "../api";
import { isHooked, useAgent } from "../agent";
import { useGit } from "../gitStore";
import { portsOf, usePorts } from "../ports";
import { useGithub } from "../github";
import { colorOf } from "../lib/colors";
import { totals } from "../lib/gitStatus";
import { relativeTime } from "../lib/time";
import { describeActivity, idleWorkLabel, shortReason, waitingLabel } from "../lib/activity";
import { AsciiSpinner } from "../ui/Ascii";
import { useJig, type Route } from "../store";
import { IconButton, Kbd } from "../ui/primitives";
import { REVIEW_STATUSES, useHarness } from "../harness/store";
import { ProfileButton } from "./ProfileButton";
import { useBotLogos } from "../bots";
import { usePeers } from "../peers";
import { initials } from "../profile";
import "./Sidebar.css";

/** Logo del bot (o sus iniciales si no tiene). */
function BotLogo({ name }: { name: string }) {
  const url = useBotLogos((s) => s.urls[name]);
  const load = useBotLogos((s) => s.load);
  useEffect(() => load(name), [load, name]);
  return (
    <span className="row-icon is-bot" aria-hidden>
      {url ? <img src={url} alt="" /> : initials(name)}
    </span>
  );
}

/** Punto con el color del proyecto (o el de su grupo); los bots llevan su logo. */
export function ProjectDot({ project }: { project: Project }) {
  if (project.bot) return <BotLogo name={project.name} />;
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
 * Segunda línea: lo que necesitás saber sin abrir el proyecto. Prioridad:
 * Claude trabajando/esperando → rama y cambios → hace cuánto terminó Claude.
 */
function RowDetail({ project }: { project: Project }) {
  const status = useAgent((s) => s.status[project.name] ?? "idle");
  const reason = useAgent((s) => s.reason[project.name]);
  const lastTurn = useAgent((s) => s.lastTurnEnd[project.name]);
  const firstPort = usePorts((s) => portsOf(s.all, project.path)[0]?.port);
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const pr = useGithub((s) => s.prs[project.name]?.pr);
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
  if (branch)
    parts.push(
      <span key="b" className="mono truncate">
        {branch}
      </span>,
    );
  if (t && t.files > 0) {
    parts.push(
      <span key="c" className="tabular">
        {t.files} {t.files === 1 ? "cambio" : "cambios"}
      </span>,
    );
  }
  if (pr?.state === "OPEN")
    parts.push(
      <span key="pr" className="tabular">
        #{pr.number}
      </span>,
    );
  if (firstPort)
    parts.push(
      <span key="port" className="mono row-port">
        :{firstPort}
      </span>,
    );
  if (lastTurn) parts.push(<span key="t">{relativeTime(lastTurn)}</span>);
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
          {i > 0 && (
            <span className="row-sep" aria-hidden>
              ·
            </span>
          )}
          {part}
        </span>
      ))}
    </span>
  );
}

interface ProjectRowProps {
  project: Project;
  index: number;
}

function ProjectRow({ project, index }: ProjectRowProps) {
  const isActive = useJig(
    (s) => s.activeProject === project.name && s.route === "workspace",
  );
  const activate = useJig((s) => s.activate);
  const shortcut = index < 9 ? `⌘${index + 1}` : undefined;
  return (
    <li>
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
    </li>
  );
}

/** Vistas de toda la app: en qué está cada agente, el harness y tu Claude. */
function ViewNav() {
  const route = useJig((s) => s.route);
  const openView = useJig((s) => s.openView);
  const statuses = useAgent((s) => s.status);
  const working = Object.values(statuses).filter(
    (st) => st === "working",
  ).length;
  const waiting = Object.values(statuses).filter(
    (st) => st === "attention" || st === "waiting",
  ).length;
  const harnessRunning = useHarness(
    (s) => s.runs.filter((r) => r.status === "running").length,
  );
  const harnessReview = useHarness(
    (s) => s.runs.filter((r) => REVIEW_STATUSES.includes(r.status)).length,
  );
  const items: Array<{
    id: Route;
    label: string;
    icon: LucideIcon;
    badge?: React.ReactNode;
  }> = [
    {
      id: "agents",
      label: "Agentes",
      icon: Activity,
      badge:
        waiting > 0 ? (
          <span className="view-nav-badge is-attention tabular">{waiting}</span>
        ) : working > 0 ? (
          <span className="view-nav-badge tabular">{working}</span>
        ) : undefined,
    },
    {
      id: "harness",
      label: "Harness",
      icon: Workflow,
      badge:
        harnessReview > 0 ? (
          <span
            className="view-nav-badge is-attention tabular"
            title="Para revisar"
          >
            {harnessReview}
          </span>
        ) : harnessRunning > 0 ? (
          <span className="view-nav-badge tabular" title="Trabajando">
            {harnessRunning}
          </span>
        ) : undefined,
    },
    { id: "claude", label: "Claude", icon: Sparkles },
  ];
  return (
    <nav className="view-nav" aria-label="Vistas">
      {items.map(({ id, label, icon: Icon, badge }) => (
        <button
          key={id}
          type="button"
          className={`view-nav-item ${route === id ? "is-active" : ""}`}
          aria-current={route === id ? "page" : undefined}
          onClick={() => openView(id)}
        >
          <Icon size={15} strokeWidth={1.75} aria-hidden />
          <span>{label}</span>
          {badge}
        </button>
      ))}
    </nav>
  );
}

/** Orden visual = orden de los atajos ⌘1…⌘9: grupos, «Otros» y al final los bots. */
export function orderedProjects(config: Config): Project[] {
  const projects = config.projects.filter((p) => !p.bot);
  const grouped = config.groups.flatMap((g) =>
    projects.filter((p) => p.group === g.name),
  );
  return [
    ...grouped,
    ...projects.filter((p) => !p.group),
    ...config.projects.filter((p) => p.bot),
  ];
}

/** Claves de «Otros» y «Bots» en collapsedGroups; no chocan con grupos reales con ese nombre. */
const LOOSE_GROUP = "__otros__";
const BOTS_GROUP = "__bots__";

/** Grupo desplegable de la barra lateral. */
function GroupSection({
  id,
  label,
  members,
  indexOf,
}: {
  id: string;
  label: string;
  members: Project[];
  indexOf: (p: Project) => number;
}) {
  const isCollapsed = useJig((s) => s.collapsedGroups.includes(id));
  const toggleGroup = useJig((s) => s.toggleGroup);
  return (
    <motion.section layout="position" className="group">
      <button
        type="button"
        className="group-header"
        onClick={() => toggleGroup(id)}
        aria-expanded={!isCollapsed}
      >
        <ChevronRight
          size={13}
          strokeWidth={2}
          className={`chevron ${isCollapsed ? "" : "is-open"}`}
          aria-hidden
        />
        <span className="truncate">{label}</span>
        <span className="group-count tabular">{members.length}</span>
      </button>
      <AnimatePresence initial={false}>
        {!isCollapsed && (
          <motion.ul
            className="project-list"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
          >
            {members.map((p) => (
              <ProjectRow key={p.name} project={p} index={indexOf(p)} />
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </motion.section>
  );
}

export function Sidebar({ config }: { config: Config }) {
  const openPalette = useJig((s) => s.openPalette);
  const setLayout = useJig((s) => s.setLayout);
  const width = useJig((s) => s.layout.sidebarWidth);
  const order = orderedProjects(config);
  const indexOf = (p: Project) => order.indexOf(p);
  const loose = config.projects.filter((p) => !p.group && !p.bot);
  const bots = config.projects.filter((p) => p.bot);

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-top" data-tauri-drag-region>
        <IconButton
          icon={PanelLeftClose}
          label="Ocultar barra lateral"
          shortcut="⌘B"
          onClick={() => setLayout({ isSidebarOpen: false })}
        />
      </div>

      <button
        type="button"
        className="search-trigger"
        onClick={() => openPalette("all")}
      >
        <Search size={14} strokeWidth={1.75} aria-hidden />
        <span>Buscar o ir a…</span>
        <Kbd>⌘K</Kbd>
      </button>

      <ViewNav />

      <motion.nav layoutScroll className="projects" aria-label="Proyectos">
        {/* Al plegar un grupo, los de abajo suben deslizándose (layout) en vez de saltar. */}
        <LayoutGroup>
          {config.groups.map((group) => (
            <GroupSection
              key={group.name}
              id={group.name}
              label={group.name}
              members={config.projects.filter((p) => p.group === group.name && !p.bot)}
              indexOf={indexOf}
            />
          ))}
          {loose.length > 0 &&
            (config.groups.length > 0 ? (
              <GroupSection
                id={LOOSE_GROUP}
                label="Otros"
                members={loose}
                indexOf={indexOf}
              />
            ) : (
              <motion.section layout="position" className="group">
                <ul className="project-list">
                  {loose.map((p) => (
                    <ProjectRow key={p.name} project={p} index={indexOf(p)} />
                  ))}
                </ul>
              </motion.section>
            ))}
          {bots.length > 0 && (
            <GroupSection id={BOTS_GROUP} label="Bots" members={bots} indexOf={indexOf} />
          )}
        </LayoutGroup>
      </motion.nav>

      <footer className="sidebar-footer">
        <ProfileButton />
      </footer>
    </aside>
  );
}
