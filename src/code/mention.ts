import { isInside, relative } from "../lib/paths";
import { useJig } from "../store";
import { mentionText, sendToClaude } from "../terminal/registry";
import { monaco } from "./monaco";

/** Reintento si la terminal del proyecto todavía no estaba abierta (arranque perezoso). */
const RETRY_MS = 1500;

/**
 * Escribe en el input de Claude una referencia al archivo (y a las líneas
 * seleccionadas). No manda Enter: el usuario completa la pregunta.
 */
export function mentionInClaude(filePath: string, selection?: { start: number; end: number }): void {
  const s = useJig.getState();
  const project = s.config?.projects.find((p) => isInside(filePath, p.path));
  if (!project) return;
  const text = mentionText(relative(filePath, project.path), selection?.start, selection?.end);
  if (sendToClaude(project.path, text)) return;
  s.activate(project.name);
  setTimeout(() => sendToClaude(project.path, text), RETRY_MS);
}

/** Acción de Monaco (⌘I y menú contextual) para cualquier editor de código. */
export function addMentionAction(editor: monaco.editor.IStandaloneCodeEditor, filePath: string): monaco.IDisposable {
  return editor.addAction({
    id: "jig.mention-in-claude",
    label: "Mencionar en Claude",
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 0,
    run: (ed) => {
      const sel = ed.getSelection();
      const hasRange = sel && !sel.isEmpty();
      mentionInClaude(filePath, hasRange ? { start: sel.startLineNumber, end: sel.endLineNumber } : undefined);
    },
  });
}
