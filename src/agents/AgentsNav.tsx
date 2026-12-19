import { Activity } from "lucide-react";

import type { Project } from "../api";
import { useAgent } from "../agent";
import { isBlocked, STATE_LABEL, useAgentStates, type AgentState } from "../agentState";
import { needText } from "../lib/activity";
import { useJig } from "../store";
import { StateGlyph } from "../ui/StateGlyph";

/** «Agentes» en la nav: cuántos te frenan (proyectos y bots) y, debajo, cuáles y qué quieren. */
export function AgentsNav({ projects }: { projects: Project[] }) {
  const isActive = useJig((s) => s.route === "agents");
  const openView = useJig((s) => s.openView);
  const stateOf = useAgentStates();
  const blocked = projects.filter((p) => isBlocked(stateOf(p.name)));
  return (
    <section aria-label="Agentes">
      <button
        type="button"
        className={`view-nav-item ${isActive ? "is-active" : ""}`}
        onClick={() => openView("agents")}
        aria-current={isActive ? "page" : undefined}
      >
        <Activity size={15} strokeWidth={1.75} aria-hidden />
        <span>Agentes</span>
        {blocked.length > 0 && (
          <span className="view-nav-badge is-attention tabular" title={blocked.length === 1 ? "1 te espera" : `${blocked.length} te esperan`}>
            {blocked.length}
          </span>
        )}
      </button>
      {blocked.length > 0 && (
        <ul className="project-list agents-inbox">
          {blocked.map((p) => (
            <InboxRow key={p.name} project={p} state={stateOf(p.name)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Uno que te espera: el glifo va primero porque acá lo que importa es qué quiere. */
function InboxRow({ project, state }: { project: Project; state: AgentState }) {
  const activate = useJig((s) => s.activate);
  const reason = useAgent((s) => s.reason[project.name]);
  return (
    <li>
      <button
        type="button"
        className="project-row"
        onClick={() => activate(project.name)}
        title={`${STATE_LABEL[state]}${reason ? ` · ${reason}` : ""}`}
      >
        <span className="row-icon is-dot">
          <StateGlyph state={state} />
        </span>
        <span className="row-name truncate">{project.name}</span>
        <span className="inbox-need truncate">{needText(reason)}</span>
      </button>
    </li>
  );
}
