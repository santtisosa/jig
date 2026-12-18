/**
 * Frecency de la paleta (como Raycast): lo que usás seguido y hace poco sube.
 * Cada uso suma 1 y el total se reduce a la mitad cada `HALF_LIFE_MS`.
 */
export interface FrecencyEntry {
  /** Puntaje ya decaído al momento `at`. */
  score: number;
  at: number;
}

export type FrecencyStore = Readonly<Record<string, FrecencyEntry>>;

const HALF_LIFE_MS = 3 * 24 * 60 * 60 * 1000;
/** Tope de ids guardados: los de menor puntaje se descartan. */
const MAX_ENTRIES = 200;
/** Lo que más puede sumar la frecency a un resultado de búsqueda (un match bueno vale ~20-40). */
const MAX_SEARCH_BONUS = 8;
const STORAGE_KEY = "jig.palette.frecency";

export function decayed(entry: FrecencyEntry, now: number): number {
  return entry.score * 0.5 ** (Math.max(0, now - entry.at) / HALF_LIFE_MS);
}

/** Store nuevo con un uso más de `id`; recorta los de menor puntaje si se pasa del tope. */
export function bump(store: FrecencyStore, id: string, now: number): FrecencyStore {
  const previous = store[id];
  const next: Record<string, FrecencyEntry> = {
    ...store,
    [id]: { score: (previous ? decayed(previous, now) : 0) + 1, at: now },
  };
  const ids = Object.keys(next);
  if (ids.length <= MAX_ENTRIES) return next;
  const keep = ids
    .sort((a, b) => decayed(next[b], now) - decayed(next[a], now))
    .slice(0, MAX_ENTRIES);
  return Object.fromEntries(keep.map((k) => [k, next[k]]));
}

/** Bonus para sumar al puntaje difuso: crece con el uso pero no tapa a un match mejor. */
export function searchBonus(store: FrecencyStore, id: string, now: number): number {
  const entry = store[id];
  if (!entry) return 0;
  return Math.min(MAX_SEARCH_BONUS, Math.log2(1 + decayed(entry, now)) * 3);
}

/** Los `limit` ids más usados entre `candidates`, del más al menos. */
export function topIds(store: FrecencyStore, candidates: readonly string[], now: number, limit: number): string[] {
  return candidates
    .filter((id) => store[id])
    .sort((a, b) => decayed(store[b], now) - decayed(store[a], now))
    .slice(0, limit);
}

export function loadFrecency(): FrecencyStore {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    const valid = Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, FrecencyEntry] => {
        const v = entry[1] as Partial<FrecencyEntry> | null;
        return typeof v?.score === "number" && typeof v?.at === "number";
      },
    );
    return Object.fromEntries(valid);
  } catch {
    // Dato corrupto: se arranca de cero (solo afecta el orden de la paleta).
    return {};
  }
}

export function recordUse(id: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bump(loadFrecency(), id, Date.now())));
  } catch (e) {
    console.warn("[palette] no pude guardar la frecency", e);
  }
}
