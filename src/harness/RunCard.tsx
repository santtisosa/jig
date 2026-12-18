import { Check, CircleX, Diamond, Square } from "lucide-react";
import { motion } from "motion/react";

import type { HarnessRun } from "../api";
import { describeActivity, elapsed } from "../lib/activity";
import { AsciiSpinner } from "../ui/Ascii";

const STATUS_LABEL: Record<HarnessRun["status"], string> = {
  queued: "En cola",
  running: "Trabajando",
  review: "Para revisar",
  done: "Lista",
  failed: "Falló",
  stopped: "Detenida",
};

export function StatusGlyph({ run }: { run: HarnessRun }) {
  switch (run.status) {
    case "running":
      return <AsciiSpinner label="Trabajando" />;
    case "queued":
      return <span className="run-glyph is-queued" aria-label="En cola">⋯</span>;
    case "review":
      return <Diamond size={12} strokeWidth={2} className="run-glyph is-review" aria-label="Para revisar" />;
    case "done":
      return <Check size={13} strokeWidth={2} className="run-glyph is-done" aria-label="Lista" />;
    case "failed":
      return <CircleX size={13} strokeWidth={1.75} className="run-glyph is-failed" aria-label="Falló" />;
    case "stopped":
      return <Square size={11} strokeWidth={2} className="run-glyph is-stopped" aria-label="Detenida" />;
  }
}

export function statusLabel(run: HarnessRun): string {
  return STATUS_LABEL[run.status];
}

/** Qué está haciendo ahora, o el estado final en una línea. */
export function runHeadline(run: HarnessRun): string {
  if (run.status === "running") {
    return run.activity ? describeActivity({ tool: run.activity[0], target: run.activity[1] || null }) : "Pensando…";
  }
  if (run.status === "queued") return "Esperando lugar (hay varias corriendo)";
  if (run.error) return run.error;
  if (run.status === "review" || run.status === "done") return run.diff_stat ?? (run.mode === "plan" ? "Informe listo" : "Terminó");
  return statusLabel(run);
}

interface RunCardProps {
  run: HarnessRun;
  isSelected: boolean;
  now: number;
  onSelect: () => void;
}

/** Tarjeta del tablero: estado, qué hace, tiempo, costo contra presupuesto. */
export function RunCard({ run, isSelected, now, onSelect }: RunCardProps) {
  const since = run.started_ms ?? run.created_ms;
  const until = run.status === "running" ? now : (run.finished_ms ?? now);
  const spent = Math.min(1, run.budget_usd > 0 ? run.cost_usd / run.budget_usd : 0);
  return (
    <motion.button
      layoutId={run.id}
      layout="position"
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      whileTap={{ scale: 0.99 }}
      type="button"
      className={`run-card is-${run.status} ${isSelected ? "is-selected" : ""}`}
      onClick={onSelect}
      data-run={run.id}
      aria-pressed={isSelected}
      aria-label={`${run.title} · ${statusLabel(run)}`}
    >
      <span className="run-card-head">
        <StatusGlyph run={run} />
        <span className="run-title truncate">{run.title}</span>
        <span className="run-mode">{run.mode === "plan" ? "lectura" : run.model}</span>
      </span>
      <span className={`run-headline truncate ${run.status === "running" ? "mono" : ""} ${run.error ? "is-error" : ""}`} title={runHeadline(run)}>
        {runHeadline(run)}
      </span>
      {/* Barra de estado tipo TUI: ⏱ corre en vivo, ⏲ queda congelado al terminar. */}
      <span className="run-card-foot mono tabular">
        <span className="run-project truncate">⎇ {run.project_name}</span>
        {run.status !== "queued" && (
          <span>
            {run.status === "running" ? "⏱" : "⏲"} {elapsed(since, until)}
          </span>
        )}
        <span>
          US$ {run.cost_usd.toFixed(2).replace(".", ",")}/{run.budget_usd.toFixed(2).replace(".", ",")}
        </span>
      </span>
      <span className="run-budget" aria-hidden>
        <span style={{ "--fill": spent } as React.CSSProperties} />
      </span>
    </motion.button>
  );
}
