import { useEffect } from "react";
import { CircleCheck, FolderGit2, GitBranch, GitCompareArrows, SquarePen } from "lucide-react";

import type { FileChange, Project, RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { FileIcon } from "../lib/fileIcons";
import { kindOf, totals } from "../lib/gitStatus";
import { basename, dirname, relative } from "../lib/paths";
import { tabsOf, useJig } from "../store";
import { EmptyState, StatusLetter } from "../ui/primitives";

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

function ChangeRow({ project, change }: { project: Project; change: FileChange }) {
  const isSelected = useJig((s) => tabsOf(s, project.name).active === change.path);
  const openTab = useJig((s) => s.openTab);
  const kind = kindOf(change.status);
  const dir = dirname(change.rel);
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
          <span className={`file-name st-${kind}`}>{basename(change.rel)}</span>
          {dir && <span className="file-dir">{dir}</span>}
        </span>
        <LineStats change={change} />
        <StatusLetter kind={kind} />
      </button>
      {kind !== "deleted" && (
        <button
          type="button"
          className="row-action"
          aria-label={`Editar ${basename(change.rel)}`}
          title="Editar"
          onClick={() => openTab(project.name, { path: change.path, mode: "edit" })}
        >
          <SquarePen size={13} strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </div>
  );
}

function RepoSection({ project, repo, isOnly }: { project: Project; repo: RepoChanges; isOnly: boolean }) {
  const t = totals([repo]);
  const name = repo.root === project.path ? project.name : relative(repo.root, project.path) || basename(repo.root);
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
      <div role="list">
        {repo.files.map((f) => (
          <ChangeRow key={f.path} project={project} change={f} />
        ))}
      </div>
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
  // Con muchos repos (Entraste UY) solo se listan los que tienen cambios.
  const dirty = repos.filter((r) => r.files.length > 0);
  const clean = repos.length - dirty.length;
  if (t.files === 0) {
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
      {dirty.map((repo) => (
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
