import type { Terminal } from "@xterm/xterm";

import type { ScrolledSelection } from "./scrolledSelection";

/** Marcos y bloques que dibujan las apps: una fila de tabla nunca continúa en la siguiente. */
const BOX = /[\u2500-\u259f]/;
/** "- ", "• ", "❯ ", "1. ": empieza algo nuevo. */
const MARKER = /^\s*(?:[-*•●⏺❯>]|\d+[.)])\s+/;

/** Saca el relleno del final de la última fila, sin comerse los saltos anteriores. */
const trimRow = (text: string): string => text.replace(/[ \t]+$/, "");
const indentOf = (row: string): number => row.length - row.trimStart().length;

/**
 * Qué va entre dos filas que el programa dibujó por separado: "\n" si son dos líneas, o " " / ""
 * si es una sola que se cortó por falta de lugar.
 * - Claude corta entre palabras: si la palabra siguiente no entraba, es la misma línea. Una fila
 *   llena se une sin espacio solo si las dos puntas juntas son una palabra más ancha que el panel.
 * - Un shell corta en la última columna, donde caiga: solo se unen las filas llenas.
 * ponytail: es una deducción. Dos líneas de Claude del mismo margen, la primera casi del ancho
 * del panel, se unen; su botón "Copy" tiene el original.
 */
export function joinerOf(row: string, next: string, cols: number, isClaude: boolean): "\n" | " " | "" {
  if (!row.trim() || !next.trim() || BOX.test(row) || BOX.test(next)) return "\n";
  const isFull = row.length >= cols;
  if (!isClaude) return isFull ? "" : "\n";
  const textStart = MARKER.exec(row)?.[0].length ?? indentOf(row);
  if (MARKER.test(next) || indentOf(next) > textStart) return "\n";
  const lastWord = row.split(/\s+/).pop() ?? "";
  const nextWord = next.trim().split(/\s+/)[0];
  if (isFull) return lastWord.length + nextWord.length > cols - indentOf(row) ? "" : " ";
  return row.length + 1 + nextWord.length > cols ? " " : "\n";
}

/**
 * El texto seleccionado, como se lee en pantalla. `term.getSelection()` no sirve acá: al
 * angostar el panel xterm deja las filas con su ancho viejo y copia también las celdas que ya
 * no se ven, además de los espacios con que las apps rellenan cada fila.
 * `scrolled`: la selección que se movió con la historia de herdr; tiene filas que xterm ya no.
 */
export function selectedText(term: Terminal, isClaude: boolean, scrolled: ScrolledSelection | null = null): string {
  const range = scrolled?.range() ?? term.getSelectionPosition();
  if (!range) return "";
  const { start, end } = range;
  const buffer = term.buffer.active;
  // Fuera de la pantalla alternativa xterm ya sabe qué filas cortó él (`isWrapped`).
  const isPainted = isClaude || scrolled !== null || buffer.type === "alternate";
  const cells = (y: number, from: number, to: number) =>
    scrolled ? scrolled.read(y, from, to) : (buffer.getLine(y)?.translateToString(false, from, to) ?? "");
  const read = (y: number, from = 0, to = term.cols) => cells(y, from, Math.min(to, term.cols)).replace(/\u00a0/g, " ");

  let text = "";
  for (let y = start.y; y <= end.y; y++) {
    const part = read(y, y === start.y ? start.x : 0, y === end.y ? end.x : term.cols);
    if (y === start.y) text = part;
    else if (!scrolled && buffer.getLine(y)?.isWrapped) text += part;
    else {
      const joiner = isPainted ? joinerOf(read(y - 1).trimEnd(), read(y).trimEnd(), term.cols, isClaude) : "\n";
      const isSameLine = joiner !== "\n";
      // En un shell, el espacio con que arranca la fila es parte del comando.
      text = trimRow(text) + joiner + (isSameLine && isClaude ? part.trimStart() : part);
    }
  }
  return trimRow(text);
}
