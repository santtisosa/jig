/**
 * Layout de terminales split: árbol binario puro (sin React). Los rectángulos salen en
 * fracciones del área (0..1) para que la vista los posicione en absoluto: así mover un
 * panel solo cambia su rectángulo y la terminal no se desmonta (no se mata el proceso).
 */

/** `row` = lado a lado (divisor vertical); `col` = uno arriba del otro. */
export type SplitDir = "row" | "col";
export type Side = "left" | "right" | "top" | "bottom";

export type SplitNode =
  | { kind: "leaf"; id: string }
  | { kind: "split"; dir: SplitDir; ratio: number; a: SplitNode; b: SplitNode };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Divisor de un split: `path` lo ubica en el árbol ("a"/"b" desde la raíz). */
export interface Divider {
  path: string;
  dir: SplitDir;
  /** Rectángulo del split entero (para convertir px del arrastre en proporción). */
  rect: Rect;
  ratio: number;
}

export interface SplitLayout {
  leaves: Record<string, Rect>;
  dividers: Divider[];
}

/** Hoja de la terminal de Claude (no se cierra, sí se mueve). */
export const MAIN_PANE = "main";
// ponytail: tope fijo por los contextos WebGL del webview (cada panel visible usa uno);
// subirlo si hace falta compartiendo WebGL solo con el panel con foco.
export const MAX_SPLITS = 6;

/** Ningún panel baja del 10% de su split (nunca queda en 0×0). */
const MIN_RATIO = 0.1;

export const leaf = (id: string): SplitNode => ({ kind: "leaf", id });

export function leafIds(node: SplitNode): string[] {
  return node.kind === "leaf" ? [node.id] : [...leafIds(node.a), ...leafIds(node.b)];
}

/** Reemplaza la hoja `targetId` por un split con `newId` del lado `side`. */
export function insertBeside(node: SplitNode, targetId: string, newId: string, side: Side): SplitNode {
  if (node.kind === "leaf") {
    if (node.id !== targetId) return node;
    const dir: SplitDir = side === "left" || side === "right" ? "row" : "col";
    const isFirst = side === "left" || side === "top";
    return { kind: "split", dir, ratio: 0.5, a: isFirst ? leaf(newId) : node, b: isFirst ? node : leaf(newId) };
  }
  return { ...node, a: insertBeside(node.a, targetId, newId, side), b: insertBeside(node.b, targetId, newId, side) };
}

/** Saca la hoja `id`; su hermano ocupa el lugar del split. `null` si era la única. */
export function removeLeaf(node: SplitNode, id: string): SplitNode | null {
  if (node.kind === "leaf") return node.id === id ? null : node;
  const a = removeLeaf(node.a, id);
  const b = removeLeaf(node.b, id);
  if (!a) return b;
  if (!b) return a;
  return { ...node, a, b };
}

/** Mueve la hoja `id` al lado `side` de `targetId`. Sobre sí misma no hace nada. */
export function moveLeaf(node: SplitNode, id: string, targetId: string, side: Side): SplitNode {
  if (id === targetId) return node;
  const ids = leafIds(node);
  if (!ids.includes(id) || !ids.includes(targetId)) return node;
  const without = removeLeaf(node, id);
  return without ? insertBeside(without, targetId, id, side) : node;
}

export function setRatio(node: SplitNode, path: string, ratio: number): SplitNode {
  if (node.kind === "leaf") return node;
  if (path === "") return { ...node, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio)) };
  const [head, rest] = [path[0], path.slice(1)];
  return head === "a" ? { ...node, a: setRatio(node.a, rest, ratio) } : { ...node, b: setRatio(node.b, rest, ratio) };
}

export function layoutOf(node: SplitNode, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }, path = ""): SplitLayout {
  if (node.kind === "leaf") return { leaves: { [node.id]: rect }, dividers: [] };
  const [ra, rb] =
    node.dir === "row"
      ? [
          { ...rect, w: rect.w * node.ratio },
          { ...rect, x: rect.x + rect.w * node.ratio, w: rect.w * (1 - node.ratio) },
        ]
      : [
          { ...rect, h: rect.h * node.ratio },
          { ...rect, y: rect.y + rect.h * node.ratio, h: rect.h * (1 - node.ratio) },
        ];
  const la = layoutOf(node.a, ra, `${path}a`);
  const lb = layoutOf(node.b, rb, `${path}b`);
  return {
    leaves: { ...la.leaves, ...lb.leaves },
    dividers: [{ path, dir: node.dir, rect, ratio: node.ratio }, ...la.dividers, ...lb.dividers],
  };
}

/** Lado de `rect` más cercano al punto (x, y), en proporción a su tamaño. */
export function sideAt(rect: Rect, x: number, y: number): Side {
  const distances: [Side, number][] = [
    ["left", (x - rect.x) / rect.w],
    ["right", (rect.x + rect.w - x) / rect.w],
    ["top", (y - rect.y) / rect.h],
    ["bottom", (rect.y + rect.h - y) / rect.h],
  ];
  return distances.reduce((best, d) => (d[1] < best[1] ? d : best))[0];
}
