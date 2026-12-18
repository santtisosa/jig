import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  Check,
  Coins,
  Copy,
  CornerDownLeft,
  Cpu,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestArrow,
  Pencil,
  ScrollText,
  Square,
  Trash2,
} from "lucide-react";

import {
  errorText,
  harnessCommit,
  harnessDone,
  harnessFollowup,
  harnessMerge,
  harnessOpenPr,
  harnessPrState,
  harnessStop,
  type HarnessRun,
  type PullRequest,
} from "../api";
import { openLink } from "../lib/openLink";
import { DecryptText } from "../ui/DecryptText";
import { Chip } from "../ui/primitives";
import { RISE } from "../ui/motion";
import { toast } from "../ui/toast";
import { openRunInJig } from "./open";
import { elapsed } from "../lib/activity";
import { StatusGlyph, statusLabel } from "./RunCard";
import { ReviewButton, ReviewFindings } from "./ReviewFindings";
import { discardRun } from "./store";

const KIND_MARK: Record<HarnessRun["events"][number]["kind"], string> = {
  user: "❯",
  tool: "┊",
  text: "·",
  error: "!",
  result: "◆",
  info: "·",
};
/** Doble clic para descartar (borra rama y worktree). */
const CONFIRM_MS = 3000;

function Timeline({ run }: { run: HarnessRun }) {
  const listRef = useRef<HTMLOListElement>(null);
  // Se baja dentro de la lista, sin mover el resto de la vista.
  useEffect(() => {
    const ol = listRef.current;
    if (ol) ol.scrollTop = ol.scrollHeight;
  }, [run.events.length]);
  return (
    <ol ref={listRef} className="run-timeline">
      {run.events.map((e, i) => (
        <li key={`${e.ts}-${i}`} className={`run-event is-${e.kind}`}>
          <span className="run-event-mark" aria-hidden>
            {KIND_MARK[e.kind]}
          </span>
          <span className={e.kind === "tool" ? "mono" : ""}>{e.text}</span>
        </li>
      ))}
    </ol>
  );
}

const PR_STATE_LABEL: Record<PullRequest["state"], string> = { OPEN: "PR abierto", MERGED: "PR mergeado", CLOSED: "PR cerrado" };

/** Estado del PR en GitHub, una vez por PR (al abrir el detalle). */
function usePrState(run: HarnessRun): PullRequest["state"] | null {
  const [prState, setPrState] = useState<PullRequest["state"] | null>(null);
  useEffect(() => {
    if (!run.pr_url) return;
    let isAlive = true;
    harnessPrState(run.id)
      .then((s) => isAlive && setPrState(s))
      .catch((e: unknown) => console.warn("[harness] estado del PR", errorText(e)));
    return () => {
      isAlive = false;
    };
  }, [run.id, run.pr_url]);
  return prState;
}

/**
 * Cierre de una tarea con rama propia (Raycast Agents): mergear en tu rama, abrir un PR o
 * solo commitear. Mergear toca tu rama: pide un segundo clic, como descartar.
 */
function ShipActions({ run, onSelect }: { run: HarnessRun; onSelect: (id: string) => void }) {
  const [isConfirmingMerge, setIsConfirmingMerge] = useState(false);
  const [busy, setBusy] = useState<"merge" | "pr" | "commit" | null>(null);
  const prState = usePrState(run);
  if (!run.worktree || !run.branch || (run.status !== "review" && run.status !== "done")) return null;

  const work = async (kind: "merge" | "pr" | "commit") => {
    setBusy(kind);
    try {
      if (kind === "commit") {
        const progress = toast.progress("Commiteando los cambios del agente…", run.branch ?? undefined);
        await harnessCommit(run.id)
          .then((did) => progress.ok(did ? "Cambios commiteados" : "No había nada para commitear", run.branch ?? undefined))
          .catch((e: unknown) => progress.error("No pude commitear", errorText(e)));
      } else if (kind === "merge") {
        const progress = toast.progress(`Mergeando ${run.branch}…`);
        await harnessMerge(run.id)
          .then((base) => progress.ok(`Mergeado en ${base}`, "La tarea quedó como lista. Podés descartarla para borrar su rama."))
          .catch((e: unknown) => progress.error("No pude mergear", errorText(e)));
      } else {
        const progress = toast.progress("Subiendo la rama y abriendo el PR…", run.branch ?? undefined);
        await harnessOpenPr(run.id)
          .then((url) => progress.ok("PR abierto", url, [{ label: "Ver PR", run: () => openLink(url) }]))
          .catch((e: unknown) => progress.error("No pude abrir el PR", errorText(e)));
      }
    } finally {
      setBusy(null);
    }
  };

  const merge = () => {
    if (!isConfirmingMerge) {
      setIsConfirmingMerge(true);
      setTimeout(() => setIsConfirmingMerge(false), CONFIRM_MS);
      return;
    }
    setIsConfirmingMerge(false);
    void work("merge");
  };

  return (
    <div className="run-actions">
      {run.status === "review" && (
        <button type="button" className={`btn ${isConfirmingMerge ? "btn-primary" : "btn-ghost"}`} onClick={merge} disabled={busy !== null}>
          <GitMerge size={13} strokeWidth={1.75} aria-hidden />
          {isConfirmingMerge ? "¿Mergear en tu rama?" : "Mergear"}
        </button>
      )}
      {run.pr_url ? (
        <button type="button" className="btn btn-ghost" onClick={() => openLink(run.pr_url ?? "")} title={run.pr_url}>
          <ExternalLink size={13} strokeWidth={1.75} aria-hidden />
          {prState ? PR_STATE_LABEL[prState] : "Ver PR"}
        </button>
      ) : (
        <button type="button" className="btn btn-ghost" onClick={() => void work("pr")} disabled={busy !== null}>
          <GitPullRequestArrow size={13} strokeWidth={1.75} aria-hidden />
          Abrir PR
        </button>
      )}
      <button type="button" className="btn btn-ghost" onClick={() => void work("commit")} disabled={busy !== null} title="Commitea en la rama de la tarea, sin mergear">
        <GitCommitHorizontal size={13} strokeWidth={1.75} aria-hidden />
        Commitear
      </button>
      <ReviewButton run={run} onSelect={onSelect} />
    </div>
  );
}

function Actions({ run }: { run: HarnessRun }) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [needsForce, setNeedsForce] = useState(false);
  const isActive = run.status === "running" || run.status === "queued";
  const discard = () => {
    if (!isConfirming) {
      setIsConfirming(true);
      setTimeout(() => setIsConfirming(false), CONFIRM_MS);
      return;
    }
    void discardRun(run, needsForce).then((r) => setNeedsForce(r === "unmerged"));
  };
  return (
    <div className="run-actions">
      {isActive && (
        <button type="button" className="btn btn-ghost" onClick={() => void harnessStop(run.id).catch((e: unknown) => toast.error("No pude detenerla", errorText(e)))}>
          <Square size={11} strokeWidth={2} aria-hidden />
          Detener
        </button>
      )}
      {!isActive && (
        <button type="button" className="btn btn-primary" onClick={() => void openRunInJig(run)} title={run.worktree ?? run.project_path}>
          <FolderOpen size={13} strokeWidth={1.75} aria-hidden />
          {run.worktree ? "Revisar en Jig" : "Ir al proyecto"}
        </button>
      )}
      {run.status === "review" && (
        <button type="button" className="btn btn-ghost" onClick={() => void harnessDone(run.id)}>
          <Check size={13} strokeWidth={1.75} aria-hidden />
          Lista
        </button>
      )}
      {!isActive && (
        <button type="button" className={`btn ${isConfirming ? "btn-danger" : "btn-ghost"}`} onClick={discard} title={run.worktree ? "Borra la tarea, su worktree y su rama" : "Quita la tarea"}>
          <Trash2 size={12} strokeWidth={1.75} aria-hidden />
          {needsForce ? "Descartar igual" : isConfirming ? "¿Descartar?" : "Descartar"}
        </button>
      )}
    </div>
  );
}

function FollowUp({ run }: { run: HarnessRun }) {
  const [text, setText] = useState("");
  const isActive = run.status === "running" || run.status === "queued";
  const send = () => {
    if (!text.trim()) return;
    harnessFollowup(run.id, text)
      .then(() => setText(""))
      .catch((e: unknown) => toast.error("No pude mandarlo", errorText(e)));
  };
  return (
    <div className="run-followup">
      <span className="run-followup-prompt mono" aria-hidden>
        ❯
      </span>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.metaKey) {
            e.preventDefault();
            send();
          }
        }}
        placeholder={isActive ? "Esperá a que termine para pedirle algo más" : "Pedirle algo más al mismo agente (sigue en su rama)…"}
        disabled={isActive}
        rows={2}
        aria-label="Seguir"
      />
      <button type="button" className="btn btn-ghost" onClick={send} disabled={isActive || !text.trim()}>
        <CornerDownLeft size={13} strokeWidth={1.75} aria-hidden />
        Seguir
      </button>
    </div>
  );
}

const money = (n: number) => `US$ ${n.toFixed(2).replace(".", ",")}`;

/** Dónde y con qué corre la tarea: rama, worktree, modelo, modo y gasto contra el tope. */
function ContextChips({ run }: { run: HarnessRun }) {
  return (
    <div className="run-chips">
      {run.branch && (
        <Chip icon={GitBranch} isMono title="Rama">
          {run.branch}
        </Chip>
      )}
      <Chip icon={FolderGit2} title={run.worktree ?? run.project_path}>
        {run.worktree ? "Worktree propio" : "En el proyecto"}
      </Chip>
      <Chip icon={Cpu} isMono title="Modelo">
        {run.model}
      </Chip>
      <Chip icon={run.mode === "edit" ? Pencil : ScrollText}>{run.mode === "edit" ? "Edita" : "Solo lee"}</Chip>
      <Chip icon={Coins} title="Gastado / tope">
        <span className="tabular">
          {money(run.cost_usd)} / {money(run.budget_usd)}
        </span>
      </Chip>
    </div>
  );
}

/** Una fila por corrida (como el Run History de Hermes): resultado, duración, costo y primera línea. */
function Attempts({ run }: { run: HarnessRun }) {
  const attempts = run.attempts ?? [];
  if (attempts.length < 2) return null;
  return (
    <ol className="run-attempts" aria-label="Intentos">
      {attempts.map((a, i) => (
        <li key={a.started_ms} className={a.ok ? "is-ok" : "is-bad"}>
          <span className="mono tabular">
            {a.ok ? "✓" : "✗"} {i + 1}
          </span>
          <span className="mono tabular">{elapsed(a.started_ms, a.finished_ms)}</span>
          <span className="mono tabular">{money(a.cost_usd)}</span>
          <span className="truncate" title={a.line}>
            {a.line || "—"}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Riesgos, verificación y próximos pasos del cierre estructurado. */
/** `isReview`: los riesgos ya se muestran como hallazgos para elegir, no se repiten acá. */
function ClosingFacts({ closing, isReview }: { closing: NonNullable<HarnessRun["closing"]>; isReview: boolean }) {
  return (
    <dl className="run-closing">
      <dt>Verificación</dt>
      <dd>{closing.tests || "No dijo"}</dd>
      {!isReview && closing.risks.length > 0 && (
        <>
          <dt>Riesgos</dt>
          <dd>
            <ul>
              {closing.risks.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </dd>
        </>
      )}
      {closing.next_steps.length > 0 && (
        <>
          <dt>Siguiente</dt>
          <dd>
            <ul>
              {closing.next_steps.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </dd>
        </>
      )}
    </dl>
  );
}

/** Panel de la tarea elegida: cronología, resumen, acciones y seguimiento. */
interface RunDetailProps {
  run: HarnessRun;
  /** Si `run` es una revisión: la tarea que revisa (para mandarle los arreglos). */
  original?: HarnessRun;
  onSelect: (id: string) => void;
}

export function RunDetail({ run, original, onSelect }: RunDetailProps) {
  return (
    <motion.section className="run-detail" aria-label={run.title} {...RISE}>
      <header className="run-detail-head">
        <StatusGlyph run={run} />
        <div className="run-detail-title">
          <h2 className="truncate">{run.title}</h2>
          <span className="truncate">
            <DecryptText text={statusLabel(run)} /> · {run.project_name} · {run.turns} de {run.max_turns} turnos
          </span>
        </div>
      </header>
      <ContextChips run={run} />
      <Actions run={run} />
      <ShipActions run={run} onSelect={onSelect} />
      {run.error && <p className="run-error">{run.error}</p>}
      {run.summary && (
        <div className="run-summary">
          <div className="run-summary-head">
            <span>Resumen del agente</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Copiar resumen"
              title="Copiar"
              onClick={() => void navigator.clipboard.writeText(run.summary ?? "").then(() => toast.ok("Resumen copiado"))}
            >
              <Copy size={13} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
          <p>{run.summary}</p>
          {run.closing && <ClosingFacts closing={run.closing} isReview={!!run.review_of} />}
        </div>
      )}
      <ReviewFindings run={run} original={original} onSelect={onSelect} />
      <Attempts run={run} />
      <Timeline run={run} />
      <FollowUp run={run} />
    </motion.section>
  );
}
