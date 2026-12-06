import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/language/json/json.worker?worker";
import cssWorker from "monaco-editor/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/language/html/html.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";

// Monaco empaquetado (sin CDN): la app tiene que andar offline.
self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === "json") return new jsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new cssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

export const JIG_THEME = "jig";

// Colores = tokens OKLCH convertidos a hex (Monaco no entiende oklch()).
monaco.editor.defineTheme(JIG_THEME, {
  base: "vs-dark",
  inherit: true,
  rules: [{ token: "comment", foreground: "86858D", fontStyle: "italic" }],
  colors: {
    "editor.background": "#0C0C0F",
    "editor.foreground": "#F2F1F4",
    "editorCursor.foreground": "#B4A1FC",
    "editor.selectionBackground": "#36285C",
    "editor.inactiveSelectionBackground": "#2A2340",
    "editor.lineHighlightBackground": "#131216",
    "editor.lineHighlightBorder": "#00000000",
    "editorLineNumber.foreground": "#3E3D45",
    "editorLineNumber.activeForeground": "#B4A1FC",
    "editorIndentGuide.background1": "#1C1B20",
    "editorIndentGuide.activeBackground1": "#36353D",
    "editorWidget.background": "#131216",
    "editorWidget.border": "#25242A",
    "editorGutter.background": "#0C0C0F",
    "scrollbarSlider.background": "#5D5D6433",
    "scrollbarSlider.hoverBackground": "#5D5D6466",
    "diffEditor.insertedTextBackground": "#5BCC801C",
    "diffEditor.removedTextBackground": "#F75D591C",
    "diffEditor.insertedLineBackground": "#5BCC800D",
    "diffEditor.removedLineBackground": "#F75D590D",
    "diffEditorGutter.insertedLineBackground": "#5BCC8016",
    "diffEditorGutter.removedLineBackground": "#F75D5916",
    "diffEditor.diagonalFill": "#25242A",
  },
});

/** Lenguaje de Monaco según la extensión del archivo ("plaintext" si no hay). */
export function languageOf(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  const lang = monaco.languages.getLanguages().find((l) => l.extensions?.includes(ext));
  return lang?.id ?? "plaintext";
}

/** Opciones comunes de editor y diff (Monaco las acepta en ambos). */
export function editorOptions(fontSize: number) {
  return {
    fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
    fontSize,
    lineHeight: Math.round(fontSize * 1.6),
    fontLigatures: false,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    renderLineHighlight: "line" as const,
    smoothScrolling: true,
    cursorSmoothCaretAnimation: "on" as const,
    padding: { top: 12, bottom: 12 },
    stickyScroll: { enabled: true },
    bracketPairColorization: { enabled: true },
    guides: { indentation: true, bracketPairs: false },
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
    overviewRulerBorder: false,
  };
}

/**
 * @monaco-editor/react desecha los modelos antes de resetear el DiffEditor y
 * loguea "TextModel got disposed before DiffEditorWidget model got reset".
 * Con `keepCurrent*Model` la librería no los toca y acá se sueltan en orden:
 * primero el editor deja de usarlos, después se desechan. Modelos nuevos en cada
 * montaje = nunca muestran contenido viejo.
 */
export function releaseDiffModels(editor: monaco.editor.IStandaloneDiffEditor | null): void {
  if (!editor) return;
  const model = editor.getModel();
  editor.setModel(null);
  model?.original.dispose();
  model?.modified.dispose();
}

export { monaco };
