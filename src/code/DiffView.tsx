import { useCallback, useEffect, useRef, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { FileWarning } from "lucide-react";

import { errorText, gitFileAt, gitHeadFile, gitIndexFile } from "../api";
import { useGit } from "../gitStore";
import { useJig, type DiffSide } from "../store";
import { EmptyState } from "../ui/primitives";
import { editorOptions, JIG_THEME, languageOf, releaseDiffModels, type monaco } from "./monaco";
import { setCurrentDiff } from "./DiffNav";
import { readDisk } from "./disk";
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
  before: string;
  after: string;
}

interface DiffViewProps {
  path: string;
  /** Contra esa versión del historial en vez de HEAD. */
  rev?: string;
  /** Solo lo que está en stage (HEAD → index) o solo lo que no (index → disco). */
  side?: DiffSide;
  /** Renombrado: dónde estaba en HEAD. Sin esto, el archivo entero parecía nuevo. */
  origPath?: string | null;
}

/** Las dos versiones a comparar. Archivo nuevo → "antes" vacío; borrado → "después" vacío. */
function loadSides({ path, rev, side, origPath }: DiffViewProps): Promise<Sides> {
  const inHead = () => gitHeadFile(origPath ?? path);
  const before = rev ? gitFileAt(path, rev) : side === "unstaged" ? gitIndexFile(path) : inHead();
  const after = side === "staged" ? gitIndexFile(path) : readDisk(path).then((text) => text ?? "");
  return Promise.all([before, after]).then(([a, b]) => ({ before: a, after: b }));
}

/** Diff de solo lectura: por defecto, HEAD contra el disco. */
export function DiffView({ path, rev, side, origPath }: DiffViewProps) {
  const [sides, setSides] = useState<Sides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fontSize = useJig((s) => s.prefs.editorFontSize);
  const isSideBySide = useJig((s) => s.prefs.diffSideBySide);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const mentionRef = useRef<monaco.IDisposable | null>(null);
  useEffect(
    () => () => {
      mentionRef.current?.dispose();
      setCurrentDiff(null);
      releaseDiffModels(editorRef.current);
    },
    [],
  );

  // Claude guarda dos veces seguidas: si la primera lectura termina última, no pisa a la nueva.
  const seq = useRef(0);
  const load = useCallback(() => {
    const mine = ++seq.current;
    loadSides({ path, rev, side, origPath })
      .then((next) => {
        if (mine !== seq.current) return;
        setSides(next);
        setError(null);
      })
      .catch((e: unknown) => mine === seq.current && setError(errorText(e)));
  }, [path, rev, side, origPath]);

  useEffect(load, [load]);
  // Al reabrir Jig, un archivo de afuera se puede leer recién cuando su repo se vuelve a habilitar.
  useEffect(() => {
    if (error === null) return;
    return useGit.subscribe(({ byProject }, { byProject: before }) => {
      if (Object.keys(byProject).some((name) => byProject[name].followed !== before[name]?.followed)) load();
    });
  }, [error, load]);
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
      original={sides.before}
      modified={sides.after}
      language={languageOf(path)}
      theme={JIG_THEME}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(editor) => {
        editorRef.current = editor;
        setCurrentDiff(editor);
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
