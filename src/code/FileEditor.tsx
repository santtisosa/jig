import { useCallback, useEffect, useRef, useState } from "react";
import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";
import { AlertTriangle, FileWarning, Trash2 } from "lucide-react";

import { errorText, gitHeadFile, writeFile } from "../api";
import { gutterMarks } from "../lib/lineDiff";
import { useJig } from "../store";
import { EmptyState } from "../ui/primitives";
import { toast } from "../ui/toast";
import { resolveDiskChange } from "./conflict";
import { readDisk } from "./disk";
import { useDrafts } from "./drafts";
import { addMentionAction } from "./mention";
import { editorOptions, JIG_THEME, languageOf, monaco, releaseDiffModels } from "./monaco";
import { useFsChange } from "./useFsChange";

/** Recalcular las marcas del margen después de una pausa al tipear. */
const GUTTER_DEBOUNCE_MS = 250;

type Notice =
  | { kind: "conflict"; disk: string }
  | { kind: "deleted" }
  /** Está en el disco, pero ya no se puede mostrar (pasó a binario o a más de 1 MB). */
  | { kind: "unreadable"; message: string }
  | { kind: "save-error"; message: string }
  | null;

interface FileEditorProps {
  path: string;
  /** Línea a mostrar (viene de un resultado de búsqueda). */
  line?: number;
}

/** Editor con ⌘S. Si el disco cambia con cambios sin guardar, barra de conflicto. */
export function FileEditor({ path, line }: FileEditorProps) {
  const [saved, setSaved] = useState<string | null>(null);
  const [buffer, setBuffer] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fontSize = useJig((s) => s.prefs.editorFontSize);
  const setDraft = useDrafts((s) => s.setDraft);
  // Los callbacks de Monaco y del watcher se registran una vez: leen el estado por ref.
  const latest = useRef({ saved, buffer, notice });
  latest.current = { saved, buffer, notice };
  const compareRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  // Soltar los modelos del diff ANTES de desmontarlo (ver releaseDiffModels).
  const setComparing = (isOn: boolean) => {
    if (!isOn) {
      releaseDiffModels(compareRef.current);
      compareRef.current = null;
    }
    setIsComparing(isOn);
  };
  useEffect(() => () => releaseDiffModels(compareRef.current), []);

  const load = useCallback(() => {
    const draft = useDrafts.getState().drafts[path];
    /** Sin versión del disco para mostrar, pero con borrador: se recupera el borrador. */
    const recover = (why: Notice, error: string) => {
      if (!draft) return setLoadError(error);
      setSaved(draft.base);
      setBuffer(draft.text);
      setNotice(why);
    };
    readDisk(path)
      .then((disk) => {
        if (disk === null) return recover({ kind: "deleted" }, "El archivo no existe.");
        setLoadError(null);
        setSaved(draft?.base ?? disk);
        setBuffer(draft?.text ?? disk);
        // El disco cambió mientras el archivo estaba cerrado: no pisarlo en silencio.
        if (draft && draft.base !== disk) setNotice({ kind: "conflict", disk });
      })
      .catch((e: unknown) => recover({ kind: "unreadable", message: errorText(e) }, errorText(e)));
  }, [path]);
  useEffect(load, [load]);

  const isDirty = saved !== null && buffer !== saved;
  useEffect(() => {
    if (saved === null) return;
    setDraft(path, isDirty ? { base: saved, text: buffer } : null);
  }, [path, buffer, saved, isDirty, setDraft]);

  const adopt = (text: string) => {
    setSaved(text);
    setBuffer(text);
    setNotice(null);
    setComparing(false);
  };

  const readSeq = useRef(0);
  useFsChange((paths) => {
    if (!paths.includes(path)) return;
    // No existía (o no se podía leer) al abrirlo y ahora cambió: se intenta de nuevo.
    if (latest.current.saved === null) return load();
    const mine = ++readSeq.current;
    readDisk(path)
      .then((disk) => {
        // Decidir con el estado de ahora, no el de cuando llegó el evento:
        // si el usuario tecleó mientras se leía el disco, eso no se pisa.
        const { saved: savedNow, buffer: bufferNow } = latest.current;
        if (mine !== readSeq.current || savedNow === null) return;
        const decision = resolveDiskChange(disk, savedNow, bufferNow);
        if (decision === "reload" && disk !== null) return adopt(disk);
        setComparing(false);
        if (decision === "conflict" && disk !== null) setNotice({ kind: "conflict", disk });
        else if (decision === "deleted") setNotice({ kind: "deleted" });
        // El disco volvió a ser el de antes (Claude deshizo su cambio, volviste de rama).
        else setNotice((n) => (n?.kind === "save-error" ? n : null));
      })
      .catch((e: unknown) => mine === readSeq.current && setNotice({ kind: "unreadable", message: errorText(e) }));
  });

  // Lo de disco pasa a ser la base: el próximo ⌘S lo pisa a propósito.
  const keepMine = (disk: string) => {
    setSaved(disk);
    setNotice(null);
    setComparing(false);
  };

  const save = async () => {
    const { saved: base, buffer: text, notice: pending } = latest.current;
    if (pending?.kind === "conflict") {
      toast.error("Elegí qué versión queda antes de guardar", "Claude cambió este archivo: las opciones están arriba del editor.");
      return;
    }
    try {
      // Claude pudo escribirlo hace un instante, antes de que llegara el aviso: no se pisa.
      const disk = await readDisk(path);
      if (disk !== null && disk !== base && disk !== text) return setNotice({ kind: "conflict", disk });
      await writeFile(path, text);
      setSaved(text);
      setNotice(null);
    } catch (e) {
      setNotice({ kind: "save-error", message: errorText(e) });
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // `addAction` queda atado a este editor (addCommand sería global y sobreviviría
  // al desmontaje, guardando un buffer viejo desde otro editor).
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !line) return;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
    useJig.getState().clearTabLine(path);
  }, [line, saved === null, path]);
  // Marcas de cambios en el margen (vs HEAD), como en VS Code.
  const [head, setHead] = useState<string | null>(null);
  // El editor monta después de cargar el archivo: las marcas esperan a que exista.
  const [editorInstance, setEditorInstance] = useState(0);
  const [headSeq, setHeadSeq] = useState(0);
  const decorations = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  useEffect(() => {
    gitHeadFile(path)
      .then(setHead)
      .catch(() => setHead(null));
  }, [path, saved, headSeq]);
  // Commit, checkout o restore cambian HEAD sin tocar este archivo: se relee.
  useFsChange((paths) => {
    if (paths.some((p) => p.includes("/.git/"))) setHeadSeq((n) => n + 1);
  });
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || head === null) return;
    // Archivo nuevo (sin HEAD): no se marca todo como agregado.
    if (head === "") return void decorations.current?.clear();
    const timer = setTimeout(() => {
      const marks = gutterMarks(head, buffer).map((m) => ({
        range: new monaco.Range(m.startLine, 1, m.endLine, 1),
        options: { isWholeLine: true, linesDecorationsClassName: `gutter-${m.kind}` },
      }));
      if (decorations.current) decorations.current.set(marks);
      else decorations.current = editor.createDecorationsCollection(marks);
    }, GUTTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [head, buffer, editorInstance]);
  const saveAction = useRef<{ dispose: () => void } | null>(null);
  const mentionAction = useRef<{ dispose: () => void } | null>(null);
  useEffect(
    () => () => {
      saveAction.current?.dispose();
      mentionAction.current?.dispose();
    },
    [],
  );
  const onMount: OnMount = (editor) => {
    editorRef.current = editor;
    decorations.current = null;
    // Contador, no booleano: volver de "Comparar" monta otro editor y hay que repintar.
    setEditorInstance((n) => n + 1);
    if (line) {
      editor.revealLineInCenter(line);
      editor.setPosition({ lineNumber: line, column: 1 });
      editor.focus();
      useJig.getState().clearTabLine(path);
    }
    mentionAction.current?.dispose();
    mentionAction.current = addMentionAction(editor, path);
    // La selección actual queda disponible para citarla desde el compositor (⌘L).
    editor.onDidChangeCursorSelection(({ selection }) => {
      const project = useJig.getState().config?.projects.find((p) => path.startsWith(`${p.path}/`));
      if (!project) return;
      const rel = path.slice(project.path.length + 1);
      const { startLineNumber: a, endLineNumber: b } = selection;
      const reference = selection.isEmpty() ? rel : a === b ? `${rel}:${a}` : `${rel}:${a}-${b}`;
      useJig.getState().setEditorSelection({ projectPath: project.path, reference });
    });
    saveAction.current?.dispose();
    saveAction.current = editor.addAction({
      id: "jig.save",
      label: "Guardar",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => void saveRef.current(),
    });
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
          <button type="button" className="btn btn-ghost" onClick={() => setComparing(!isComparing)}>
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
      {notice?.kind === "unreadable" && (
        <div className="notice-bar is-error" role="alert">
          <FileWarning size={15} strokeWidth={1.75} aria-hidden />
          <span className="notice-text">
            <strong>El archivo cambió y ya no se puede mostrar.</strong> {notice.message} Lo que ves es la versión anterior.
          </span>
        </div>
      )}
      {notice?.kind === "save-error" && (
        <div className="notice-bar is-error" role="alert">
          <AlertTriangle size={15} strokeWidth={1.75} aria-hidden />
          <span className="notice-text">
            <strong>No se guardó.</strong> {notice.message}
          </span>
          <button type="button" className="btn btn-ghost" onClick={() => void save()}>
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
          onMount={(editor) => (compareRef.current = editor)}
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
