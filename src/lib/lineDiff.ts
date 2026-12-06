/**
 * Diff de líneas (Myers, O(ND)) para las marcas del margen del editor: qué
 * líneas del texto nuevo se agregaron o modificaron y dónde se borraron otras.
 */
export type GutterKind = "added" | "modified" | "deleted";

export interface GutterMark {
  kind: GutterKind;
  /** Líneas 1-based del texto nuevo. Para "deleted", la línea donde estaban (inicio = fin). */
  startLine: number;
  endLine: number;
}

/**
 * Por arriba de esto se corta: un archivo reescrito entero no necesita marcas
 * finas, y el trace de Myers crece con distancia × tamaño (memoria y tiempo).
 */
const MAX_EDIT_DISTANCE = 1500;
const MAX_TOTAL_LINES = 20_000;

type Op = "equal" | "insert" | "delete";

function myers(a: string[], b: string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  if (n + m > MAX_TOTAL_LINES || Math.abs(n - m) > MAX_EDIT_DISTANCE) return null;
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(next);
        return backtrack(trace, n, m, offset);
      }
    }
    v = next;
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number, offset: number): Op[] {
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
    const v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push("equal");
      x--;
      y--;
    }
    if (d > 0) ops.push(x === prevX ? "insert" : "delete");
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push("equal");
    x--;
    y--;
  }
  return ops.reverse();
}

export function gutterMarks(before: string, after: string): GutterMark[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const ops = myers(a, b);
  if (!ops) return [];
  const marks: GutterMark[] = [];
  let line = 1; // línea actual en `after`
  let i = 0;
  while (i < ops.length) {
    if (ops[i] === "equal") {
      line++;
      i++;
      continue;
    }
    // Un bloque contiguo de cambios: borrados y/o insertados.
    let deleted = 0;
    let inserted = 0;
    while (i < ops.length && ops[i] !== "equal") {
      if (ops[i] === "delete") deleted++;
      else inserted++;
      i++;
    }
    if (inserted === 0) {
      marks.push({ kind: "deleted", startLine: Math.max(1, line - 1), endLine: Math.max(1, line - 1) });
    } else {
      marks.push({ kind: deleted > 0 ? "modified" : "added", startLine: line, endLine: line + inserted - 1 });
      line += inserted;
    }
  }
  return marks;
}
