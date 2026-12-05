import type { Project } from "../api";
import { useJig } from "../store";
import { TerminalPane } from "./TerminalPane";

const DEFAULT_COMMAND = "claude";

interface ProjectTerminalsProps {
  project: Project;
  isActive: boolean;
}

/** Terminal principal + extras (ej. ERP Factory) apiladas en columna. */
function ProjectTerminals({ project, isActive }: ProjectTerminalsProps) {
  return (
    <div className="project-terms" style={{ display: isActive ? "flex" : "none" }}>
      <div className="pane pane-main">
        <TerminalPane
          cwd={project.path}
          startup={project.command ?? DEFAULT_COMMAND}
          isVisible={isActive}
        />
      </div>
      {(project.extra_panes ?? []).map((command) => (
        <div className="pane pane-extra" key={command}>
          <div className="pane-label">{command}</div>
          <TerminalPane cwd={project.path} startup={command} isVisible={isActive} />
        </div>
      ))}
    </div>
  );
}

/**
 * Arranque perezoso: una pestaña levanta sus PTYs la primera vez que se activa
 * y después queda montada (oculta) para no perder el scrollback.
 */
export function TerminalStack({ projects }: { projects: Project[] }) {
  const activeProject = useJig((s) => s.activeProject);
  const started = useJig((s) => s.started);
  return (
    <section className="terminals">
      {projects
        .filter((p) => started.includes(p.name))
        .map((p) => (
          <ProjectTerminals key={p.name} project={p} isActive={p.name === activeProject} />
        ))}
    </section>
  );
}
