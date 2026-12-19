import { useCallback, useEffect, useRef, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { FileWarning } from "lucide-react";

import { errorText, gitFileAt, gitHeadFile, readFile } from "../api";
import { useJig } from "../store";
import { EmptyState } from "../ui/primitives";
import { editorOptions, JIG_THEME, languageOf, releaseDiffModels, type monaco } from "./monaco";
import { addMentionAction } from "./mention";
import { useFsChange } from "./useFsChange";

/**
 * Una sola columna de números: sin esto, la vista en línea deja a la izquierda el margen del
 * archivo original y pinta de rojo el hueco aunque no se haya borrado nada. Monaco la lee
 * (diffEditorOptions.js) pero no está en sus tipos. No se usa `compactMode`, que hace lo mismo
 * pero además ignora "lado a lado" en los cambios simples y no deja desplegar las puntas.
 */
const SINGLE_GUTTER = { hideOriginalLineNumbers: true } as monaco.editor.IDiffEditorConstructionOptions;

interface Sides {
  head: string;
  disk: string;
}

/** Errores de lectura que significan "no se puede mostrar", no "no existe". */
const UNSHOWABLE = /binario|1 MB|UTF-8/;

/** HEAD vs working tree, solo lectura. Archivo nuevo → HEAD vacío; borrado → disco vacío. */
/** HEAD vs disco, o (con `rev`) esa versión del historial vs disco. */
export function DiffView({ path, rev }: { path: string; rev?: string }) {
  const [sides, setSides] = useState<Sides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fontSize = useJig((s) => s.prefs.editorFontSize);
  const isSideBySide = useJig((s) => s.prefs.diffSideBySide);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const mentionRef = useRef<monaco.IDisposable | null>(null);
  useEffect(
    () => () => {
      mentionRef.current?.dispose();
      releaseDiffModels(editorRef.current);
    },
    [],
  );

  const load = useCallback(() => {
    const disk = readFile(path).catch((e: unknown) => {
      if (UNSHOWABLE.test(errorText(e))) throw e;
      return ""; // borrado: el lado derecho queda vacío
    });
    Promise.all([rev ? gitFileAt(path, rev) : gitHeadFile(path), disk])
      .then(([head, diskText]) => {
        setSides({ head, disk: diskText });
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [path, rev]);

  useEffect(load, [load]);
  useFsChange((paths) => {
    // `/.git/`: commit, checkout o restore cambian el lado HEAD sin tocar el archivo.
    if (paths.includes(path) || paths.some((p) => p.includes("/.git/"))) load();
  });

  if (error) {
    return (
      <EmptyState icon={FileWarning} title="No hay diff para mostrar">
        {error}
      </EmptyState>
    );
  }
  if (!sides) return null;
  return (
    <DiffEditor
      original={sides.head}
      modified={sides.disk}
      language={languageOf(path)}
      theme={JIG_THEME}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(editor) => {
        editorRef.current = editor;
        // Mencionar desde el lado nuevo del diff (las líneas de hoy, no las de HEAD).
        mentionRef.current = addMentionAction(editor.getModifiedEditor(), path);
      }}
      options={{
        ...editorOptions(fontSize),
        readOnly: true,
        renderSideBySide: isSideBySide,
        useInlineViewWhenSpaceIsLimited: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 6 },
        renderOverviewRuler: false,
        ...SINGLE_GUTTER,
        lineNumbersMinChars: 3,
        lineDecorationsWidth: 18,
      }}
    />
  );
}
