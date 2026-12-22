import { Activity } from "lucide-react";

import type { Project } from "../api";
import { useAgent } from "../agent";
import { isBlocked, STATE_LABEL, useAgentStates, type AgentState } from "../agentState";
import { needText } from "../lib/activity";
import { shortAgo, useNow } from "../lib/time";
import { useJig } from "../store";
import { StateGlyph } from "../ui/StateGlyph";

/** «Agentes» en la nav: cuántos te frenan (proyectos y bots) y, debajo, cuáles y qué quieren. */
export function AgentsNav({ projects }: { projects: Project[] }) {
  const isActive = useJig((s) => s.route === "agents");
  const openView = useJig((s) => s.openView);
  const stateOf = useAgentStates();
  const since = useAgent((s) => s.since);
  // El que espera hace más tiempo, primero (el mismo orden que recorre ⌘⇧J).
  const blocked = projects
    .filter((p) => isBlocked(stateOf(p.name)))
    .sort((a, b) => (since[a.name] ?? 0) - (since[b.name] ?? 0));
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
          <span className="view-nav-badge is-attention tabular" title={`${blocked.length === 1 ? "1 te espera" : `${blocked.length} te esperan`}  ·  ⌘⇧J va al próximo`}>
            {blocked.length}
          </span>
        )}
      </button>
      {/* Con la vista abierta ya están ahí, con más detalle: repetirlos acá no suma. */}
      {blocked.length > 0 && !isActive && (
        <ul className="project-list agents-inbox">
          {blocked.map((p) => (
            <InboxRow key={p.name} project={p} state={stateOf(p.name)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** La espera se muestra en minutos: alcanza con mirar el reloj cada tanto. */
const WAIT_TICK_MS = 15_000;

/** Uno que te espera: quién, hace cuánto y, abajo, qué quiere (entero, sin abrir su terminal). */
function InboxRow({ project, state }: { project: Project; state: AgentState }) {
  const activate = useJig((s) => s.activate);
  const reason = useAgent((s) => s.reason[project.name]);
  const since = useAgent((s) => s.since[project.name]);
  const now = useNow(WAIT_TICK_MS);
  return (
    <li>
      <button
        type="button"
        className="project-row inbox-row"
        onClick={() => activate(project.name)}
        title={`${STATE_LABEL[state]} · ${needText(reason)}`}
      >
        <span className="row-icon is-dot">
          <StateGlyph state={state} />
        </span>
        <span className="inbox-text">
          <span className="inbox-who">
            <span className="row-name truncate">{project.name}</span>
            {since && <span className="inbox-since tabular">{shortAgo(since, now)}</span>}
          </span>
          <span className="inbox-need truncate">{needText(reason)}</span>
        </span>
      </button>
    </li>
  );
}
