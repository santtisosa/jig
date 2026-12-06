import type { ClaudeStats, TokenTotals } from "../api";

export const EMPTY: TokenTotals = { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0, messages: 0 };

export function addTotals(a: TokenTotals, b: TokenTotals): TokenTotals {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cache_read: a.cache_read + b.cache_read,
    cache_write: a.cache_write + b.cache_write,
    cost: a.cost + b.cost,
    messages: a.messages + b.messages,
  };
}

/** `2026-12-05T22` (UTC) → instante. */
export function hourToDate(key: string): Date {
  return new Date(`${key}:00:00Z`);
}

/** `YYYY-MM-DD` en tu zona horaria. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Totales por día local de los últimos `days` días (incluye días en cero). */
export function dailyTotals(hours: ClaudeStats["hours"], days: number, now = new Date()): Array<{ day: string; t: TokenTotals }> {
  const byDay = new Map<string, TokenTotals>();
  for (const [key, t] of Object.entries(hours)) {
    const day = localDay(hourToDate(key));
    byDay.set(day, addTotals(byDay.get(day) ?? EMPTY, t));
  }
  const out: Array<{ day: string; t: TokenTotals }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const day = localDay(d);
    out.push({ day, t: byDay.get(day) ?? EMPTY });
  }
  return out;
}

/** Suma de los últimos `days` días (1 = hoy). */
export function sinceDays(hours: ClaudeStats["hours"], days: number, now = new Date()): TokenTotals {
  return dailyTotals(hours, days, now).reduce((acc, d) => addTotals(acc, d.t), EMPTY);
}

/** Mensajes por día de la semana (0 = domingo) × hora local. */
export function weekGrid(hours: ClaudeStats["hours"]): number[][] {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const [key, t] of Object.entries(hours)) {
    const d = hourToDate(key);
    grid[d.getDay()][d.getHours()] += t.messages;
  }
  return grid;
}

/** `claude-opus-5-5` → `Opus 5.5`. */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id);
  if (!m) return id;
  const family = m[1][0].toUpperCase() + m[1].slice(1);
  return m[3] ? `${family} ${m[2]}.${m[3]}` : `${family} ${m[2]}`;
}

export function money(usd: number): string {
  if (usd >= 1000) return `US$ ${Math.round(usd).toLocaleString("es-UY")}`;
  if (usd >= 10) return `US$ ${usd.toFixed(0)}`;
  return `US$ ${usd.toFixed(2).replace(".", ",")}`;
}

/** 1234567 → `1,2 M`. */
export function compact(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(".", ",")} B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(".", ",")} M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(".", ",")} k`;
  return String(n);
}

/** Cuántos días seguidos (hasta hoy o ayer) con al menos un mensaje. */
export function streak(hours: ClaudeStats["hours"], now = new Date()): number {
  const days = dailyTotals(hours, 400, now);
  let i = days.length - 1;
  if (days[i].t.messages === 0) i -= 1;
  let n = 0;
  for (; i >= 0 && days[i].t.messages > 0; i--) n += 1;
  return n;
}
