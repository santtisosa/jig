import { useEffect, useState } from "react";
import { CircleCheck, FolderGit2, GitBranch, GitCompareArrows, Minus, Plus, SquarePen, Undo2 } from "lucide-react";

import { errorText, gitDiscard, gitStage, gitUnstage, type FileChange, type Project, type RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { FileIcon } from "../lib/fileIcons";
import { kindOf, totals } from "../lib/gitStatus";
import { basename, dirname, relative } from "../lib/paths";
import { CommitBox } from "../scm/CommitBox";
import { tabsOf, useJig } from "../store";
import { EmptyState, StatusLetter } from "../ui/primitives";
import { toast } from "../ui/toast";

/** Ventana para confirmar "descartar" con un segundo clic (sin modal). */
const CONFIRM_MS = 3000;

function LineStats({ change }: { change: FileChange }) {
  if (change.added === null && change.removed === null) {
    return <span className="line-stats is-binary">bin</span>;
  }
  return (
    <span className="line-stats mono tabular">
      {(change.added ?? 0) > 0 && <span className="plus">+{change.added}</span>}
      {(change.removed ?? 0) > 0 && <span className="minus">−{change.removed}</span>}
    </span>
  );
}

interface RowProps {
  project: Project;
  repo: RepoChanges;
  change: FileChange;
  isStagedGroup: boolean;
}

function ChangeRow({ project, repo, change, isStagedGroup }: RowProps) {
  const isSelected = useJig((s) => tabsOf(s, project.name).active === change.path);
  const openTab = useJig((s) => s.openTab);
  const refresh = useGit((s) => s.refresh);
  const [isConfirming, setIsConfirming] = useState(false);
  const kind = kindOf(change.status);
  const dir = dirname(change.rel);
  const name = basename(change.rel);

  useEffect(() => {
    if (!isConfirming) return;
    const timer = setTimeout(() => setIsConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [isConfirming]);

  const act = (work: Promise<void>, failure: string) =>
    work.catch((e: unknown) => toast.error(failure, errorText(e))).finally(() => refresh(project));

  const discard = () => {
    if (!isConfirming) return setIsConfirming(true);
    setIsConfirming(false);
    void act(gitDiscard(repo.root, [change.path]), `No se pudo descartar ${name}`);
  };

  return (
    <div className={`row change-row ${isSelected ? "is-selected" : ""}`}>
      <button
        type="button"
        className="row-main"
        onClick={() => openTab(project.name, { path: change.path, mode: "diff" })}
        title={`${change.rel} — ver cambios`}
      >
        <FileIcon name={change.rel} />
        <span className={`row-label truncate ${kind === "deleted" ? "is-deleted" : ""}`}>
          <span className={`file-name st-${kind}`}>{name}</span>
          {dir && <span className="file-dir">{dir}</span>}
        </span>
        <LineStats change={change} />
        <StatusLetter kind={kind} />
      </button>
      <span className={`row-actions ${isConfirming ? "is-confirming" : ""}`}>
        {kind !== "deleted" && (
          <button
            type="button"
            className="row-action"
            aria-label={`Editar ${name}`}
            title="Editar"
            onClick={() => openTab(project.name, { path: change.path, mode: "edit" })}
          >
            <SquarePen size={13} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {!isStagedGroup && (
          <button
            type="button"
            className={`row-action ${isConfirming ? "is-danger" : ""}`}
            aria-label={isConfirming ? `Confirmar: descartar ${name}` : `Descartar cambios de ${name}`}
            title={isConfirming ? "Clic de nuevo para descartar (no se puede deshacer)" : "Descartar cambios"}
            onClick={discard}
          >
            <Undo2 size={13} strokeWidth={1.75} aria-hidden />
            {isConfirming && <span className="confirm-label">¿Descartar?</span>}
          </button>
        )}
        <button
          type="button"
          className="row-action"
          aria-label={isStagedGroup ? `Sacar ${name} del stage` : `Stagear ${name}`}
          title={isStagedGroup ? "Sacar del stage" : "Agregar al stage"}
          onClick={() =>
            void (isStagedGroup
              ? act(gitUnstage(repo.root, [change.path]), `No se pudo sacar ${name} del stage`)
              : act(gitStage(repo.root, [change.path]), `No se pudo stagear ${name}`))
          }
        >
          {isStagedGroup ? <Minus size={13} strokeWidth={2} aria-hidden /> : <Plus size={13} strokeWidth={2} aria-hidden />}
        </button>
      </span>
    </div>
  );
}

interface FileGroupProps {
  project: Project;
  repo: RepoChanges;
  files: FileChange[];
  isStaged: boolean;
}

function FileGroup({ project, repo, files, isStaged }: FileGroupProps) {
  const refresh = useGit((s) => s.refresh);
  if (files.length === 0) return null;
  const paths = files.map((f) => f.path);
  const toggleAll = () =>
    void (isStaged ? gitUnstage(repo.root, paths) : gitStage(repo.root, paths))
      .catch((e: unknown) => toast.error("No se pudo actualizar el stage", errorText(e)))
      .finally(() => refresh(project));
  return (
    <div className="file-group">
      <div className="group-label">
        <span>{isStaged ? "En stage" : "Cambios"}</span>
        <span className="tabular">{files.length}</span>
        <button type="button" className="group-label-action" onClick={toggleAll}>
          {isStaged ? "Sacar todo" : "Stagear todo"}
        </button>
      </div>
      <div role="list">
        {files.map((f) => (
          <ChangeRow key={`${isStaged}:${f.path}`} project={project} repo={repo} change={f} isStagedGroup={isStaged} />
        ))}
      </div>
    </div>
  );
}

function RepoSection({ project, repo, isOnly }: { project: Project; repo: RepoChanges; isOnly: boolean }) {
  const t = totals([repo]);
  const name = repo.root === project.path ? project.name : relative(repo.root, project.path) || basename(repo.root);
  // Un archivo con partes en stage y partes sin stagear aparece en los dos grupos (como en VS Code).
  const staged = repo.files.filter((f) => f.is_staged);
  const unstaged = repo.files.filter((f) => f.is_unstaged || !f.is_staged);
  return (
    <section className="repo-section">
      {!isOnly && (
        <header className="repo-header">
          <FolderGit2 size={14} strokeWidth={1.75} aria-hidden />
          <span className="repo-name truncate">{name}</span>
          <span className="repo-branch mono truncate">
            <GitBranch size={11} strokeWidth={2} aria-hidden />
            {repo.branch.head ?? "HEAD separado"}
          </span>
          <span className="repo-count tabular">{t.files || ""}</span>
        </header>
      )}
      <CommitBox project={project} repo={repo} />
      <FileGroup project={project} repo={repo} files={staged} isStaged />
      <FileGroup project={project} repo={repo} files={unstaged} isStaged={false} />
    </section>
  );
}

export function ChangesView({ project }: { project: Project }) {
  const state = useGit((s) => s.byProject[project.name]);
  const refresh = useGit((s) => s.refresh);
  useEffect(() => {
    if (!state) refresh(project);
  }, [state, project, refresh]);

  if (!state) return null;
  if (state.error) {
    return (
      <EmptyState icon={GitCompareArrows} title="No pude leer los cambios" tone="error">
        {state.error}
      </EmptyState>
    );
  }
  const repos = state.repos ?? [];
  if (repos.length === 0) {
    return (
      <EmptyState icon={GitCompareArrows} title="Este proyecto no usa git">
        Los cambios aparecen acá cuando la carpeta (o alguna de sus subcarpetas) es un repositorio.
        Mientras tanto, usá Archivos.
      </EmptyState>
    );
  }
  const t = totals(repos);
  // Con muchos repos (Entraste UY) solo se listan los que tienen cambios o commits sin subir.
  const active = repos.filter((r) => r.files.length > 0 || r.branch.ahead > 0);
  const clean = repos.length - active.length;
  if (active.length === 0) {
    return (
      <EmptyState icon={CircleCheck} title="Todo limpio">
        No hay cambios sin commitear. Cuando Claude toque un archivo, aparece acá al instante.
      </EmptyState>
    );
  }
  return (
    <div className="changes">
      <div className="changes-summary">
        <span>
          {t.files} {t.files === 1 ? "archivo" : "archivos"}
        </span>
        <span className="mono tabular">
          <span className="plus">+{t.added}</span> <span className="minus">−{t.removed}</span>
        </span>
      </div>
      {active.map((repo) => (
        <RepoSection key={repo.root} project={project} repo={repo} isOnly={repos.length === 1} />
      ))}
      {clean > 0 && (
        <p className="repo-clean">
          {clean} {clean === 1 ? "repo más, sin cambios" : "repos más, sin cambios"}
        </p>
      )}
    </div>
  );
}
