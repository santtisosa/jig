import { History } from "lucide-react";

import { checkpointTurn, type Project } from "../api";
import { FileIcon } from "../lib/fileIcons";
import { kindOf } from "../lib/gitStatus";
import { relativeTime } from "../lib/time";
import { useGit } from "../gitStore";
import { useJig } from "../store";
import { EmptyState, StatusLetter } from "../ui/primitives";
import { useAgent } from "../agent";
import { RepoTabs, useKeyedLoad, useRepoChoice } from "./project/shared";

/**
 * Lo que cambió desde la foto de antes del último mensaje a Claude: el trabajo
 * de ese turno, aunque haya otros cambios sin commitear de antes.
 */
export function TurnView({ project }: { project: Project }) {
  const { repos, repo, choose } = useRepoChoice(project);
  // Turno nuevo sin archivos cambiados igual tiene que refrescar.
  const lastTurn = useAgent((s) => s.lastTurnEnd[project.name] ?? 0);
  // Mandaste otro mensaje: ya hay una foto nueva, y lo de antes es del turno anterior.
  const turnStart = useAgent((s) => s.turnStart[project.name] ?? 0);
  // Cada vez que git avisa un cambio, se recalcula (el turno sigue en curso).
  const files = useGit((s) => s.byProject[project.name]?.repos?.flatMap((r) => r.files.map((f) => `${f.path}:${f.status}:${f.version}`)).join("|") ?? "");
  const openTab = useJig((s) => s.openTab);
  const root = repo?.root ?? null;
  const key = root ? `${root}:${project.path}:${files}:${turnStart}:${lastTurn}` : null;
  // Se envuelve para distinguir "cargando" de "no hay turnos" (null).
  const { data: loaded, error } = useKeyedLoad(key, root ? () => checkpointTurn(root, project.path).then((t) => ({ t })) : null);
  const tabs = <RepoTabs repos={repos} current={root ?? undefined} onChoose={choose} />;

  if (!root) return <EmptyState icon={History} title="Este proyecto no usa git" />;
  if (error) return <EmptyState icon={History} title="No pude calcular el turno" tone="error">{error}</EmptyState>;
  if (!loaded) return tabs;
  const turn = loaded.t;
  if (!turn) {
    return (
      <EmptyState icon={History} title="Todavía no hay turnos">
        Cuando le mandes un mensaje a Claude, Jig guarda una foto antes; acá ves qué cambió desde ahí.
      </EmptyState>
    );
  }
  if (turn.files.length === 0) {
    return (
      <EmptyState icon={History} title="Nada cambió en este turno">
        Desde la foto de {relativeTime(turn.created_ms)} no hay archivos distintos.
      </EmptyState>
    );
  }
  const added = turn.files.reduce((n, f) => n + f.added, 0);
  const removed = turn.files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="changes">
      {tabs}
      <div className="changes-summary">
        <span>
          {turn.files.length} {turn.files.length === 1 ? "archivo" : "archivos"} · desde {relativeTime(turn.created_ms)}
        </span>
        <span className="mono tabular">
          <span className="plus">+{added}</span> <span className="minus">−{removed}</span>
        </span>
      </div>
      {turn.files.map((f) => {
        const kind = kindOf(f.status);
        const cut = f.rel.lastIndexOf("/");
        return (
          <div key={f.rel} className="row change-row">
            <button
              type="button"
              className="row-main"
              title={`${f.rel} — comparar con antes del turno`}
              // Archivo nuevo en el turno: no existía en la foto, se compara contra vacío (HEAD).
              onClick={() =>
                openTab(project.name, f.status === "A" ? { path: f.path, mode: "diff" } : { path: f.path, mode: "diff", rev: turn.sha, revLabel: "antes del turno" })
              }
            >
              <FileIcon name={f.rel} />
              <span className={`row-label truncate ${kind === "deleted" ? "is-deleted" : ""}`}>
                <span className={`file-name st-${kind}`}>{f.rel.slice(cut + 1)}</span>
                {cut > 0 && <span className="file-dir">{f.rel.slice(0, cut)}</span>}
              </span>
              <span className="line-stats mono tabular">
                {f.added > 0 && <span className="plus">+{f.added}</span>}
                {f.removed > 0 && <span className="minus">−{f.removed}</span>}
              </span>
              <StatusLetter kind={kind} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
