import type { Config, Project } from "../api";
import { useJig } from "../store";
import { Logo } from "./Logo";

/** Colores de Warp (nombres) → paleta del tema de la terminal. */
const COLORS: Record<string, string> = {
  red: "#F85149",
  green: "#3FB950",
  yellow: "#E3B341",
  blue: "#58A6FF",
  magenta: "#A57CF5",
  cyan: "#56D4DD",
  white: "#EDEDED",
};

export const colorOf = (name?: string): string => (name && COLORS[name]) || name || "#8A8A93";

function Tab({ project, groupColor }: { project: Project; groupColor?: string }) {
  const isActive = useJig((s) => s.activeProject === project.name);
  const activate = useJig((s) => s.activate);
  return (
    <button
      className={`tab ${isActive ? "tab-active" : ""}`}
      onClick={() => activate(project.name)}
      title={project.path}
    >
      <span className="tab-dot" style={{ background: colorOf(project.color ?? groupColor) }} />
      <span className="tab-name">{project.name}</span>
    </button>
  );
}

export function Sidebar({ config }: { config: Config }) {
  const collapsed = useJig((s) => s.collapsedGroups);
  const toggleGroup = useJig((s) => s.toggleGroup);
  const loose = config.projects.filter((p) => !p.group);
  return (
    <nav className="sidebar">
      <Logo />
      {config.groups.map((group) => {
        const isCollapsed = collapsed.includes(group.name);
        return (
          <div className="group" key={group.name}>
            <button className="group-header" onClick={() => toggleGroup(group.name)}>
              <span style={{ color: colorOf(group.color) }}>{isCollapsed ? "▸" : "▾"}</span>
              {group.name}
            </button>
            {!isCollapsed &&
              config.projects
                .filter((p) => p.group === group.name)
                .map((p) => <Tab key={p.name} project={p} groupColor={group.color} />)}
          </div>
        );
      })}
      {loose.length > 0 && (
        <div className="group">
          {loose.map((p) => (
            <Tab key={p.name} project={p} />
          ))}
        </div>
      )}
    </nav>
  );
}
