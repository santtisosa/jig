import { useMemo, useState } from "react";
import { ScanSearch, Wrench } from "lucide-react";

import { errorText, harnessFollowup, harnessReview, type HarnessRun } from "../api";
import { toast } from "../ui/toast";
import { fixPrompt, sortFindings } from "./findings";

/** Botón «Revisar con agente»: lanza un revisor de solo lectura sobre la rama de la tarea. */
export function ReviewButton({ run, onSelect }: { run: HarnessRun; onSelect: (id: string) => void }) {
  const [isBusy, setIsBusy] = useState(false);
  const canReview = !!run.worktree && !run.review_of && (run.status === "review" || run.status === "done");
  if (!canReview) return null;
  const launch = () => {
    setIsBusy(true);
    harnessReview(run.id)
      .then((review) => {
        toast.ok("Revisor lanzado", "Solo lee la rama. Cuando termine, elegís qué arreglar.");
        onSelect(review.id);
      })
      .catch((e: unknown) => toast.error("No pude lanzar el revisor", errorText(e)))
      .finally(() => setIsBusy(false));
  };
  return (
    <button type="button" className="btn btn-ghost" onClick={launch} disabled={isBusy} title="Un agente aparte revisa la rama antes de mergear">
      <ScanSearch size={13} strokeWidth={1.75} aria-hidden />
      Revisar con agente
    </button>
  );
}

const PRIORITY_LABEL = { 1: "P1", 2: "P2", 3: "P3" } as const;

interface ReviewFindingsProps {
  run: HarnessRun;
  original: HarnessRun | undefined;
  onSelect: (id: string) => void;
}

/**
 * Hallazgos del revisor (Auto-Fix de Raycast): P1 y P2 vienen marcados; «Arreglar
 * seleccionados» se los pide a la tarea original con «Seguir», en su misma rama.
 */
export function ReviewFindings({ run, original, onSelect }: ReviewFindingsProps) {
  // El revisor se abre mientras trabaja: la lista se monta recién cuando llega el cierre,
  // así la preselección de P1/P2 se calcula con los hallazgos reales.
  if (!run.review_of || !run.closing) return null;
  return <FindingsList key={run.finished_ms ?? 0} run={run} original={original} onSelect={onSelect} />;
}

function FindingsList({ run, original, onSelect }: ReviewFindingsProps) {
  const findings = useMemo(() => sortFindings(run.closing?.risks ?? []), [run.closing]);
  const [picked, setPicked] = useState<Set<number>>(
    () => new Set(findings.flatMap((f, i) => (f.priority === 1 || f.priority === 2 ? [i] : []))),
  );
  if (findings.length === 0) return <p className="run-findings-empty">El revisor no encontró problemas.</p>;

  const toggle = (i: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const isOriginalBusy = original?.status === "running" || original?.status === "queued";
  const fix = () => {
    const target = run.review_of;
    if (!target) return;
    const chosen = findings.filter((_, i) => picked.has(i));
    harnessFollowup(target, fixPrompt(chosen))
      .then(() => {
        toast.ok("Arreglando en la tarea original", `${chosen.length} ${chosen.length === 1 ? "hallazgo" : "hallazgos"}`);
        onSelect(target);
      })
      .catch((e: unknown) => toast.error("No pude pedírselo a la tarea", errorText(e)));
  };

  return (
    <section className="run-findings" aria-label="Hallazgos del revisor">
      <div className="run-findings-head">
        <span>Hallazgos ({findings.length})</span>
        <button type="button" className="btn btn-ghost is-small" onClick={() => setPicked(new Set(findings.map((_, i) => i)))}>
          Elegir todos
        </button>
      </div>
      <ul>
        {findings.map((f, i) => (
          <li key={`${i}-${f.text}`}>
            <label className="run-finding">
              <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} />
              {f.priority && <span className={`run-finding-p is-p${f.priority}`}>{PRIORITY_LABEL[f.priority]}</span>}
              <span className="run-finding-text">{f.text}</span>
            </label>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn-primary"
        onClick={fix}
        disabled={picked.size === 0 || !original || isOriginalBusy}
        title={!original ? "La tarea original ya no está" : isOriginalBusy ? "La tarea original está trabajando" : undefined}
      >
        <Wrench size={13} strokeWidth={1.75} aria-hidden />
        Arreglar seleccionados ({picked.size})
      </button>
    </section>
  );
}
