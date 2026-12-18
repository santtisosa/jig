import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Check, Coins, Copy, CornerDownLeft, Cpu, FolderGit2, FolderOpen, GitBranch, Pencil, ScrollText, Square, Trash2 } from "lucide-react";

import { errorText, harnessDone, harnessFollowup, harnessStop, type HarnessRun } from "../api";
import { DecryptText } from "../ui/DecryptText";
import { Chip } from "../ui/primitives";
import { RISE } from "../ui/motion";
import { toast } from "../ui/toast";
import { openRunInJig } from "./open";
import { elapsed } from "../lib/activity";
import { StatusGlyph, statusLabel } from "./RunCard";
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
function ClosingFacts({ closing }: { closing: NonNullable<HarnessRun["closing"]> }) {
  return (
    <dl className="run-closing">
      <dt>Verificación</dt>
      <dd>{closing.tests || "No dijo"}</dd>
      {closing.risks.length > 0 && (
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
export function RunDetail({ run }: { run: HarnessRun }) {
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
          {run.closing && <ClosingFacts closing={run.closing} />}
        </div>
      )}
      <Attempts run={run} />
      <Timeline run={run} />
      <FollowUp run={run} />
    </motion.section>
  );
}
