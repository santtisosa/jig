import { useEffect, useRef, useState } from "react";
import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";

import { readFile, writeFile } from "../api";
import { resolveDiskChange } from "./conflict";
import { EDITOR_OPTIONS, JIG_THEME, languageOf, monaco } from "./monaco";
import { useFsChange } from "./useFsChange";

/**
 * Cambios sin guardar por ruta: sobreviven a cambiar de archivo o de vista.
 * `base` es lo que había en disco cuando empezaste a editar.
 */
const drafts = new Map<string, { base: string; text: string }>();

type Notice = { kind: "conflict"; disk: string } | { kind: "deleted" } | null;

interface FileEditorProps {
  path: string;
  onDirtyChange: (isDirty: boolean) => void;
}

/** Editor con ⌘S. Si el disco cambia con cambios sin guardar, barra de conflicto. */
export function FileEditor({ path, onDirtyChange }: FileEditorProps) {
  const [saved, setSaved] = useState<string | null>(null);
  const [buffer, setBuffer] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Los callbacks de Monaco y del watcher se registran una vez: leen el estado por ref.
  const latest = useRef({ saved, buffer });
  latest.current = { saved, buffer };

  useEffect(() => {
    setSaved(null);
    setNotice(null);
    readFile(path)
      .then((disk) => {
        const draft = drafts.get(path);
        setSaved(draft?.base ?? disk);
        setBuffer(draft?.text ?? disk);
        // El disco cambió mientras estabas en otro archivo: no pisarlo en silencio.
        if (draft && draft.base !== disk) setNotice({ kind: "conflict", disk });
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  }, [path]);

  const isDirty = saved !== null && buffer !== saved;
  useEffect(() => onDirtyChange(isDirty), [isDirty, onDirtyChange]);
  useEffect(() => {
    if (saved === null) return;
    if (isDirty) drafts.set(path, { base: saved, text: buffer });
    else drafts.delete(path);
  }, [path, buffer, saved, isDirty]);

  const adopt = (text: string) => {
    setSaved(text);
    setBuffer(text);
    setNotice(null);
    setIsComparing(false);
  };

  useFsChange((paths) => {
    const { saved: savedNow, buffer: bufferNow } = latest.current;
    if (!paths.includes(path) || savedNow === null) return;
    readFile(path)
      .catch(() => null)
      .then((disk) => {
        const decision = resolveDiskChange(disk, savedNow, bufferNow);
        if (decision === "reload" && disk !== null) adopt(disk);
        if (decision === "conflict" && disk !== null) setNotice({ kind: "conflict", disk });
        if (decision === "deleted") setNotice({ kind: "deleted" });
      });
  });

  // Lo de disco pasa a ser la base: el próximo ⌘S lo pisa a propósito.
  const keepMine = (disk: string) => {
    setSaved(disk);
    setNotice(null);
    setIsComparing(false);
  };

  const save = () => {
    const text = latest.current.buffer;
    writeFile(path, text)
      .then(() => {
        setSaved(text);
        setNotice(null);
      })
      .catch((e: unknown) => setError(String(e)));
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const onMount: OnMount = (editor) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
  };

  if (error) return <p className="muted error">{error}</p>;
  if (saved === null) return null;
  return (
    <div className="editor-wrap">
      {notice?.kind === "conflict" && (
        <div className="conflict-bar">
          <span>Claude modificó este archivo y tenés cambios sin guardar.</span>
          <button onClick={() => adopt(notice.disk)}>Recargar</button>
          <button onClick={() => setIsComparing(!isComparing)}>
            {isComparing ? "Volver al editor" : "Ver diff"}
          </button>
          <button onClick={() => keepMine(notice.disk)}>Mantener lo mío</button>
        </div>
      )}
      {notice?.kind === "deleted" && (
        <div className="conflict-bar">
          <span>El archivo se borró en disco. Tu buffer sigue acá; ⌘S lo vuelve a crear.</span>
        </div>
      )}
      {isComparing && notice?.kind === "conflict" ? (
        <DiffEditor
          original={notice.disk}
          modified={buffer}
          language={languageOf(path)}
          theme={JIG_THEME}
          options={{ ...EDITOR_OPTIONS, readOnly: true }}
        />
      ) : (
        <Editor
          path={path}
          value={buffer}
          language={languageOf(path)}
          theme={JIG_THEME}
          options={EDITOR_OPTIONS}
          onChange={(v) => setBuffer(v ?? "")}
          onMount={onMount}
        />
      )}
    </div>
  );
}
