import { ChevronRight, PanelLeftClose, Search, Settings } from "lucide-react";

import type { Config, Project } from "../api";
import { useAgent } from "../agent";
import { useGit } from "../gitStore";
import { colorOf } from "../lib/colors";
import { totals } from "../lib/gitStatus";
import { useJig } from "../store";
import { IconButton, Kbd, Spinner } from "../ui/primitives";
import { ProfileButton } from "./ProfileButton";
import "./Sidebar.css";

function ChangeCount({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const count = repos ? totals(repos).files : 0;
  if (count === 0) return null;
  return (
    <span className="row-count tabular" aria-label={`${count} archivos cambiados`}>
      {count}
    </span>
  );
}

function AgentIndicator({ project }: { project: Project }) {
  const status = useAgent((s) => s.status[project.name] ?? "idle");
  if (status === "working") return <Spinner size={11} />;
  if (status === "attention")
    return <span className="attention-dot" role="status" aria-label="Claude terminó y te espera" />;
  return null;
}

interface ProjectRowProps {
  project: Project;
  index: number;
  groupColor?: string;
}

function ProjectRow({ project, index, groupColor }: ProjectRowProps) {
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
        <span className="row-dot" style={{ background: colorOf(project.color ?? groupColor) }} />
        <span className="row-name truncate">{project.name}</span>
        <span className="row-meta">
          <AgentIndicator project={project} />
          <ChangeCount project={project} />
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
                    <ProjectRow key={p.name} project={p} index={indexOf(p)} groupColor={group.color} />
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
        <IconButton
          icon={Settings}
          label="Ajustes"
          shortcut="⌘,"
          onClick={() => useJig.getState().openSettings()}
        />
      </footer>
    </aside>
  );
}
