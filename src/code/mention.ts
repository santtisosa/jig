import { isInside, relative } from "../lib/paths";
import { useJig } from "../store";
import { mentionText, sendToClaude } from "../terminal/registry";
import { monaco } from "./monaco";
import { clipSnippet, useReview } from "./review";

/** Espera a que la terminal del proyecto esté lista (arranque perezoso): hasta 8 s. */
const RETRY_EVERY_MS = 250;
const RETRY_LIMIT = 32;

/**
 * Escribe en el input de Claude una referencia al archivo (y a las líneas
 * seleccionadas). No manda Enter: el usuario completa la pregunta.
 */
export function mentionInClaude(filePath: string, selection?: { start: number; end: number }): void {
  const s = useJig.getState();
  const projects = s.config?.projects ?? [];
  // El proyecto activo si contiene el archivo; si no, el más específico (ruta más larga).
  const active = projects.find((p) => p.name === s.activeProject && isInside(filePath, p.path));
  const project =
    active ??
    projects.filter((p) => isInside(filePath, p.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (!project) return;
  const text = mentionText(relative(filePath, project.path), selection?.start, selection?.end);
  // Se muestra el proyecto: escribir en una terminal oculta no serviría de nada.
  s.activate(project.name);
  let attempts = 0;
  const trySend = () => {
    if (sendToClaude(project.path, text)) return;
    attempts += 1;
    if (attempts < RETRY_LIMIT) setTimeout(trySend, RETRY_EVERY_MS);
    else console.warn("[mention] la terminal de", project.name, "no respondió");
  };
  trySend();
}

/** Acciones de Monaco (⌘I mencionar, ⌘⇧M comentar) para cualquier editor de código. */
export function addMentionAction(editor: monaco.editor.IStandaloneCodeEditor, filePath: string): monaco.IDisposable {
  const comment = editor.addAction({
    id: "jig.comment-for-claude",
    label: "Comentar para Claude",
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyM],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 0.5,
    run: (ed) => {
      const sel = ed.getSelection();
      const model = ed.getModel();
      if (!sel || !model) return;
      const start = sel.startLineNumber;
      const end = sel.isEmpty() ? start : sel.endLineNumber;
      const snippet = sel.isEmpty() ? model.getLineContent(start) : model.getValueInRange(sel);
      useReview.getState().setPending({ path: filePath, start, end, snippet: clipSnippet(snippet) });
    },
  });
  const mention = editor.addAction({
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
  return {
    dispose: () => {
      comment.dispose();
      mention.dispose();
    },
  };
}
