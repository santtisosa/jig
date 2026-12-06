import { useCallback, useEffect, useState } from "react";
import { CircleDot, ExternalLink, Play, RotateCcw } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import { errorText, githubIssues, gitSwitch, type Issue, type Project } from "../../api";
import { useGit } from "../../gitStore";
import { askClaude } from "../../lib/askClaude";
import { relativeTime } from "../../lib/time";
import { toast } from "../../ui/toast";
import { clip, Note, RepoTabs, Section, useRepoChoice } from "./shared";

/** Ramas desde las que "Empezar" abre una rama nueva (en una de trabajo, se sigue ahí). */
const BASE_BRANCHES = new Set(["main", "master", "develop", "dev", "staging"]);
const MAX_SLUG = 40;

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

/** Issues abiertos de GitHub; "Empezar" = rama nueva + el issue como mensaje para Claude. */
export function IssuesSection({ project }: { project: Project }) {
  const { repos, repo, choose } = useRepoChoice(project);
  const refresh = useGit((s) => s.refresh);
  const [isMine, setIsMine] = useState(true);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    if (!repo) return;
    githubIssues(repo.root, isMine)
      .then((list) => {
        setIssues(list);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [repo, isMine]);

  useEffect(() => {
    setIssues(null);
    load();
  }, [load]);

  const start = async (issue: Issue) => {
    if (!repo) return;
    setBusy(issue.number);
    try {
      const current = repo.branch.head;
      if (current && BASE_BRANCHES.has(current)) {
        const branch = branchForIssue(issue);
        await gitSwitch(repo.root, branch, true);
        toast.ok(`Rama ${branch}`, `Salió de ${current}.`);
        refresh(project);
      }
      const body = issue.body.trim() ? `\n\n${clip(issue.body, 6000)}` : "";
      askClaude(project, `Trabajemos en el issue #${issue.number}: ${issue.title}\n${issue.url}${body}\n\nLeé el código relevante, proponé un plan corto y esperá mi OK antes de cambiar archivos.`);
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
        <>
          <div className="segmented" role="radiogroup" aria-label="Qué issues">
            <button type="button" role="radio" aria-checked={isMine} className={isMine ? "is-on" : ""} onClick={() => setIsMine(true)}>
              Míos
            </button>
            <button type="button" role="radio" aria-checked={!isMine} className={!isMine ? "is-on" : ""} onClick={() => setIsMine(false)}>
              Todos
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label="Actualizar issues" title="Actualizar" onClick={load}>
            <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
          </button>
        </>
      }
    >
      <RepoTabs repos={repos} current={repo?.root} onChoose={choose} />
      {!repo && <Note>Este proyecto no es un repo de git.</Note>}
      {error && <Note tone="error">{error}</Note>}
      {issues === null && !error && repo && <Note>Buscando issues…</Note>}
      {issues?.length === 0 && <Note>{isMine ? "No tenés issues abiertos asignados en este repo." : "No hay issues abiertos."}</Note>}
      {issues?.map((issue) => (
        <div key={issue.number} className="pv-row">
          <CircleDot size={14} className="ci-ok" aria-hidden />
          <div className="pv-row-text">
            <span className="truncate" title={issue.title}>
              <span className="pv-num tabular">#{issue.number}</span> {issue.title}
            </span>
            <span className="pv-sub truncate">
              {issue.labels.map((l) => (
                <span
                  key={l.name}
                  className="pv-label"
                  style={/^[0-9a-f]{6}$/i.test(l.color) ? ({ "--label": `#${l.color}` } as React.CSSProperties) : undefined}
                >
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
            <Play size={11} aria-hidden />
            Empezar
          </button>
          <button type="button" className="icon-btn" aria-label="Abrir en GitHub" title="Abrir en GitHub" onClick={() => void openUrl(issue.url)}>
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
    </Section>
  );
}
