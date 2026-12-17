import { useState } from "react";
import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  ExternalLink,
  FileWarning,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { openLink } from "../../lib/openLink";

import { ciFailedLog, ciRerunFailed, ciRuns, errorText, type CiRun, type Project } from "../../api";
import { askClaude } from "../../lib/askClaude";
import { relativeTime } from "../../lib/time";
import { useVisiblePoll } from "../../lib/useVisiblePoll";
import { LogViewer } from "../../ui/LogViewer";
import { Spinner } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import { clip, LoadError, Note, PROJECT_VIEW, RepoState, RepoTabs, Section, useKeyedLoad, useRepoChoice } from "./shared";

/** Mientras algo corre y el tablero se ve, se vuelve a mirar; si no, solo al abrir o actualizar. */
const RUNNING_POLL_MS = 30_000;
const ICON = { size: 14, strokeWidth: 1.75 } as const;
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

const isFailed = (run: CiRun) => run.status === "completed" && FAILED.has(run.conclusion);

function RunIcon({ run }: { run: CiRun }) {
  if (run.status !== "completed") return <CircleDashed {...ICON} className="ci-pending spin-slow" aria-label="Corriendo" />;
  if (run.conclusion === "success") return <CircleCheck {...ICON} className="ci-ok" aria-label="Pasó" />;
  if (isFailed(run)) return <CircleX {...ICON} className="ci-bad" aria-label="Falló" />;
  return <CircleMinus {...ICON} className="ci-muted" aria-label={run.conclusion || run.status} />;
}

/** GitHub Actions de la rama actual: ver el error, pasárselo a Claude o reintentar. */
export function CiSection({ project }: { project: Project }) {
  const { repos, repo, choose, isLoading, error: gitError } = useRepoChoice(project);
  const root = repo?.root ?? null;
  const branch = repo?.branch.head ?? null;
  const key = root && branch ? `${root}@${branch}` : null;
  const { data: runs, error, loadedAt, reload } = useKeyedLoad(key, root && branch ? () => ciRuns(root, branch) : null);
  const [logRun, setLogRun] = useState<CiRun | null>(null);

  const isRunning = runs?.some((r) => r.status !== "completed") ?? false;
  useVisiblePoll(isRunning, RUNNING_POLL_MS, PROJECT_VIEW, reload);

  const rerun = (run: CiRun) => {
    if (!root) return;
    ciRerunFailed(root, run.databaseId)
      .then(() => {
        toast.ok("Reintentando los jobs fallidos", run.workflowName);
        setTimeout(reload, 3000);
      })
      .catch((e: unknown) => toast.error("No pude reintentar", errorText(e)));
  };

  const sendLog = (run: CiRun, log: string) => {
    const prompt = `El CI "${run.workflowName}" falló en la rama ${branch} (commit ${run.headSha.slice(0, 7)}). Este es el log de los pasos que fallaron:\n\n\`\`\`\n${clip(log)}\n\`\`\`\n\nEncontrá la causa y arreglala. Si el problema no está en el código (secretos, infraestructura), explicame qué hay que hacer.`;
    void askClaude(project, prompt).then((ok) => ok && setLogRun(null));
  };

  const failed = runs?.filter(isFailed).length ?? 0;
  return (
    <Section
      title="CI"
      badge={
        failed > 0 ? (
          <span className="pv-badge is-bad tabular">{failed} fallando</span>
        ) : isRunning ? (
          <Spinner size={11} />
        ) : null
      }
      actions={
        key ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Actualizar CI"
            title={loadedAt > 0 ? `Actualizar · datos de ${relativeTime(loadedAt)}` : "Actualizar"}
            onClick={reload}
          >
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
          </button>
        ) : undefined
      }
    >
      <RepoTabs repos={repos} current={root ?? undefined} onChoose={choose} />
      <RepoState isLoading={isLoading} error={gitError} hasRepo={Boolean(repo)} />
      {repo && !branch && <Note>HEAD separado: no hay rama para buscar corridas.</Note>}
      <LoadError error={error} loadedAt={loadedAt} />
      {runs?.length === 0 && <Note>No hay corridas de GitHub Actions para {branch}.</Note>}
      {!runs && !error && key && <Note>Buscando corridas…</Note>}
      {runs?.map((run) => (
        <div key={run.databaseId} className={`pv-row ${isFailed(run) ? "is-bad" : ""}`}>
          <RunIcon run={run} />
          <div className="pv-row-text">
            <span className="truncate">{run.workflowName}</span>
            <span className="pv-sub truncate">
              {run.displayTitle} · {relativeTime(Date.parse(run.createdAt))}
            </span>
          </div>
          {isFailed(run) && (
            <>
              <button type="button" className="btn is-small btn-ghost" onClick={() => setLogRun(run)}>
                <FileWarning size={13} strokeWidth={1.75} aria-hidden />
                Ver error
              </button>
              <button type="button" className="btn is-small btn-ghost" onClick={() => rerun(run)} title="Reintentar solo los jobs que fallaron">
                <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
                Reintentar
              </button>
            </>
          )}
          <button type="button" className="icon-btn" aria-label="Abrir en GitHub" title="Abrir en GitHub" onClick={() => openLink(run.url)}>
            <ExternalLink {...ICON} aria-hidden />
          </button>
        </div>
      ))}
      {logRun && root && (
        <LogViewer
          title={`${logRun.workflowName} · pasos fallidos`}
          subtitle={`${branch} · ${logRun.headSha.slice(0, 7)}`}
          load={() => ciFailedLog(root, logRun.databaseId)}
          onSend={(log) => sendLog(logRun, log)}
          onClose={() => setLogRun(null)}
        />
      )}
    </Section>
  );
}
