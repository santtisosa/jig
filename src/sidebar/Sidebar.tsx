import {
  ChevronRight,
  PanelLeftClose,
  Search,
  Sparkles,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import type { KeyboardEvent } from "react";

import type { Config, Project } from "../api";
import { useJig, type Route } from "../store";
import { IconButton, Kbd } from "../ui/primitives";
import { REVIEW_STATUSES, useHarness } from "../harness/store";
import { ProfileButton } from "./ProfileButton";
import { ProjectRow } from "./ProjectRow";
import { BotsNav } from "../bots/BotsNav";
import { AgentsNav } from "../agents/AgentsNav";
import "./Sidebar.css";

/** Vistas de toda la app: en qué está cada agente, el harness y tu Claude. */
function ViewNav({ projects, indexOf }: { projects: Project[]; indexOf: (p: Project) => number }) {
  const route = useJig((s) => s.route);
  const openView = useJig((s) => s.openView);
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
      <AgentsNav projects={projects} indexOf={indexOf} />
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

/** Clave de «Otros» en collapsedGroups; no choca con un grupo real con ese nombre. */
const LOOSE_GROUP = "__otros__";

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

/** Filas que se recorren con ↑↓ (vistas, bots y proyectos), en el orden en que se ven. */
const ROW_SELECTOR = ".view-nav-item, .project-row";

/** Con el foco en una fila: ↑↓ pasa a la anterior/siguiente (↵ ya la abre, es un botón). */
function moveRowFocus(e: KeyboardEvent<HTMLElement>): void {
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.metaKey || e.altKey || e.ctrlKey) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(ROW_SELECTOR)];
  const at = rows.indexOf(e.target as HTMLElement);
  if (at === -1) return;
  e.preventDefault();
  rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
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
    <aside className="sidebar" style={{ width }} onKeyDown={moveRowFocus}>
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

      <ViewNav projects={config.projects.filter((p) => !p.bot)} indexOf={indexOf} />
      {bots.length > 0 && <BotsNav bots={bots} indexOf={indexOf} />}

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
        </LayoutGroup>
      </motion.nav>

      <footer className="sidebar-footer">
        <ProfileButton />
      </footer>
    </aside>
  );
}
