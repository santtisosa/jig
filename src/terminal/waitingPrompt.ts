/**
 * ¿La pantalla de Claude está esperando una respuesta tuya? (menú de cuenta,
 * permiso, "Do you want to…", selección de opción). Se lee el pie de los
 * diálogos de Claude Code; si cambia el texto en una versión futura, simplemente
 * no se detecta y el estado cae a "con actividad".
 */

/** Pies de los diálogos de Claude Code: solo aparecen con uno abierto. */
const FOOTER = /Enter to confirm|Esc to (?:cancel|exit|go back)/i;
/** Preguntas de los diálogos. Claude también las escribe en sus respuestas: solas no alcanzan. */
const QUESTION = /Do you want to |Would you like to /i;
/** Línea separadora de los diálogos (────). */
const RULE = /^[─━-]{12,}$/;
/** Opciones del menú: "❯ Exit", "1. Yes", "2. No, and tell Claude…". */
const OPTION = /^(?:[❯›>]\s*)?\d+\.\s|^[❯›>]\s/;
/** La opción marcada de un menú numerado ("❯ 1. Yes"): una lista en una respuesta no lleva cursor. */
const SELECTED = /^[❯›]\s*\d+\.\s/;
const MAX_TITLE = 80;

function lastIndex(rows: string[], test: (l: string) => boolean): number {
  for (let i = rows.length - 1; i >= 0; i--) if (test(rows[i])) return i;
  return -1;
}

/** Dónde termina el diálogo: su pie o, si no lo dibuja, la pregunta que tiene un menú debajo. */
function dialogEnd(rows: string[]): number {
  const footerAt = lastIndex(rows, (l) => FOOTER.test(l));
  if (footerAt !== -1) return footerAt;
  const questionAt = lastIndex(rows, (l) => QUESTION.test(l));
  return questionAt !== -1 && rows.slice(questionAt + 1).some((l) => SELECTED.test(l)) ? questionAt : -1;
}

/** Devuelve el título del diálogo ("" si no se encuentra) o `null` si no hay diálogo. */
export function detectWaiting(lines: string[]): string | null {
  const rows = lines.map((l) => l.trim()).filter(Boolean);
  const footerAt = dialogEnd(rows);
  if (footerAt === -1) return null;
  // El diálogo empieza después del último separador por encima del pie.
  const ruleAt = lastIndex(rows.slice(0, footerAt), (l) => RULE.test(l));
  const block = rows.slice(ruleAt + 1, footerAt + 1);
  const question = block.find((l) => /\?$/.test(l) && !OPTION.test(l));
  const heading = block.find((l) => !OPTION.test(l) && !FOOTER.test(l));
  const title = question ?? heading ?? "";
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}
