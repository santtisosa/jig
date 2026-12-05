import { ArrowDown, ArrowUp, FolderOpen, GitBranch, PanelLeftOpen, PanelRight, RotateCw } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import type { Project } from "../api";
import { useGit } from "../gitStore";
import { colorOf } from "../lib/colors";
import { totals } from "../lib/gitStatus";
import { tildify } from "../lib/paths";
import { useProfile } from "../profile";
import { useJig } from "../store";
import { IconButton } from "../ui/primitives";

function BranchInfo({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  if (!repos || repos.length === 0) return null;
  // Varios repos (Entraste UY): se muestra la cantidad; el detalle está en Cambios.
  if (repos.length > 1) {
    return (
      <span className="header-pill" title={repos.map((r) => r.branch.head ?? "HEAD separado").join(", ")}>
        <GitBranch size={13} strokeWidth={1.75} aria-hidden />
        {repos.length} repos
      </span>
    );
  }
  const { branch } = repos[0];
  return (
    <span className="header-pill" title={branch.upstream ? `Sigue a ${branch.upstream}` : "Sin upstream"}>
      <GitBranch size={13} strokeWidth={1.75} aria-hidden />
      <span className="mono truncate">{branch.head ?? "HEAD separado"}</span>
      {branch.ahead > 0 && (
        <span className="ab" aria-label={`${branch.ahead} commits sin subir`}>
          <ArrowUp size={11} strokeWidth={2} aria-hidden />
          {branch.ahead}
        </span>
      )}
      {branch.behind > 0 && (
        <span className="ab" aria-label={`${branch.behind} commits sin bajar`}>
          <ArrowDown size={11} strokeWidth={2} aria-hidden />
          {branch.behind}
        </span>
      )}
    </span>
  );
}

function DiffTotals({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  if (!repos || repos.length === 0) return null;
  const t = totals(repos);
  if (t.files === 0) return <span className="header-clean">Sin cambios</span>;
  return (
    <span className="header-totals mono tabular" title={`${t.files} archivos cambiados`}>
      <span className="plus">+{t.added}</span>
      <span className="minus">−{t.removed}</span>
    </span>
  );
}

export function ProjectHeader({ project, groupColor }: { project: Project; groupColor?: string }) {
  const home = useProfile((s) => s.profile?.home ?? null);
  const layout = useJig((s) => s.layout);
  const setLayout = useJig((s) => s.setLayout);
  const restartProject = useJig((s) => s.restartProject);

  return (
    <header className="project-header" data-tauri-drag-region>
      {!layout.isSidebarOpen && (
        <span className="header-reopen">
          <IconButton
            icon={PanelLeftOpen}
            label="Mostrar barra lateral"
            shortcut="⌘B"
            onClick={() => setLayout({ isSidebarOpen: true })}
          />
        </span>
      )}
      <span className="header-dot" style={{ background: colorOf(project.color ?? groupColor) }} />
      <div className="header-title" data-tauri-drag-region>
        <h1 className="truncate">{project.name}</h1>
        <span className="header-path mono truncate" title={project.path}>
          {tildify(project.path, home)}
        </span>
      </div>
      <BranchInfo project={project} />
      <DiffTotals project={project} />
      <div className="header-actions">
        <IconButton
          icon={FolderOpen}
          label="Mostrar en Finder"
          onClick={() => void revealItemInDir(project.path).catch(console.error)}
        />
        <IconButton
          icon={RotateCw}
          label="Relanzar las terminales"
          onClick={() => restartProject(project.name)}
        />
        <IconButton
          icon={PanelRight}
          label={layout.isCodeOpen ? "Ocultar panel de código" : "Mostrar panel de código"}
          shortcut="⌘J"
          isActive={layout.isCodeOpen}
          onClick={() => setLayout({ isCodeOpen: !layout.isCodeOpen })}
        />
      </div>
    </header>
  );
}
