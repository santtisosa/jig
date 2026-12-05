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

monaco.editor.defineTheme(JIG_THEME, {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#000000",
    "editor.foreground": "#EDEDED",
    "editorCursor.foreground": "#8041E6",
    "editor.selectionBackground": "#2A1650",
    "editor.lineHighlightBackground": "#0A0A0B",
    "editorLineNumber.foreground": "#3A3A40",
    "editorLineNumber.activeForeground": "#A57CF5",
    "diffEditor.insertedTextBackground": "#3FB95026",
    "diffEditor.removedTextBackground": "#F8514926",
  },
});

/** Lenguaje de Monaco según la extensión del archivo ("plaintext" si no hay). */
export function languageOf(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  const lang = monaco.languages.getLanguages().find((l) => l.extensions?.includes(ext));
  return lang?.id ?? "plaintext";
}

export const EDITOR_OPTIONS = {
  fontFamily: "'JetBrains Mono', Menlo, monospace",
  fontSize: 13,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
} as const;

export { monaco };
