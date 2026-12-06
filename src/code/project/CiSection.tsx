import { useCallback, useEffect, useState } from "react";
import { CircleCheck, CircleDashed, CircleMinus, CircleX, ExternalLink, FileWarning, RotateCcw } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import { ciFailedLog, ciRerunFailed, ciRuns, errorText, type CiRun, type Project } from "../../api";
import { askClaude } from "../../lib/askClaude";
import { relativeTime } from "../../lib/time";
import { LogViewer } from "../../ui/LogViewer";
import { Spinner } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import { clip, Note, RepoTabs, Section, useRepoChoice } from "./shared";

/** Mientras algo corre se vuelve a mirar seguido; si no, solo al abrir o actualizar. */
const RUNNING_POLL_MS = 20_000;

function RunIcon({ run }: { run: CiRun }) {
  if (run.status !== "completed") return <CircleDashed size={14} className="ci-pending spin-slow" aria-label="Corriendo" />;
  if (run.conclusion === "success") return <CircleCheck size={14} className="ci-ok" aria-label="Pasó" />;
  if (run.conclusion === "failure" || run.conclusion === "timed_out" || run.conclusion === "startup_failure")
    return <CircleX size={14} className="ci-bad" aria-label="Falló" />;
  return <CircleMinus size={14} className="ci-muted" aria-label={run.conclusion || run.status} />;
}

const isFailed = (run: CiRun) => run.status === "completed" && ["failure", "timed_out", "startup_failure"].includes(run.conclusion);

/** GitHub Actions de la rama actual: ver el error, pasárselo a Claude o reintentar. */
export function CiSection({ project }: { project: Project }) {
  const { repos, repo, choose } = useRepoChoice(project);
  const branch = repo?.branch.head ?? null;
  const [runs, setRuns] = useState<CiRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logRun, setLogRun] = useState<CiRun | null>(null);

  const load = useCallback(() => {
    if (!repo || !branch) return;
    ciRuns(repo.root, branch)
      .then((r) => {
        setRuns(r);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [repo, branch]);

  useEffect(() => {
    setRuns(null);
    load();
  }, [load]);

  const isRunning = runs?.some((r) => r.status !== "completed") ?? false;
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(load, RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [isRunning, load]);

  const rerun = (run: CiRun) => {
    if (!repo) return;
    ciRerunFailed(repo.root, run.databaseId)
      .then(() => {
        toast.ok("Reintentando los jobs fallidos", run.workflowName);
        setTimeout(load, 3000);
      })
      .catch((e: unknown) => toast.error("No pude reintentar", errorText(e)));
  };

  const sendLog = (run: CiRun, log: string) => {
    const prompt = `El CI "${run.workflowName}" falló en la rama ${branch} (commit ${run.headSha.slice(0, 7)}). Este es el log de los pasos que fallaron:\n\n\`\`\`\n${clip(log)}\n\`\`\`\n\nEncontrá la causa y arreglala. Si el problema no está en el código (secretos, infraestructura), explicame qué hay que hacer.`;
    if (askClaude(project, prompt)) setLogRun(null);
  };

  const failed = runs?.filter(isFailed).length ?? 0;
  return (
    <Section
      title="CI"
      badge={failed > 0 ? <span className="pv-badge is-bad tabular">{failed} fallando</span> : isRunning ? <Spinner size={11} /> : null}
      actions={
        <button type="button" className="icon-btn" aria-label="Actualizar CI" title="Actualizar" onClick={load}>
          <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
        </button>
      }
    >
      <RepoTabs repos={repos} current={repo?.root} onChoose={choose} />
      {!repo && <Note>Este proyecto no es un repo de git.</Note>}
      {repo && !branch && <Note>HEAD separado: no hay rama para buscar corridas.</Note>}
      {error && <Note tone="error">{error}</Note>}
      {runs && runs.length === 0 && !error && <Note>No hay corridas de GitHub Actions para {branch}.</Note>}
      {runs === null && !error && repo && branch && <Note>Buscando corridas…</Note>}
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
                <FileWarning size={12} aria-hidden />
                Ver error
              </button>
              <button type="button" className="icon-btn" aria-label="Reintentar lo que falló" title="Reintentar lo que falló" onClick={() => rerun(run)}>
                <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
              </button>
            </>
          )}
          <button type="button" className="icon-btn" aria-label="Abrir en GitHub" title="Abrir en GitHub" onClick={() => void openUrl(run.url)}>
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
      {logRun && repo && (
        <LogViewer
          title={`${logRun.workflowName} · pasos fallidos`}
          subtitle={`${branch} · ${logRun.headSha.slice(0, 7)}`}
          load={() => ciFailedLog(repo.root, logRun.databaseId)}
          onSend={(log) => sendLog(logRun, log)}
          onClose={() => setLogRun(null)}
        />
      )}
    </Section>
  );
}
