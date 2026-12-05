import { useEffect, useRef, useState } from "react";
import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";
import { AlertTriangle, FileWarning, Trash2 } from "lucide-react";

import { errorText, readFile, writeFile } from "../api";
import { useJig } from "../store";
import { EmptyState } from "../ui/primitives";
import { resolveDiskChange } from "./conflict";
import { useDrafts } from "./drafts";
import { editorOptions, JIG_THEME, languageOf, monaco } from "./monaco";
import { useFsChange } from "./useFsChange";

type Notice =
  | { kind: "conflict"; disk: string }
  | { kind: "deleted" }
  | { kind: "save-error"; message: string }
  | null;

/** Editor con ⌘S. Si el disco cambia con cambios sin guardar, barra de conflicto. */
export function FileEditor({ path }: { path: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [buffer, setBuffer] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fontSize = useJig((s) => s.prefs.editorFontSize);
  const setDraft = useDrafts((s) => s.setDraft);
  // Los callbacks de Monaco y del watcher se registran una vez: leen el estado por ref.
  const latest = useRef({ saved, buffer });
  latest.current = { saved, buffer };

  useEffect(() => {
    readFile(path)
      .then((disk) => {
        const draft = useDrafts.getState().drafts[path];
        setSaved(draft?.base ?? disk);
        setBuffer(draft?.text ?? disk);
        // El disco cambió mientras el archivo estaba cerrado: no pisarlo en silencio.
        if (draft && draft.base !== disk) setNotice({ kind: "conflict", disk });
      })
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, [path]);

  const isDirty = saved !== null && buffer !== saved;
  useEffect(() => {
    if (saved === null) return;
    setDraft(path, isDirty ? { base: saved, text: buffer } : null);
  }, [path, buffer, saved, isDirty, setDraft]);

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
      .catch((e: unknown) => setNotice({ kind: "save-error", message: errorText(e) }));
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const onMount: OnMount = (editor) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
  };

  if (loadError) {
    return (
      <EmptyState icon={FileWarning} title="No se puede abrir en el editor">
        {loadError}
      </EmptyState>
    );
  }
  if (saved === null) return null;

  return (
    <div className="editor-wrap">
      {notice?.kind === "conflict" && (
        <div className="notice-bar" role="alert">
          <AlertTriangle size={15} strokeWidth={1.75} aria-hidden />
          <span className="notice-text">
            <strong>Claude modificó este archivo</strong> mientras tenías cambios sin guardar.
          </span>
          <button type="button" className="btn btn-ghost" onClick={() => setIsComparing(!isComparing)}>
            {isComparing ? "Volver al editor" : "Comparar"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => keepMine(notice.disk)}>
            Quedarme con lo mío
          </button>
          <button type="button" className="btn btn-primary" onClick={() => adopt(notice.disk)}>
            Usar la versión de Claude
          </button>
        </div>
      )}
      {notice?.kind === "deleted" && (
        <div className="notice-bar" role="alert">
          <Trash2 size={15} strokeWidth={1.75} aria-hidden />
          <span className="notice-text">
            <strong>El archivo se borró del disco.</strong> Lo que ves sigue acá; ⌘S lo vuelve a crear.
          </span>
        </div>
      )}
      {notice?.kind === "save-error" && (
        <div className="notice-bar is-error" role="alert">
          <AlertTriangle size={15} strokeWidth={1.75} aria-hidden />
          <span className="notice-text">
            <strong>No se guardó.</strong> {notice.message}
          </span>
          <button type="button" className="btn btn-ghost" onClick={save}>
            Reintentar
          </button>
        </div>
      )}
      {isComparing && notice?.kind === "conflict" ? (
        <DiffEditor
          original={notice.disk}
          modified={buffer}
          language={languageOf(path)}
          theme={JIG_THEME}
          keepCurrentOriginalModel
          keepCurrentModifiedModel
          originalModelPath={`jig-claude://${path}`}
          modifiedModelPath={`jig-mine://${path}`}
          options={{ ...editorOptions(fontSize), readOnly: true }}
        />
      ) : (
        <Editor
          path={path}
          value={buffer}
          language={languageOf(path)}
          theme={JIG_THEME}
          options={editorOptions(fontSize)}
          onChange={(v) => setBuffer(v ?? "")}
          onMount={onMount}
        />
      )}
    </div>
  );
}
