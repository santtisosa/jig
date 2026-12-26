import { useState } from "react";
import { CircleDot, ExternalLink, Play, RefreshCw } from "lucide-react";
import { openLink } from "../../lib/openLink";

import { errorText, githubIssues, gitSwitch, type Issue, type Project } from "../../api";
import { useGit } from "../../gitStore";
import { askClaude } from "../../lib/askClaude";
import { isMidTurn } from "../../lib/guardRestart";
import { relativeTime } from "../../lib/time";
import { AGENT_NAME, agentOf } from "../../agentKind";
import { isAgentReady } from "../../terminal/registry";
import { toast } from "../../ui/toast";
import { Note, RepoState, RepoTabs, Section, useKeyedLoad, useRepoChoice } from "./shared";

/** Ramas desde las que "Empezar" abre una rama nueva (en una de trabajo, se sigue ahí). */
const BASE_BRANCHES = new Set(["main", "master", "develop", "dev", "staging"]);
const MAX_SLUG = 40;
const ICON = { size: 14, strokeWidth: 1.75 } as const;

/** `issue-12-login-roto-en-safari`: ASCII, minúsculas, sin acentos. */
export function branchForIssue(issue: Pick<Issue, "number" | "title">): string {
  const slug = issue.title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/, "");
  return slug ? `issue-${issue.number}-${slug}` : `issue-${issue.number}`;
}

/** Color de etiqueta de GitHub (hex sin #): solo se usa si es válido. */
function labelStyle(color: string): React.CSSProperties | undefined {
  return /^[0-9a-f]{6}$/i.test(color) ? ({ "--label": `#${color}` } as React.CSSProperties) : undefined;
}

const MAX_ISSUE_CHARS = 6000;

/** Un issue se corta por el final: lo que importa está al principio (al revés que en un log). */
const clipEnd = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}\n…`);

/** Issues abiertos de GitHub; "Empezar" = rama nueva + el issue como mensaje para Claude. */
export function IssuesSection({ project }: { project: Project }) {
  const { repos, repo, choose, isLoading, error: gitError } = useRepoChoice(project);
  const refresh = useGit((s) => s.refresh);
  const [isMine, setIsMine] = useState(true);
  const root = repo?.root ?? null;
  const key = root ? `${root}:${isMine}` : null;
  const { data: issues, error, reload } = useKeyedLoad(key, root ? () => githubIssues(root, isMine) : null);
  const [busy, setBusy] = useState<number | null>(null);

  const start = async (issue: Issue) => {
    if (!repo) return;
    const agent = AGENT_NAME[agentOf(project)];
    // Antes de tocar ramas: si el agente no está corriendo, no tiene sentido empezar.
    if (!(await isAgentReady(project.path))) {
      toast.error(`${agent} no está corriendo en este proyecto`, "Abrí el proyecto, esperá a que arranque e intentá de nuevo.");
      return;
    }
    // Cambiar de rama en medio de un turno manda ese trabajo a la rama del issue.
    if (isMidTurn(project.name)) {
      toast.error(`${agent} está en medio de un turno`, "Esperá a que termine: empezar el issue cambia de rama.");
      return;
    }
    setBusy(issue.number);
    try {
      const current = repo.branch.head;
      if (current && BASE_BRANCHES.has(current)) {
        const branch = branchForIssue(issue);
        // Segunda vez con el mismo issue: la rama ya existe, se cambia a ella.
        await gitSwitch(repo.root, branch, true).catch(async (e: unknown) => {
          if (!/already exists|ya existe/i.test(errorText(e))) throw e;
          await gitSwitch(repo.root, branch, false);
        });
        toast.ok(`Rama ${branch}`, `Salió de ${current}.`);
        refresh(project);
      }
      const body = issue.body.trim() ? `\n\n${clipEnd(issue.body, MAX_ISSUE_CHARS)}` : "";
      await askClaude(
        project,
        `Trabajemos en el issue #${issue.number}: ${issue.title}\n${issue.url}${body}\n\nLeé el código relevante, proponé un plan corto y esperá mi OK antes de cambiar archivos.`,
      );
    } catch (e) {
      toast.error("No pude empezar el issue", errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title="Issues"
      badge={issues && issues.length > 0 ? <span className="pv-badge tabular">{issues.length}</span> : null}
      actions={
        root ? (
          <>
            <div className="segmented" role="radiogroup" aria-label="Qué issues">
              <button type="button" role="radio" aria-checked={isMine} className={isMine ? "is-on" : ""} onClick={() => setIsMine(true)}>
                Míos
              </button>
              <button type="button" role="radio" aria-checked={!isMine} className={!isMine ? "is-on" : ""} onClick={() => setIsMine(false)}>
                Todos
              </button>
            </div>
            <button type="button" className="icon-btn" aria-label="Actualizar issues" title="Actualizar" onClick={reload}>
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
            </button>
          </>
        ) : undefined
      }
    >
      <RepoTabs repos={repos} current={root ?? undefined} onChoose={choose} />
      <RepoState isLoading={isLoading} error={gitError} hasRepo={Boolean(repo)} />
      {error && <Note tone="error">{error}</Note>}
      {!issues && !error && key && <Note>Buscando issues…</Note>}
      {issues?.length === 0 && <Note>{isMine ? "No tenés issues abiertos asignados en este repo." : "No hay issues abiertos."}</Note>}
      {issues?.map((issue) => (
        <div key={issue.number} className="pv-row">
          <CircleDot {...ICON} className="ci-ok" aria-hidden />
          <div className="pv-row-text">
            <span className="truncate" title={issue.title}>
              <span className="pv-num tabular">#{issue.number}</span> {issue.title}
            </span>
            <span className="pv-sub truncate">
              {issue.labels.map((l) => (
                <span key={l.name} className="pv-label" style={labelStyle(l.color)}>
                  {l.name}
                </span>
              ))}
              {relativeTime(Date.parse(issue.updatedAt))}
            </span>
          </div>
          <button
            type="button"
            className="btn is-small btn-ghost"
            disabled={busy !== null}
            onClick={() => void start(issue)}
            title="Rama nueva (si estás en main) y el issue como mensaje para Claude"
          >
            <Play size={12} strokeWidth={1.75} aria-hidden />
            Empezar
          </button>
          <button type="button" className="icon-btn" aria-label="Abrir en GitHub" title="Abrir en GitHub" onClick={() => openLink(issue.url)}>
            <ExternalLink {...ICON} aria-hidden />
          </button>
        </div>
      ))}
    </Section>
  );
}
