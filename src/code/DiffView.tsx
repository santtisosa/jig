import { useCallback, useEffect, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { FileWarning } from "lucide-react";

import { errorText, gitHeadFile, readFile } from "../api";
import { useJig } from "../store";
import { EmptyState } from "../ui/primitives";
import { editorOptions, JIG_THEME, languageOf } from "./monaco";
import { useFsChange } from "./useFsChange";

interface Sides {
  head: string;
  disk: string;
}

/** Errores de lectura que significan "no se puede mostrar", no "no existe". */
const UNSHOWABLE = /binario|1 MB|UTF-8/;

/** HEAD vs working tree, solo lectura. Archivo nuevo → HEAD vacío; borrado → disco vacío. */
export function DiffView({ path }: { path: string }) {
  const [sides, setSides] = useState<Sides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fontSize = useJig((s) => s.prefs.editorFontSize);
  const isSideBySide = useJig((s) => s.prefs.diffSideBySide);

  const load = useCallback(() => {
    const disk = readFile(path).catch((e: unknown) => {
      if (UNSHOWABLE.test(errorText(e))) throw e;
      return ""; // borrado: el lado derecho queda vacío
    });
    Promise.all([gitHeadFile(path), disk])
      .then(([head, diskText]) => {
        setSides({ head, disk: diskText });
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [path]);

  useEffect(load, [load]);
  useFsChange((paths) => {
    if (paths.includes(path)) load();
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
      // Evita "TextModel got disposed before DiffEditorWidget model got reset" al desmontar.
      // Con rutas fijas los modelos se reusan por archivo en vez de acumularse.
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      originalModelPath={`jig-head://${path}`}
      modifiedModelPath={`jig-disk://${path}`}
      options={{
        ...editorOptions(fontSize),
        readOnly: true,
        renderSideBySide: isSideBySide,
        useInlineViewWhenSpaceIsLimited: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 6 },
        renderOverviewRuler: false,
      }}
    />
  );
}
