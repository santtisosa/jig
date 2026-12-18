import { AnimatePresence, motion } from "motion/react";
import { Activity, ChevronRight } from "lucide-react";

import type { Project } from "../api";
import { useAgent, type AgentStatus } from "../agent";
import { ProjectRow } from "../sidebar/ProjectRow";
import { useJig } from "../store";

/** Clave de «Agentes» en collapsedGroups; no choca con un grupo real con ese nombre. */
const AGENTS_GROUP = "__agentes__";

/** Orden de la lista: primero los que te esperan, después los que trabajan. */
const RANK: Record<AgentStatus, number> = { waiting: 0, attention: 1, working: 2, idle: 3 };

/** «Agentes» en la nav de vistas: abre la página y se despliega con los agentes activos y qué hace cada uno. */
export function AgentsNav({ projects, indexOf }: { projects: Project[]; indexOf: (p: Project) => number }) {
  const isActive = useJig((s) => s.route === "agents");
  const openView = useJig((s) => s.openView);
  const isCollapsed = useJig((s) => s.collapsedGroups.includes(AGENTS_GROUP));
  const toggleGroup = useJig((s) => s.toggleGroup);
  const statuses = useAgent((s) => s.status);
  const statusOf = (p: Project): AgentStatus => statuses[p.name] ?? "idle";
  const active = projects
    .filter((p) => statusOf(p) !== "idle")
    .sort((a, b) => RANK[statusOf(a)] - RANK[statusOf(b)]);
  const working = active.filter((p) => statusOf(p) === "working").length;
  const waiting = active.length - working;

  return (
    <section className="bots-nav" aria-label="Agentes">
      <div className={`view-nav-item bots-nav-head ${isActive ? "is-active" : ""}`}>
        <button
          type="button"
          className="bots-nav-open"
          onClick={() => openView("agents")}
          aria-current={isActive ? "page" : undefined}
        >
          <Activity size={15} strokeWidth={1.75} aria-hidden />
          <span>Agentes</span>
        </button>
        {waiting > 0 && (
          <span className="view-nav-badge is-attention tabular" title="Te esperan">
            {waiting}
          </span>
        )}
        {working > 0 && (
          <span className="view-nav-badge tabular" title="Trabajando">
            {working}
          </span>
        )}
        <button
          type="button"
          className="bots-nav-toggle"
          onClick={() => toggleGroup(AGENTS_GROUP)}
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? "Mostrar agentes activos" : "Ocultar agentes activos"}
        >
          <ChevronRight size={13} strokeWidth={2} className={`chevron ${isCollapsed ? "" : "is-open"}`} aria-hidden />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {!isCollapsed && active.length > 0 && (
          <motion.ul
            className="project-list bots-nav-list agents-nav-list"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
          >
            {active.map((p) => (
              <ProjectRow key={p.name} project={p} index={indexOf(p)} />
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </section>
  );
}
