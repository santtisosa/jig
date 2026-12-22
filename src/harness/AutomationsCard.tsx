import { create } from "zustand";
import { CalendarClock, Pause, Play, Trash2 } from "lucide-react";

import { errorText, harnessStart, type RunSpec } from "../api";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { useConfirm } from "../ui/useConfirm";
import { Card } from "../views/ViewShell";
import {
  cadenceLabel,
  cappedSpec,
  isDue,
  loadAutomations,
  saveAutomations,
  type Automation,
  type Cadence,
} from "./automations";
import { useHarness } from "./store";

const CHECK_EVERY_MS = 60_000;

interface AutomationsStore {
  list: Automation[];
  set: (list: Automation[]) => void;
}

/** Cada cambio se guarda en localStorage enseguida. */
export const useAutomations = create<AutomationsStore>()((set) => ({
  list: loadAutomations(),
  set: (list) => {
    saveAutomations(list);
    set({ list });
  },
}));

function patch(id: string, change: Partial<Automation>): void {
  const { list, set } = useAutomations.getState();
  set(list.map((a) => (a.id === id ? { ...a, ...change } : a)));
}

export function addAutomation(spec: RunSpec, cadence: Cadence, hour: number, weekday: number): void {
  const automation: Automation = {
    id: crypto.randomUUID(),
    spec: cappedSpec(spec),
    cadence,
    hour,
    weekday,
    isEnabled: true,
    lastRunMs: Date.now(),
    lastRunId: null,
  };
  const { list, set } = useAutomations.getState();
  set([...list, automation]);
}

/** Lanza las que tocan. Si la corrida anterior sigue trabajando, saltea este horario. */
async function runDue(now: Date): Promise<void> {
  const runs = useHarness.getState().runs;
  const due = useAutomations.getState().list.filter((x) => isDue(x, now));
  // Todas se marcan antes del primer await: un error o un tic que se pisa no las relanza.
  for (const a of due) patch(a.id, { lastRunMs: now.getTime() });
  for (const a of due) {
    const previous = runs.find((r) => r.id === a.lastRunId);
    if (previous?.status === "running" || previous?.status === "queued") continue;
    try {
      const run = await harnessStart(cappedSpec(a.spec));
      patch(a.id, { lastRunId: run.id });
      toast.ok("Automatización lanzada", `${a.spec.title} · ${a.spec.project_name}`);
    } catch (e) {
      toast.error(`No pude lanzar «${a.spec.title}»`, errorText(e));
    }
  }
}

/**
 * Se monta una vez con la app y revisa cada minuto. Espera a que estén la config (Rust valida
 * las carpetas contra tus proyectos recién cuando se carga) y el tablero (para saber si la
 * corrida anterior sigue trabajando).
 */
export function startAutomations(): () => void {
  let isTicking = false;
  const tick = () => {
    if (isTicking || !useHarness.getState().isReady || !useJig.getState().config) return;
    isTicking = true;
    void runDue(new Date()).finally(() => {
      isTicking = false;
    });
  };
  const timer = setInterval(tick, CHECK_EVERY_MS);
  const offHarness = useHarness.subscribe((s, prev) => s.isReady && !prev.isReady && tick());
  const offConfig = useJig.subscribe((s, prev) => !!s.config && !prev.config && tick());
  tick();
  return () => {
    clearInterval(timer);
    offHarness();
    offConfig();
  };
}

/** Está al lado de «Pausar» y no tiene vuelta atrás: pide un segundo clic. */
function RemoveButton({ onRemove }: { onRemove: () => void }) {
  const { isConfirming, onClick } = useConfirm(onRemove);
  if (isConfirming) {
    return (
      <button type="button" className="btn btn-danger is-small" onClick={onClick}>
        ¿Borrar?
      </button>
    );
  }
  return (
    <button type="button" className="icon-btn" onClick={onClick} aria-label="Borrar" title="Borrar">
      <Trash2 size={13} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

/** Lista de automatizaciones con pausar y borrar. No aparece si no hay ninguna. */
export function AutomationsCard() {
  const list = useAutomations((s) => s.list);
  if (list.length === 0) return null;
  const remove = (id: string) => useAutomations.getState().set(list.filter((a) => a.id !== id));
  return (
    <Card title="Automatizaciones" hint="Corren solas mientras Jig está abierto; si estaba cerrado, una vez al abrir.">
      <ul className="automations">
        {list.map((a) => (
          <li key={a.id} className={a.isEnabled ? "" : "is-paused"}>
            <CalendarClock size={14} strokeWidth={1.75} aria-hidden />
            <div className="automation-text">
              <span className="automation-title">{a.spec.title}</span>
              <span className="automation-meta">
                {cadenceLabel(a)} · {a.spec.project_name} · hasta US$ {a.spec.budget_usd}
                {a.isEnabled ? "" : " · En pausa"}
              </span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => patch(a.id, { isEnabled: !a.isEnabled, lastRunMs: Date.now() })}
              aria-label={a.isEnabled ? "Pausar" : "Reanudar"}
              title={a.isEnabled ? "Pausar" : "Reanudar"}
            >
              {a.isEnabled ? <Pause size={13} strokeWidth={1.75} /> : <Play size={13} strokeWidth={1.75} />}
            </button>
            <RemoveButton onRemove={() => remove(a.id)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
