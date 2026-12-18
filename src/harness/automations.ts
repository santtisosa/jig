import type { RunSpec } from "../api";

/**
 * Automatizaciones (Raycast Agents): una tarea del Harness que se relanza sola a una hora.
 * Viven en localStorage y las corre Jig mientras está abierto; si a la hora estaba cerrado,
 * corre una vez al abrir (nunca varias por las que se perdió).
 */
export type Cadence = "daily" | "weekdays" | "weekly";

export interface Automation {
  id: string;
  spec: RunSpec;
  cadence: Cadence;
  /** Hora local, 0–23. */
  hour: number;
  /** Solo para "weekly": 0 = domingo. */
  weekday: number;
  isEnabled: boolean;
  /** Cuándo se lanzó por última vez (o se creó: no corre apenas la creás). */
  lastRunMs: number;
  lastRunId: string | null;
}

/** Tope por corrida automática: nadie la mira mientras gasta. */
export const MAX_AUTOMATION_BUDGET_USD = 2;
const KEY = "jig.harness.automations";
const LOOKBACK_DAYS = 8;

/** El último horario programado que ya pasó (o null si no hubo en la última semana). */
export function lastSlot(a: Pick<Automation, "cadence" | "hour" | "weekday">, now: Date): number | null {
  for (let back = 0; back < LOOKBACK_DAYS; back++) {
    const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, a.hour, 0, 0, 0);
    if (slot.getTime() > now.getTime()) continue;
    const day = slot.getDay();
    if (a.cadence === "weekdays" && (day === 0 || day === 6)) continue;
    if (a.cadence === "weekly" && day !== a.weekday) continue;
    return slot.getTime();
  }
  return null;
}

/** Le toca correr: está activa y su último horario es posterior a la última corrida. */
export function isDue(a: Automation, now: Date): boolean {
  const slot = lastSlot(a, now);
  return a.isEnabled && slot !== null && slot > a.lastRunMs;
}

export function cadenceLabel(a: Pick<Automation, "cadence" | "hour" | "weekday">): string {
  const at = `a las ${String(a.hour).padStart(2, "0")}:00`;
  if (a.cadence === "daily") return `Todos los días ${at}`;
  if (a.cadence === "weekdays") return `Días hábiles ${at}`;
  const days = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  return `Los ${days[a.weekday] ?? "lunes"} ${at}`;
}

function isAutomation(v: unknown): v is Automation {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Partial<Automation>;
  return (
    typeof a.id === "string" &&
    typeof a.spec?.prompt === "string" &&
    (a.cadence === "daily" || a.cadence === "weekdays" || a.cadence === "weekly") &&
    Number.isInteger(a.hour) &&
    typeof a.lastRunMs === "number"
  );
}

export function loadAutomations(storage: Pick<Storage, "getItem"> = localStorage): Automation[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isAutomation) : [];
  } catch {
    return [];
  }
}

export function saveAutomations(list: readonly Automation[], storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(KEY, JSON.stringify(list));
}

/** El presupuesto de una automatización nunca pasa el tope, aunque el formulario diga más. */
export function cappedSpec(spec: RunSpec): RunSpec {
  return { ...spec, budget_usd: Math.min(spec.budget_usd, MAX_AUTOMATION_BUDGET_USD) };
}

