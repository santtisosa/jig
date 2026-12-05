/**
 * Búsqueda difusa estilo ⌘P: las letras de la consulta tienen que aparecer en
 * orden. Puntúa más los matches consecutivos, al inicio de palabra y en el
 * nombre del archivo (no en la carpeta).
 */
export interface FuzzyMatch {
  score: number;
  /** Índices de `text` que coinciden, para resaltarlos. */
  indices: number[];
}

const BOUNDARY = /[/\-_. ]/;

/** Bonus por encontrar toda la consulta dentro del nombre del archivo. */
const NAME_BONUS = 12;

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, indices: [] };
  const nameStart = text.lastIndexOf("/") + 1;
  // El match "greedy" toma la primera letra que aparece (ej. la t de "components");
  // probar primero solo el nombre evita que una carpeta le gane al archivo.
  if (nameStart > 0) {
    const inName = scoreFrom(q, text, nameStart);
    if (inName) return { score: inName.score + NAME_BONUS, indices: inName.indices };
  }
  return scoreFrom(q, text, 0);
}

function scoreFrom(q: string, text: string, start: number): FuzzyMatch | null {
  const t = text.toLowerCase();
  const nameStart = text.lastIndexOf("/") + 1;
  const indices: number[] = [];
  let score = 0;
  let from = start;
  for (const ch of q) {
    const at = t.indexOf(ch, from);
    if (at < 0) return null;
    const previous = indices[indices.length - 1];
    if (previous === at - 1) score += 6;
    if (at === 0 || BOUNDARY.test(text[at - 1])) score += 4;
    if (at >= nameStart) score += 2;
    score -= Math.min(at - from, 6) * 0.15;
    indices.push(at);
    from = at + 1;
  }
  // A igual puntaje, ganan las rutas más cortas.
  return { score: score - text.length * 0.01, indices };
}

export interface Ranked<T> {
  item: T;
  match: FuzzyMatch;
}

export function fuzzyRank<T>(
  items: readonly T[],
  query: string,
  textOf: (item: T) => string,
  limit = 50,
): Ranked<T>[] {
  const ranked: Ranked<T>[] = [];
  for (const item of items) {
    const match = fuzzyMatch(query, textOf(item));
    if (match) ranked.push({ item, match });
  }
  ranked.sort((a, b) => b.match.score - a.match.score);
  return ranked.slice(0, limit);
}
