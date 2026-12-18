/** Hallazgo del agente revisor: «P1 archivo:línea — qué falla — corrección». */
export interface Finding {
  /** 1 rompe algo, 2 importante, 3 menor; null si el revisor no puso prioridad. */
  priority: 1 | 2 | 3 | null;
  text: string;
}

const PRIORITY = /^\s*\[?P([123])\]?[\s:.-]*/i;

export function parseFinding(raw: string): Finding {
  const match = PRIORITY.exec(raw);
  if (!match) return { priority: null, text: raw.trim() };
  return { priority: Number(match[1]) as 1 | 2 | 3, text: raw.slice(match[0].length).trim() };
}

/** Ordenados por prioridad (sin prioridad al final), estable dentro de cada una. */
export function sortFindings(risks: readonly string[]): Finding[] {
  return risks
    .map(parseFinding)
    .filter((f) => f.text.length > 0)
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.priority ?? 4) - (b.f.priority ?? 4) || a.i - b.i)
    .map(({ f }) => f);
}

/** Pedido para la tarea original con los hallazgos elegidos. */
export function fixPrompt(findings: readonly Finding[]): string {
  const lines = findings.map((f) => `- ${f.priority ? `P${f.priority} ` : ""}${f.text}`);
  return [
    "Un revisor encontró esto en tus cambios. Arreglá cada punto con el cambio más chico posible,",
    "corré los tests que correspondan y contá qué hiciste con cada uno (o por qué no aplica):",
    "",
    ...lines,
  ].join("\n");
}
