import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleDashed,
  CircleX,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  MessagesSquare,
  ArchiveRestore,
  PanelLeftOpen,
  PanelRight,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { openLink } from "../lib/openLink";

import type { Project, RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { PR_PENDING_TTL_MS, PR_TTL_MS, useGithub } from "../github";
import { guardRestart } from "../lib/guardRestart";
import { useVisiblePoll } from "../lib/useVisiblePoll";
import { relativeTime } from "../lib/time";
import { totals } from "../lib/gitStatus";
import { tildify } from "../lib/paths";
import { useProfile } from "../profile";
import { useJig } from "../store";
import { IconButton } from "../ui/primitives";
import { ProjectDot } from "../sidebar/ProjectRow";
import { BranchPicker } from "./BranchPicker";
import { CheckpointPicker } from "./CheckpointPicker";
import { ClaudeMeter, PortsPill } from "./HeaderIndicators";
import { SessionPicker } from "./SessionPicker";

function BranchInfo({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  if (!repos || repos.length === 0) return null;
  // Varios repos (acme): se muestra la cantidad; el detalle está en Cambios.
  if (repos.length > 1) {
    const ahead = repos.reduce((n, r) => n + r.branch.ahead, 0);
    const detail = repos.map((r) => {
      const name = r.root.split("/").pop();
      const up = r.branch.ahead > 0 ? ` ↑${r.branch.ahead}${r.branch.ahead_base ? ` sobre ${r.branch.ahead_base} (sin publicar)` : ""}` : "";
      return `${name}: ${r.branch.head ?? "HEAD separado"}${up}`;
    });
    return (
      <span className="header-pill" title={detail.join("\n")}>
        <GitBranch size={13} strokeWidth={1.75} aria-hidden />
        {repos.length} repos
        {ahead > 0 && (
          <span className="ab" aria-label={`${ahead} commits sin subir entre todos los repos`}>
            <ArrowUp size={11} strokeWidth={2} aria-hidden />
            {ahead}
          </span>
        )}
      </span>
    );
  }
  return <SingleRepoBranch project={project} repo={repos[0]} />;
}

function SingleRepoBranch({ project, repo }: { project: Project; repo: RepoChanges }) {
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { branch } = repo;
  return (
    <span className="branch-anchor is-branch">
      <button
        type="button"
        className="header-pill"
        title={`${branch.upstream ? `Sigue a ${branch.upstream}` : branch.ahead_base ? `Rama sin publicar: ${branch.ahead} commits sobre ${branch.ahead_base}` : "Sin upstream"} — clic para cambiar de rama`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
      <GitBranch size={13} strokeWidth={1.75} aria-hidden />
      <span className="mono truncate">{branch.head ?? "HEAD separado"}</span>
      {branch.ahead > 0 && (
        <span className="ab" aria-label={branch.ahead_base ? `${branch.ahead} commits sobre ${branch.ahead_base}, rama sin publicar` : `${branch.ahead} commits sin subir`}>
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
      </button>
      {isOpen && <BranchPicker project={project} repoRoot={repo.root} onClose={close} />}
    </span>
  );
}

const CHECKS = {
  passing: { icon: CircleCheck, label: "Checks en verde", className: "is-ok" },
  failing: { icon: CircleX, label: "Algún check falló", className: "is-bad" },
  pending: { icon: CircleDashed, label: "Checks corriendo", className: "is-pending" },
} as const;

const REVIEW: Record<string, string> = {
  APPROVED: "aprobado",
  CHANGES_REQUESTED: "piden cambios",
  REVIEW_REQUIRED: "falta review",
};

/** PR de la rama actual (vía `gh`): número, checks y review; clic lo abre en GitHub. */
function PullRequestPill({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const entry = useGithub((s) => s.prs[project.name]);
  const loadPr = useGithub((s) => s.loadPr);
  const repo = repos?.length === 1 ? repos[0] : null;
  const branch = repo?.branch.head;

  const pr = entry?.pr;
  // Checks corriendo: cada 30 s; si no, cada 90 s. Solo con el encabezado a la vista.
  const ttlMs = pr?.checks === "pending" ? PR_PENDING_TTL_MS : PR_TTL_MS;
  const load = () => {
    if (repo && branch) loadPr(project.name, repo.root, branch, [], ttlMs);
  };
  // `branch` en las deps: un checkout busca el PR de la rama nueva.
  useEffect(load, [project.name, repo?.root, branch, loadPr]);
  useVisiblePoll(Boolean(repo && branch), ttlMs, ".project-header", load);

  if (!repo || !pr) return null;
  const Icon = pr.state === "MERGED" ? GitMerge : pr.is_draft ? GitPullRequestDraft : GitPullRequest;
  const check = pr.checks === "none" ? null : CHECKS[pr.checks];
  const review = REVIEW[pr.review];
  // gh falló: lo que se ve es el último dato bueno, y se dice.
  const stale = entry.error
    ? `No pude actualizar el PR${entry.okAt ? ` (dato de ${relativeTime(entry.okAt)})` : ""}: ${entry.error}`
    : null;
  return (
    <button
      type="button"
      className={`header-pill pr-pill state-${pr.state.toLowerCase()}${stale ? " is-stale" : ""}`}
      title={stale ?? `${pr.title}${check ? ` · ${check.label}` : ""}${review ? ` · ${review}` : ""} — abrir en GitHub`}
      onClick={() => openLink(pr.url)}
    >
      <Icon size={13} strokeWidth={1.75} aria-hidden />
      <span className="tabular">#{pr.number}</span>
      {check && <check.icon size={13} strokeWidth={2} className={check.className} aria-label={check.label} />}
      {review && <span className="pr-review">{review}</span>}
      {stale && <TriangleAlert size={12} strokeWidth={2} className="is-pending" aria-label="Sin actualizar" />}
    </button>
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

function SessionsButton({ project }: { project: Project }) {
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  return (
    <span className="branch-anchor">
      <IconButton
        icon={MessagesSquare}
        label="Conversaciones de Claude"
        isActive={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      />
      {isOpen && <SessionPicker project={project} onClose={close} />}
    </span>
  );
}

function CheckpointsButton({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const [isOpen, setIsOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const close = useCallback(() => setIsOpen(false), []);
  // Varios repos (billing: monorepo + backend + frontend): se elige cuál; por defecto el que tiene cambios.
  const repo = repos?.find((r) => r.root === chosen) ?? repos?.find((r) => r.files.length > 0) ?? repos?.[0];
  if (!repo || !repos) return null;
  return (
    <span className="branch-anchor">
      <IconButton
        icon={ArchiveRestore}
        label="Checkpoints (volver a antes de un turno de Claude)"
        isActive={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      />
      {isOpen && (
        <CheckpointPicker
          key={repo.root}
          project={project}
          repoRoot={repo.root}
          repos={repos.map((r) => r.root)}
          onChooseRepo={setChosen}
          onClose={close}
        />
      )}
    </span>
  );
}

export function ProjectHeader({ project }: { project: Project; groupColor?: string }) {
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
      <ProjectDot project={project} />
      <div className="header-title" data-tauri-drag-region>
        <h1 className="truncate">{project.name}</h1>
        <span className="header-path mono truncate" title={project.path}>
          {tildify(project.path, home)}
        </span>
      </div>
      <BranchInfo project={project} />
      <PullRequestPill project={project} />
      <DiffTotals project={project} />
      <PortsPill project={project} />
      <ClaudeMeter project={project} />
      <div className="header-actions">
        <SessionsButton project={project} />
        <CheckpointsButton project={project} />
        <IconButton
          icon={FolderOpen}
          label="Mostrar en Finder"
          onClick={() => void revealItemInDir(project.path).catch(console.error)}
        />
        <IconButton
          icon={RotateCw}
          label="Relanzar las terminales"
          onClick={() => guardRestart(project.name, () => restartProject(project.name))}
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
