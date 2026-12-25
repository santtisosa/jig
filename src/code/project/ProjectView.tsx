import { agentOf } from "../../agentKind";
import type { Project } from "../../api";
import { PortRow } from "../../workspace/HeaderIndicators";
import { portsOf, usePorts } from "../../ports";
import { CiSection } from "./CiSection";
import { DeploySection } from "./DeploySection";
import { DockerSection } from "./DockerSection";
import { DepsSection } from "./DepsSection";
import { IssuesSection } from "./IssuesSection";
import { Note, Section } from "./shared";
import { ChatsSection } from "./ChatsSection";
import "./project.css";

function PortsSection({ project }: { project: Project }) {
  const all = usePorts((s) => s.all);
  const error = usePorts((s) => s.error);
  const ports = portsOf(all, project.path);
  return (
    <Section title="Servidores locales" badge={ports.length > 0 ? <span className="pv-badge is-ok tabular">{ports.length}</span> : null}>
      {error && <Note tone="error">{error}</Note>}
      {ports.length === 0 && !error && <Note>Nada escuchando desde esta carpeta. Corré tu dev server (⌘⇧B) y aparece acá.</Note>}
      {ports.map((p) => (
        <PortRow key={`${p.pid}:${p.port}`} port={p} project={project} />
      ))}
    </Section>
  );
}

/** Todo lo de afuera del código: servidores, CI, issues, deploys y dependencias. */
export function ProjectView({ project }: { project: Project }) {
  return (
    <div className="project-view">
      {/* Son conversaciones de Claude: con Codex, retomar una abriría Claude en su terminal. */}
      {agentOf(project) === "claude" && <ChatsSection project={project} />}
      <PortsSection project={project} />
      <DockerSection project={project} />
      <CiSection project={project} />
      <IssuesSection project={project} />
      <DeploySection project={project} />
      <DepsSection project={project} />
    </div>
  );
}
