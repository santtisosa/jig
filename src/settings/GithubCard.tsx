import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Copy, ExternalLink, GitPullRequest, RefreshCw } from "lucide-react";

import { currentStreak, thisWeek, useGithub } from "../github";
import { GithubMark } from "../ui/GithubMark";
import { EmptyState, IconButton } from "../ui/primitives";
import { ContributionGraph } from "./ContributionGraph";

const NUMBER = new Intl.NumberFormat("es-UY");

function CopyCommand({ command }: { command: string }) {
  const [isCopied, setIsCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy-command mono"
      onClick={() =>
        void navigator.clipboard.writeText(command).then(() => {
          setIsCopied(true);
          setTimeout(() => setIsCopied(false), 1500);
        })
      }
    >
      {command}
      <span className="copy-hint">
        <Copy size={12} strokeWidth={1.75} aria-hidden />
        {isCopied ? "Copiado" : "Copiar"}
      </span>
    </button>
  );
}

function NotConnected({ error }: { error: string }) {
  const loadSummary = useGithub((s) => s.loadSummary);
  const isLoading = useGithub((s) => s.isLoading);
  const isMissing = error === "gh-missing";
  const isNoAuth = error === "gh-no-auth";
  return (
    <div className="github-connect">
      <EmptyState icon={GitPullRequest} title={isMissing ? "Instalá GitHub CLI" : isNoAuth ? "Conectá tu cuenta de GitHub" : "No pude leer GitHub"}>
        {isMissing && "Jig usa el CLI oficial de GitHub; tu token queda en el llavero de macOS, Jig no lo guarda."}
        {isNoAuth && "Iniciá sesión una vez con el CLI de GitHub (abre el navegador). Jig no guarda tu token."}
        {!isMissing && !isNoAuth && error}
      </EmptyState>
      {(isMissing || isNoAuth) && (
        <ol className="connect-steps">
          {isMissing && (
            <li>
              Instalalo: <CopyCommand command="brew install gh" />
            </li>
          )}
          <li>
            Corré en cualquier terminal de Jig: <CopyCommand command="gh auth login --web" />
          </li>
        </ol>
      )}
      <button type="button" className="btn btn-primary" disabled={isLoading} onClick={() => loadSummary(true)}>
        {isLoading ? "Verificando…" : "Ya está, reintentar"}
      </button>
    </div>
  );
}

export function GithubCard() {
  const summary = useGithub((s) => s.summary);
  const error = useGithub((s) => s.error);
  const isLoading = useGithub((s) => s.isLoading);
  const loadSummary = useGithub((s) => s.loadSummary);

  if (!summary) {
    if (error) return <NotConnected error={error} />;
    return <p className="muted">{isLoading ? "Leyendo tu cuenta de GitHub…" : ""}</p>;
  }

  const week = thisWeek(summary.weeks);
  const streak = currentStreak(summary.weeks);
  const stats: Array<[number, string]> = [
    [week.contributions, "contribuciones esta semana"],
    [summary.prs_opened_week, "PRs abiertos esta semana"],
    [summary.prs_merged_week, "PRs mergeados esta semana"],
    [summary.reviews_week, "PRs que revisaste con actividad esta semana"],
    [streak, streak === 1 ? "día de racha" : "días de racha"],
  ];

  return (
    <section className="github-card" aria-label="GitHub">
      <header className="github-head">
        <GithubMark size={16} />
        <span>
          Conectado como <strong>@{summary.login}</strong>
        </span>
        <span className="github-actions">
          <IconButton icon={RefreshCw} label="Actualizar" size={14} onClick={() => loadSummary(true)} />
          <IconButton icon={ExternalLink} label="Abrir perfil en GitHub" size={14} onClick={() => void openUrl(summary.url)} />
        </span>
      </header>
      <dl className="github-stats">
        {stats.map(([value, label]) => (
          <div key={label}>
            <dd className="tabular">{NUMBER.format(value)}</dd>
            <dt>{label}</dt>
          </div>
        ))}
      </dl>
      <h4 className="github-graph-title">
        {NUMBER.format(summary.total_contributions)} contribuciones en el último año
      </h4>
      <ContributionGraph weeks={summary.weeks} total={summary.total_contributions} />
      <p className="settings-help">
        Incluye repos privados. Los PRs se cuentan desde el lunes; se actualiza cada 10 minutos.
      </p>
    </section>
  );
}
