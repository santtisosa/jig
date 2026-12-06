import { ChevronRight, CircleDashed, CircleX, GitFork, PanelLeftClose, Search } from "lucide-react";

import type { Config, Project } from "../api";
import { useAgent } from "../agent";
import { useGit, useStacks } from "../gitStore";
import { portsOf, usePorts } from "../ports";
import { useGithub } from "../github";
import { colorOf } from "../lib/colors";
import { FileIcon, FolderIcon } from "../lib/fileIcons";
import { totals } from "../lib/gitStatus";
import { relativeTime } from "../lib/time";
import { useJig } from "../store";
import { IconButton, Kbd, Spinner } from "../ui/primitives";
import { ProfileButton } from "./ProfileButton";
import "./Sidebar.css";

/** Marcadores cuyo ícono es el del archivo de config: se muestra el del lenguaje. */
const LANGUAGE_ICON: Record<string, string> = {
  "Cargo.toml": "main.rs",
  "pyproject.toml": "main.py",
  "requirements.txt": "main.py",
  "build.gradle": "Main.java",
  "pom.xml": "Main.java",
  Gemfile: "main.rb",
  "pubspec.yaml": "main.dart",
};

/** Ícono del stack del proyecto (Go, React, Next, Rust…) en lugar de un punto de color. */
export function StackIcon({ project }: { project: Project }) {
  const marker = useStacks((s) => s.byPath[project.path]);
  const kind = useJig((s) => s.prefs.projectMarker);
  const groupColor = useJig((s) => s.config?.groups.find((g) => g.name === project.group)?.color);
  if (kind === "dot") {
    return (
      <span className="row-icon is-dot">
        <span className="row-dot" style={{ background: colorOf(project.color ?? groupColor) }} />
      </span>
    );
  }
  if (project.path.includes("/.jig-worktrees/")) {
    return <GitFork size={16} strokeWidth={1.75} className="row-icon is-lucide" aria-hidden />;
  }
  if (marker) {
    return (
      <span className="row-icon">
        <FileIcon name={LANGUAGE_ICON[marker] ?? marker} size={18} />
      </span>
    );
  }
  return <span className="row-icon"><FolderIcon name={project.name} isOpen={false} size={18} /></span>;
}

/** Estado de la derecha: Claude trabajando / esperándote, o CI fallando/corriendo. */
function RowStatus({ project }: { project: Project }) {
  const status = useAgent((s) => s.status[project.name] ?? "idle");
  const pr = useGithub((s) => s.prs[project.name]?.pr);
  if (status === "working") return <Spinner size={12} />;
  if (status === "attention")
    return <span className="attention-dot" role="status" aria-label="Claude terminó y te espera" />;
  if (pr?.state === "OPEN" && pr.checks === "failing")
    return <CircleX size={13} strokeWidth={2.25} className="ci-bad" aria-label={`CI fallando en #${pr.number}`} />;
  if (pr?.state === "OPEN" && pr.checks === "pending")
    return <CircleDashed size={13} strokeWidth={2.25} className="ci-pending" aria-label={`CI corriendo en #${pr.number}`} />;
  return null;
}

/** "Claude needs your permission to use Bash" → "Pide permiso: Bash". */
function shortReason(message: string): string {
  const permission = /permission to use (.+)$/i.exec(message);
  if (permission) return `Pide permiso: ${permission[1]}`;
  if (/waiting for your input/i.test(message)) return "Te está esperando";
  return message;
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
  if (status === "working") return <span className="row-detail is-accent">Claude trabajando…</span>;
  if (status === "attention") {
    return (
      <span className="row-detail is-accent" title={reason}>
        <span className="truncate">{reason ? shortReason(reason) : "Terminó · te espera"}</span>
      </span>
    );
  }
  const t = repos ? totals(repos) : null;
  const branch = repos?.length === 1 ? repos[0].branch.head : repos && repos.length > 1 ? `${repos.length} repos` : null;
  const parts: React.ReactNode[] = [];
  if (branch) parts.push(<span key="b" className="mono truncate">{branch}</span>);
  if (t && t.files > 0) {
    parts.push(
      <span key="c" className="tabular">
        {t.files} {t.files === 1 ? "cambio" : "cambios"}
      </span>,
    );
  }
  if (pr?.state === "OPEN") parts.push(<span key="pr" className="tabular">#{pr.number}</span>);
  if (firstPort) parts.push(<span key="port" className="mono row-port">:{firstPort}</span>);
  if (lastTurn) parts.push(<span key="t">{relativeTime(lastTurn)}</span>);
  if (parts.length === 0) return <span className="row-detail">{repos?.length === 0 ? "sin git" : " "}</span>;
  return (
    <span className="row-detail">
      {parts.map((part, i) => (
        <span key={i} className="row-detail-part">
          {i > 0 && <span className="row-sep" aria-hidden>·</span>}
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
  const isActive = useJig((s) => s.activeProject === project.name && s.route === "workspace");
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
        <StackIcon project={project} />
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

/** Orden visual = orden de los atajos ⌘1…⌘9. */
export function orderedProjects(config: Config): Project[] {
  const grouped = config.groups.flatMap((g) => config.projects.filter((p) => p.group === g.name));
  return [...grouped, ...config.projects.filter((p) => !p.group)];
}

export function Sidebar({ config }: { config: Config }) {
  const collapsed = useJig((s) => s.collapsedGroups);
  const toggleGroup = useJig((s) => s.toggleGroup);
  const openPalette = useJig((s) => s.openPalette);
  const setLayout = useJig((s) => s.setLayout);
  const width = useJig((s) => s.layout.sidebarWidth);
  const order = orderedProjects(config);
  const indexOf = (p: Project) => order.indexOf(p);
  const loose = config.projects.filter((p) => !p.group);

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

      <button type="button" className="search-trigger" onClick={() => openPalette("all")}>
        <Search size={14} strokeWidth={1.75} aria-hidden />
        <span>Buscar o ir a…</span>
        <Kbd>⌘K</Kbd>
      </button>

      <nav className="projects" aria-label="Proyectos">
        {config.groups.map((group) => {
          const isCollapsed = collapsed.includes(group.name);
          const members = config.projects.filter((p) => p.group === group.name);
          return (
            <section className="group" key={group.name}>
              <button
                type="button"
                className="group-header"
                onClick={() => toggleGroup(group.name)}
                aria-expanded={!isCollapsed}
              >
                <ChevronRight
                  size={13}
                  strokeWidth={2}
                  className={`chevron ${isCollapsed ? "" : "is-open"}`}
                  aria-hidden
                />
                <span className="truncate">{group.name}</span>
                <span className="group-count tabular">{members.length}</span>
              </button>
              {!isCollapsed && (
                <ul className="project-list">
                  {members.map((p) => (
                    <ProjectRow key={p.name} project={p} index={indexOf(p)} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        {loose.length > 0 && (
          <section className="group">
            {config.groups.length > 0 && <div className="group-header is-static">Otros</div>}
            <ul className="project-list">
              {loose.map((p) => (
                <ProjectRow key={p.name} project={p} index={indexOf(p)} />
              ))}
            </ul>
          </section>
        )}
      </nav>

      <footer className="sidebar-footer">
        <ProfileButton />
      </footer>
    </aside>
  );
}
