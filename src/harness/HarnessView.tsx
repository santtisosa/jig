import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup } from "motion/react";

import { errorText, harnessDone, type HarnessRun } from "../api";
import { useNow } from "../lib/time";
import { KeyBar, type KeyHint } from "../ui/primitives";
import { toast } from "../ui/toast";
import { Stat, ViewShell } from "../views/ViewShell";
import { AutomationsCard } from "./AutomationsCard";
import { useBoardKeys } from "./boardKeys";
import { focusPrompt, LaunchCard } from "./LaunchCard";
import { openRunInJig } from "./open";
import { RunCard } from "./RunCard";
import { RunDetail } from "./RunDetail";
import { REVIEW_STATUSES, useHarness } from "./store";
import "./harness.css";

const DAY_MS = 86_400_000;

interface Column {
  id: string;
  title: string;
  statuses: HarnessRun["status"][];
  empty: string;
}

const COLUMNS: Column[] = [
  {
    id: "active",
    title: "En curso",
    statuses: ["running", "queued"],
    empty: "Nada corriendo.",
  },
  {
    id: "review",
    title: "Para revisar",
    statuses: REVIEW_STATUSES,
    empty: "Cuando una tarea termina, aparece acá.",
  },
  {
    id: "done",
    title: "Listas",
    statuses: ["done"],
    empty: "Las que ya revisaste.",
  },
];

/** Tareas para agentes que trabajan solos, cada uno en su rama. */
export function HarnessView() {
  const runs = useHarness((s) => s.runs);
  const isReady = useHarness((s) => s.isReady);
  const watchError = useHarness((s) => s.error);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const now = useNow();
  const selected = runs.find((r) => r.id === selectedId) ?? null;
  const today = useMemo(
    () => runs.filter((r) => r.created_ms > now - DAY_MS),
    [runs, now],
  );
  const spentToday = today.reduce((n, r) => n + r.cost_usd, 0);
  const count = (status: HarnessRun["status"]) =>
    runs.filter((r) => r.status === status).length;
  const ids = useMemo(
    () => COLUMNS.flatMap((col) => runs.filter((r) => col.statuses.includes(r.status))).map((r) => r.id),
    [runs],
  );
  const isActive = selected?.status === "running" || selected?.status === "queued";
  const canMarkDone = selected?.status === "review";
  useBoardKeys({
    ids,
    selectedId,
    select: setSelectedId,
    onCreate: focusPrompt,
    onPrimary: () => selected && !isActive && void openRunInJig(selected),
    onSecondary: () =>
      selected && canMarkDone && void harnessDone(selected.id).catch((e: unknown) => toast.error("No pude marcarla como lista", errorText(e))),
  });
  // La tarjeta elegida con el teclado siempre queda a la vista.
  useEffect(() => {
    if (selectedId) document.querySelector(`[data-run="${selectedId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  const keyHints: KeyHint[] = [
    { label: "Moverse", keys: "↑↓" },
    ...(selected && !isActive ? [{ label: selected.worktree ? "Revisar en Jig" : "Ir al proyecto", keys: "↵" }] : []),
    ...(canMarkDone ? [{ label: "Marcar como lista", keys: "⌘↵" }] : []),
    ...(selected ? [{ label: "Cerrar", keys: "esc" }] : [{ label: "Nueva tarea", keys: "N" }]),
  ];

  return (
    <ViewShell
      title="Harness"
      pattern="waves"
      subtitle="Agentes que trabajan solos, cada uno en su rama y con presupuesto. Vos revisás y decidís."
      footer={<KeyBar hint={selected ? selected.title : "Elegí una tarea con ↑↓"} keys={keyHints} />}
    >
      <div className="stats">
        <Stat
          label="Trabajando"
          value={count("running")}
          detail={`${count("queued")} en cola · hasta 3 a la vez`}
        />
        <Stat
          label="Para revisar"
          value={runs.filter((r) => REVIEW_STATUSES.includes(r.status)).length}
          detail="Abrilas en Jig para ver el diff"
        />
        <Stat
          label="Gasto de hoy"
          value={`US$ ${spentToday.toFixed(2).replace(".", ",")}`}
          detail={`${today.length} tareas en 24 h`}
        />
      </div>
      <LaunchCard />
      <div className={`harness-board ${selected ? "has-detail" : ""}`}>
        {/* Una tarjeta que cambia de columna se desliza a su lugar nuevo (layoutId). */}
        <LayoutGroup>
          <div className="harness-columns">
            {COLUMNS.map((col) => {
              const items = runs.filter((r) => col.statuses.includes(r.status));
              return (
                <section
                  key={col.id}
                  className="harness-column"
                  aria-label={col.title}
                >
                  <h2 className="harness-column-title">
                    {col.title}
                    <span className="tabular">{items.length}</span>
                  </h2>
                  {items.length === 0 && (
                    <p className="harness-empty">
                      ┊ {watchError ? `No pude leer las tareas: ${watchError}` : isReady ? col.empty : "Cargando…"}
                    </p>
                  )}
                  <AnimatePresence initial={false}>
                    {items.map((run) => (
                      <RunCard
                        key={run.id}
                        run={run}
                        now={now}
                        isSelected={run.id === selectedId}
                        onSelect={() =>
                          setSelectedId(run.id === selectedId ? null : run.id)
                        }
                      />
                    ))}
                  </AnimatePresence>
                </section>
              );
            })}
          </div>
        </LayoutGroup>
        <AnimatePresence mode="wait">
          {selected && (
            <RunDetail
              key={selected.id}
              run={selected}
              original={selected.review_of ? runs.find((r) => r.id === selected.review_of) : undefined}
              onSelect={setSelectedId}
            />
          )}
        </AnimatePresence>
      </div>
      <AutomationsCard />
    </ViewShell>
  );
}
