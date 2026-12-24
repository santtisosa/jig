import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Check, CircleAlert, CircleCheck, FolderGit2, GitBranch, GitCompareArrows, Minus, Plus, SquarePen, Undo2 } from "lucide-react";

import {
  errorText,
  gitDiscard,
  gitStage,
  gitUnstage,
  type Committed,
  type FileChange,
  type Followed,
  type Project,
  type RepoChanges,
} from "../api";
import { useGit, workRepos } from "../gitStore";
import { FileIcon } from "../lib/fileIcons";
import { kindOf, pickCommitRepo, totals } from "../lib/gitStatus";
import { basename, dirname, isInside, relative } from "../lib/paths";
import { CommitBox } from "../scm/CommitBox";
import { tabsOf, useJig } from "../store";
import { EmptyState, StatusLetter } from "../ui/primitives";
import { SectionTitle } from "../ui/SectionTitle";
import { toast } from "../ui/toast";
import { TurnFileRow } from "./TurnFileRow";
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

/**
 * Qué se puede hacer en un repo: en los del proyecto, todo; en uno de afuera, ver y commitear
 * (descartar no se puede deshacer, y es una carpeta que no agregaste vos); en el que contiene al
 * proyecto, solo ver, porque su stage es de varios proyectos.
 */
type Access = "full" | "commit" | "view";

interface RowProps {
  project: Project;
  repo: RepoChanges;
  change: FileChange;
  isStagedGroup: boolean;
  access: Access;
}

function ChangeRow({ project, repo, change, isStagedGroup, access }: RowProps) {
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
        {access === "full" && kind !== "deleted" && (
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
        {access === "full" && !isStagedGroup && (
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
        {access !== "view" && (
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
        )}
      </span>
    </div>
  );
}

interface FileGroupProps {
  project: Project;
  repo: RepoChanges;
  files: FileChange[];
  isStaged: boolean;
  access: Access;
}

function FileGroup({ project, repo, files, isStaged, access }: FileGroupProps) {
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
          access !== "view" && (
            <button type="button" className="group-label-action" onClick={toggleAll}>
              {isStaged ? "Sacar todo" : "Stagear todo"}
            </button>
          )
        }
      >
        {isStaged ? "En stage" : "Cambios"}
      </SectionTitle>
      <div role="list">
        {files.map((f) => (
          <ChangeRow key={`${isStaged}:${f.path}`} project={project} repo={repo} change={f} isStagedGroup={isStaged} access={access} />
        ))}
      </div>
    </div>
  );
}

/** De afuera, las dos últimas carpetas: `worktrees/uno` dice más que `uno`, y la ruta entera no entra. */
function repoName(project: Project, root: string): string {
  if (root === project.path) return project.name;
  if (isInside(root, project.path)) return relative(root, project.path);
  if (isInside(project.path, root)) return basename(root);
  return root.split("/").slice(-2).join("/");
}

interface RepoSectionProps {
  project: Project;
  repo: RepoChanges;
  access: Access;
  isOnly: boolean;
  /** Es el repo de la caja de commit de abajo. */
  isCommitting: boolean;
  onChoose: () => void;
}

function RepoSection({ project, repo, access, isOnly, isCommitting, onChoose }: RepoSectionProps) {
  const t = totals([repo]);
  const name = repoName(project, repo.root);
  const hint =
    access === "view"
      ? "Lo que Claude tocó en otra carpeta de este repo. Se commitea desde el proyecto de esa carpeta."
      : isCommitting
        ? "El commit de abajo es de este repo"
        : "Commitear en este repo";
  // Un archivo con partes en stage y partes sin stagear aparece en los dos grupos (como en VS Code).
  const staged = stagedOf(repo);
  const unstaged = unstagedOf(repo);
  if (repo.error) {
    return (
      <section className="repo-section">
        <Alert title={`No pude leer ${name}.`}>{repo.error}</Alert>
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
          title={`${repo.root}\n${hint}`}
          disabled={access === "view"}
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
      <FileGroup project={project} repo={repo} files={staged} isStaged access={access} />
      <FileGroup project={project} repo={repo} files={unstaged} isStaged={false} access={access} />
    </section>
  );
}

/** Lo que Claude ya commiteó en este turno: sin esto, después de un commit no queda nada para ver. */
function CommittedSection({ project, committed }: { project: Project; committed: readonly Committed[] }) {
  if (committed.length === 0) return null;
  return (
    <section className="repo-section">
      <SectionTitle count={committed.reduce((n, c) => n + c.files.length, 0)}>Commiteado en este turno</SectionTitle>
      {committed.map((c) => (
        <div key={c.root}>
          <p className="repo-clean mono truncate" title={c.root}>
            {repoName(project, c.root)}
          </p>
          {c.files.map((f) => (
            <TurnFileRow key={f.path} project={project.name} file={f} rev={c.base} />
          ))}
        </div>
      ))}
    </section>
  );
}

/** Lugares donde editó Claude y de los que no hay diff para mostrar. */
function PathList({ title, paths }: { title: string; paths: readonly string[] }) {
  if (paths.length === 0) return null;
  return (
    <section className="repo-section">
      <SectionTitle count={paths.length}>{title}</SectionTitle>
      {paths.map((path) => (
        <p key={path} className="repo-clean mono truncate" title={path}>
          {path}
        </p>
      ))}
    </section>
  );
}

/** Sin cambios a la vista: "todo limpio" solo si se sabe dónde trabaja Claude. */
function NothingPending({ followed }: { followed: Followed | null | undefined }) {
  if (followed?.is_known) {
    return (
      <EmptyState icon={CircleCheck} title="Todo limpio">
        No hay cambios sin commitear acá ni en los repos donde editó Claude.
      </EmptyState>
    );
  }
  return (
    <EmptyState icon={GitCompareArrows} title="Sin cambios en esta carpeta">
      {followed
        ? "Jig no encuentra la conversación de este proyecto: no sabe si Claude está trabajando en otra carpeta."
        : "Buscando si Claude está trabajando en otra carpeta…"}
    </EmptyState>
  );
}

function Alert({ title, children }: { title: string; children: ReactNode }) {
  return (
    <p className="changes-alert" role="alert">
      <CircleAlert size={14} strokeWidth={1.75} aria-hidden />
      <span>
        <strong>{title}</strong> {children}
      </span>
    </p>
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

  // Lo de afuera puede llegar antes que lo propio: todavía no se sabe si el proyecto usa git.
  if (!state || (!state.repos && !state.error)) return null;
  // Con cambios ya conocidos, un error pasajero (git ocupado) se avisa arriba y no los esconde.
  if (state.error && !state.repos) {
    return (
      <EmptyState icon={GitCompareArrows} title="No pude leer los cambios" tone="error">
        {state.error}
      </EmptyState>
    );
  }
  const { followed, followedError } = state;
  const committed = followed?.committed ?? [];
  const withoutGit = followed?.without_git ?? [];
  const repos = workRepos(state);
  const skipped = followed?.skipped ?? [];
  if (repos.length + committed.length + withoutGit.length + skipped.length === 0 && !followedError) {
    return (
      <EmptyState icon={GitCompareArrows} title="Este proyecto no usa git">
        Los cambios aparecen acá cuando la carpeta (o alguna de sus subcarpetas) es un repositorio.
        Mientras tanto, usá Archivos.
      </EmptyState>
    );
  }
  const t = totals(repos);
  // Con muchos repos (acme) solo se listan los que tienen cambios o commits sin subir.
  const own = (state.repos ?? []).filter((r) => r.files.length > 0 || r.branch.ahead > 0 || r.error);
  // De los de afuera, solo con cambios: tener commits sin subir es lo normal en un worktree.
  const outside = (followed?.repos ?? []).filter((r) => r.files.length > 0 || r.error);
  const clean = repos.length - own.length - outside.length;
  const files = repos.flatMap((r) => r.files);
  const seenCount = files.filter((f) => isViewed(seen, f)).length;
  const isEmpty = own.length + outside.length + committed.length + withoutGit.length + skipped.length === 0;
  if (isEmpty && !state.error && !followedError) return <NothingPending followed={followed} />;
  const commitRepo = pickCommitRepo([...own, ...outside.filter((r) => !r.is_partial)], chosenRepo);
  const section = (repo: RepoChanges, access: Access) => (
    <RepoSection
      // El repo que contiene al proyecto puede estar dos veces: lo propio y lo de otra carpeta.
      key={`${access}:${repo.root}`}
      project={project}
      repo={repo}
      access={access}
      isOnly={access === "full" && repos.length === 1}
      isCommitting={repo === commitRepo}
      onChoose={() => setChosenRepo(repo.root)}
    />
  );
  return (
    <>
      <div className="changes" onKeyDown={(e) => onListKey(e, files)}>
        {state.error && (
          <Alert title="No pude actualizar los cambios.">Puede que falten los últimos. {state.error}</Alert>
        )}
        {followedError && (
          <Alert title="No sé dónde está trabajando Claude.">Puede que falten cambios de otras carpetas. {followedError}</Alert>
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
        {own.map((repo) => section(repo, "full"))}
        {outside.length > 0 && <SectionTitle>Donde trabaja Claude</SectionTitle>}
        {outside.map((repo) => section(repo, repo.is_partial ? "view" : "commit"))}
        <CommittedSection project={project} committed={committed} />
        <PathList title="Sin git, no hay diff" paths={withoutGit} />
        <PathList title="Claude editó acá y Jig no lo mira" paths={skipped} />
        {clean > 0 && (
          <p className="repo-clean">
            {clean} {clean === 1 ? "repo sin cambios" : "repos sin cambios"}
          </p>
        )}
      </div>
      {/* Al pie: primero se revisa, después se commitea. Con `key`, cada repo tiene su mensaje. */}
      {commitRepo && (
        <CommitBox
          key={commitRepo.root}
          project={project}
          repo={commitRepo}
          repoName={repos.length > 1 || !own.includes(commitRepo) ? repoName(project, commitRepo.root) : undefined}
          canSync={own.includes(commitRepo)}
          // Al usarla queda fija: que un agente edite en otro repo no la cambia mientras escribís.
          onUse={() => setChosenRepo(commitRepo.root)}
        />
      )}
    </>
  );
}
