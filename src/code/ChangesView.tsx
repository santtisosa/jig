import { useEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, CircleAlert, CircleCheck, FolderGit2, GitBranch, GitCompareArrows, Minus, Plus, SquarePen, Undo2 } from "lucide-react";

import { errorText, gitDiscard, gitStage, gitUnstage, type FileChange, type Project, type RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { FileIcon } from "../lib/fileIcons";
import { kindOf, pickCommitRepo, totals } from "../lib/gitStatus";
import { basename, dirname, relative } from "../lib/paths";
import { CommitBox } from "../scm/CommitBox";
import { tabsOf, useJig } from "../store";
import { EmptyState, StatusLetter } from "../ui/primitives";
import { SectionTitle } from "../ui/SectionTitle";
import { toast } from "../ui/toast";
import { isViewed, sideOf, stagedOf, unstagedOf, useViewed } from "./viewed";

/** Ventana para confirmar "descartar" con un segundo clic (sin modal). */
const CONFIRM_MS = 3000;

/** Las líneas de este grupo: lo que está en stage o lo que falta, no la suma de los dos. */
function LineStats({ change, isStagedGroup }: { change: FileChange; isStagedGroup: boolean }) {
  if (change.is_binary) return <span className="line-stats is-binary">binario</span>;
  const { added, removed } = isStagedGroup ? change.staged : change.unstaged;
  return (
    <span className="line-stats mono tabular">
      {(added ?? 0) > 0 && <span className="plus">+{added}</span>}
      {(removed ?? 0) > 0 && <span className="minus">−{removed}</span>}
    </span>
  );
}

/** Un renombre son dos rutas: con una sola, sacarlo del stage dejaba el borrado del otro. */
const pathsOf = (change: FileChange): string[] => (change.orig_path ? [change.path, change.orig_path] : [change.path]);

interface RowProps {
  project: Project;
  repo: RepoChanges;
  change: FileChange;
  isStagedGroup: boolean;
}

function ChangeRow({ project, repo, change, isStagedGroup }: RowProps) {
  const side = sideOf(change, isStagedGroup ? "staged" : "unstaged");
  const isSelected = useJig((s) => {
    const { tabs, active } = tabsOf(s, project.name);
    // Con el archivo en los dos grupos, la marcada es la fila cuyo diff se está viendo.
    return active === change.path && (!side || tabs.find((t) => t.path === active)?.side === side);
  });
  const isSeen = useViewed((s) => isViewed(s.seen, change));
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

  const discard = (e: MouseEvent) => {
    if (!isConfirming) return setIsConfirming(true);
    // El segundo clic de un doble clic no es una confirmación: nadie llegó a leer la pregunta.
    if (e.detail > 1) return;
    setIsConfirming(false);
    void act(gitDiscard(repo.root, [change.path]), `No se pudo descartar ${name}`);
  };

  return (
    <div className={`row change-row ${isSelected ? "is-selected" : ""} ${isSeen ? "is-seen" : ""}`}>
      <button
        type="button"
        className="row-main"
        data-change={change.path}
        onClick={() => openTab(project.name, { path: change.path, mode: "diff", side })}
        title={change.orig_path ? `${change.rel} — antes: ${relative(change.orig_path, repo.root)}` : `${change.rel} — ver cambios`}
      >
        <FileIcon name={change.rel} />
        <span className={`row-label truncate ${kind === "deleted" ? "is-deleted" : ""}`}>
          <span className={`file-name st-${kind}`}>{name}</span>
          {dir && <span className="file-dir">{dir}</span>}
        </span>
        <LineStats change={change} isStagedGroup={isStagedGroup} />
        {isSeen && <Check size={12} strokeWidth={2.5} className="seen-mark" aria-label="Visto" />}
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
            title={
              isConfirming
                ? kind === "untracked"
                  ? "Clic de nuevo para mandarlo a la Papelera"
                  : "Clic de nuevo para descartar (no se puede deshacer)"
                : "Descartar cambios"
            }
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
              ? act(gitUnstage(repo.root, pathsOf(change)), `No se pudo sacar ${name} del stage`)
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
  const paths = isStaged ? files.flatMap(pathsOf) : files.map((f) => f.path);
  const toggleAll = () =>
    void (isStaged ? gitUnstage(repo.root, paths) : gitStage(repo.root, paths))
      .catch((e: unknown) => toast.error("No se pudo actualizar el stage", errorText(e)))
      .finally(() => refresh(project));
  return (
    <div className="file-group">
      <SectionTitle
        count={files.length}
        action={
          <button type="button" className="group-label-action" onClick={toggleAll}>
            {isStaged ? "Sacar todo" : "Stagear todo"}
          </button>
        }
      >
        {isStaged ? "En stage" : "Cambios"}
      </SectionTitle>
      <div role="list">
        {files.map((f) => (
          <ChangeRow key={`${isStaged}:${f.path}`} project={project} repo={repo} change={f} isStagedGroup={isStaged} />
        ))}
      </div>
    </div>
  );
}

const repoName = (project: Project, repo: RepoChanges): string =>
  repo.root === project.path ? project.name : relative(repo.root, project.path) || basename(repo.root);

interface RepoSectionProps {
  project: Project;
  repo: RepoChanges;
  isOnly: boolean;
  /** Es el repo de la caja de commit de abajo. */
  isCommitting: boolean;
  onChoose: () => void;
}

function RepoSection({ project, repo, isOnly, isCommitting, onChoose }: RepoSectionProps) {
  const t = totals([repo]);
  const name = repoName(project, repo);
  // Un archivo con partes en stage y partes sin stagear aparece en los dos grupos (como en VS Code).
  const staged = stagedOf(repo);
  const unstaged = unstagedOf(repo);
  if (repo.error) {
    return (
      <section className="repo-section">
        <p className="changes-alert" role="alert">
          <CircleAlert size={14} strokeWidth={1.75} aria-hidden />
          <span>
            <strong>No pude leer {name}.</strong> {repo.error}
          </span>
        </p>
      </section>
    );
  }
  return (
    <section className="repo-section">
      {!isOnly && (
        <button
          type="button"
          className={`repo-header ${isCommitting ? "is-on" : ""}`}
          aria-pressed={isCommitting}
          title={isCommitting ? "El commit de abajo es de este repo" : "Commitear en este repo"}
          onClick={onChoose}
        >
          <FolderGit2 size={14} strokeWidth={1.75} aria-hidden />
          <span className="repo-name truncate">{name}</span>
          <span className="repo-branch mono truncate">
            <GitBranch size={11} strokeWidth={2} aria-hidden />
            {repo.branch.head ?? "HEAD separado"}
          </span>
          <span className="repo-count tabular">{t.files || ""}</span>
        </button>
      )}
      <FileGroup project={project} repo={repo} files={staged} isStaged />
      <FileGroup project={project} repo={repo} files={unstaged} isStaged={false} />
    </section>
  );
}

/** Con el foco en la lista: ↑↓ recorre los archivos y V marca el actual como visto y baja al siguiente. */
function onListKey(e: KeyboardEvent<HTMLElement>, files: readonly FileChange[]): void {
  if (e.metaKey || e.altKey || e.ctrlKey) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-change]")];
  const at = rows.indexOf(e.target as HTMLElement);
  const isSeenKey = e.key.toLowerCase() === "v";
  if (at === -1 || (!isSeenKey && e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
  e.preventDefault();
  if (isSeenKey) {
    const change = files.find((f) => f.path === rows[at].dataset.change);
    if (change) useViewed.getState().toggle(change);
  }
  rows[at + (e.key === "ArrowUp" ? -1 : 1)]?.focus();
}

export function ChangesView({ project }: { project: Project }) {
  const state = useGit((s) => s.byProject[project.name]);
  const refresh = useGit((s) => s.refresh);
  const seen = useViewed((s) => s.seen);
  const [chosenRepo, setChosenRepo] = useState<string | null>(null);
  useEffect(() => {
    if (!state) refresh(project);
  }, [state, project, refresh]);

  if (!state) return null;
  // Con cambios ya conocidos, un error pasajero (git ocupado) se avisa arriba y no los esconde.
  if (state.error && !state.repos) {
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
  // Con muchos repos (acme) solo se listan los que tienen cambios o commits sin subir.
  const active = repos.filter((r) => r.files.length > 0 || r.branch.ahead > 0 || r.error);
  const clean = repos.length - active.length;
  const files = repos.flatMap((r) => r.files);
  const seenCount = files.filter((f) => isViewed(seen, f)).length;
  if (active.length === 0 && !state.error) {
    return (
      <EmptyState icon={CircleCheck} title="Todo limpio">
        No hay cambios sin commitear. Cuando Claude toque un archivo, aparece acá al instante.
      </EmptyState>
    );
  }
  const commitRepo = pickCommitRepo(active, chosenRepo);
  return (
    <>
      <div className="changes" onKeyDown={(e) => onListKey(e, files)}>
        {state.error && (
          <p className="changes-alert" role="alert">
            <CircleAlert size={14} strokeWidth={1.75} aria-hidden />
            <span>
              <strong>No pude actualizar los cambios.</strong> Puede que falten los últimos. {state.error}
            </span>
          </p>
        )}
        <div className="changes-summary">
          <span>
            {t.files} {t.files === 1 ? "archivo" : "archivos"}
            {seenCount > 0 && (
              <span className="seen-count tabular" title="V marca como visto el archivo elegido en la lista">
                {seenCount === files.length ? "todos vistos" : `${seenCount} de ${files.length} vistos`}
              </span>
            )}
          </span>
          <span className="mono tabular">
            <span className="plus">+{t.added}</span> <span className="minus">−{t.removed}</span>
          </span>
        </div>
        {active.map((repo) => (
          <RepoSection
            key={repo.root}
            project={project}
            repo={repo}
            isOnly={repos.length === 1}
            isCommitting={repo === commitRepo}
            onChoose={() => setChosenRepo(repo.root)}
          />
        ))}
        {clean > 0 && (
          <p className="repo-clean">
            {clean} {clean === 1 ? "repo más, sin cambios" : "repos más, sin cambios"}
          </p>
        )}
      </div>
      {/* Al pie: primero se revisa, después se commitea. Con `key`, cada repo tiene su mensaje. */}
      {commitRepo && (
        <CommitBox
          key={commitRepo.root}
          project={project}
          repo={commitRepo}
          repoName={repos.length > 1 ? repoName(project, commitRepo) : undefined}
          // Al usarla queda fija: que un agente edite en otro repo no la cambia mientras escribís.
          onUse={() => setChosenRepo(commitRepo.root)}
        />
      )}
    </>
  );
}
