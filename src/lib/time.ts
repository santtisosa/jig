import { useEffect, useState } from "react";

/** "hace 3 minutos", "ayer"… en español. */
const RELATIVE = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["week", 604_800_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export function relativeTime(ms: number, now = Date.now()): string {
  const diff = ms - now;
  for (const [unit, size] of UNITS) {
    if (Math.abs(diff) >= size) return RELATIVE.format(Math.round(diff / size), unit);
  }
  return "recién";
}

const SHORT_UNITS: Array<[string, number]> = [
  ["a", 31_536_000_000],
  ["mes", 2_592_000_000],
  ["sem", 604_800_000],
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["min", 60_000],
];

/** "4 min", "2 h", "3 d": hace cuánto, para filas angostas (el texto largo va en el title). */
export function shortAgo(ms: number, now = Date.now()): string {
  const ago = now - ms;
  for (const [unit, size] of SHORT_UNITS) {
    if (ago >= size) return `${Math.floor(ago / size)} ${unit}`;
  }
  return "ahora";
}

/** `resets_at` de Claude: epoch en segundos (o ms) o ISO. `null` si no se entiende. */
export function parseInstant(value: string | null | undefined): number | null {
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    return n > 1e12 ? n : n * 1000;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

const TICK_MS = 1000;

/** La hora actual, refrescada cada segundo o cada `tickMs` (contadores de «hace cuánto»). */
export function useNow(tickMs = TICK_MS): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, [tickMs]);
  return now;
}
