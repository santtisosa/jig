import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, CornerDownLeft, X } from "lucide-react";

import { AGENT_NAME, agentOf } from "../agentKind";
import { errorText, listFiles, type Project } from "../api";
import { FileIcon } from "../lib/fileIcons";
import { fuzzyRank } from "../lib/fuzzy";
import { sendPrompt } from "../lib/askClaude";
import { useDraftText } from "../lib/useDraftText";
import { useJig } from "../store";
import { Highlight, Kbd } from "../ui/primitives";

/** Historial de prompts enviados desde el compositor, por proyecto (↑ / ↓). */
const history = new Map<string, string[]>();
const MAX_HISTORY = 50;
/** El @ abierto en la posición del cursor: `@src/for` → "src/for". */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  return /\s/.test(query) ? null : { start: at, query };
}

/**
 * Compositor de prompts (⌘L): varias líneas cómodas, @ para citar archivos del
 * proyecto, historial con ↑. ⌘↵ lo manda a Claude como un solo mensaje
 * (bracketed paste: los saltos de línea no se envían como Enter).
 */
export function Composer({ project, onClose }: { project: Project; onClose: () => void }) {
  // Cerrar con Esc o cambiar de proyecto no pierde lo escrito.
  const [text, setText] = useDraftText(`composer:${project.path}`);
  const isSending = useRef(false);
  const [caret, setCaret] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const editorSelection = useJig((s) => s.editorSelection);

  useEffect(() => {
    inputRef.current?.focus();
    listFiles(project.path)
      .then(setFiles)
      .catch((e: unknown) => console.warn("[composer]", errorText(e)));
  }, [project.path]);

  const mention = mentionAt(text, caret);
  const suggestions = useMemo(
    () => (mention ? fuzzyRank(files, mention.query, (f) => f, 8) : []),
    [files, mention?.query, mention !== null],
  );
  useEffect(() => setSelected(0), [mention?.query]);

  const insertMention = (rel: string) => {
    if (!mention) return;
    const quoted = /\s/.test(rel) ? `"${rel}"` : rel;
    const next = `${text.slice(0, mention.start)}@${quoted} ${text.slice(caret)}`;
    const pos = mention.start + quoted.length + 2;
    setText(next);
    requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  const send = async () => {
    const prompt = text.trim();
    // Por ref: dos ⌘↵ seguidos llegan antes de que el estado se actualice y mandarían dos veces.
    if (!prompt || isSending.current) return;
    isSending.current = true;
    // Si no sale (Claude cerrado, un permiso en pantalla), el mensaje sigue acá.
    const isSent = await sendPrompt(project, prompt).finally(() => (isSending.current = false));
    if (!isSent) return;
    const list = history.get(project.path) ?? [];
    history.set(project.path, [prompt, ...list.filter((p) => p !== prompt)].slice(0, MAX_HISTORY));
    setText("");
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0 && mention) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setSelected((i) => (i + step + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insertMention(suggestions[selected].item);
        return;
      }
    }
    if (e.key === "Enter" && e.metaKey) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowUp" && !text.includes("\n") && caret === 0) {
      // ↑ al principio: el prompt anterior (como en la terminal).
      const list = history.get(project.path) ?? [];
      const next = Math.min(list.length - 1, historyIndex + 1);
      if (next >= 0) {
        e.preventDefault();
        setHistoryIndex(next);
        setText(list[next]);
      }
    }
  };

  const agent = AGENT_NAME[agentOf(project)];
  return (
    <div className="composer" role="dialog" aria-label={`Escribir a ${agent}`}>
      <div className="composer-box">
        <textarea
          ref={inputRef}
          value={text}
          rows={Math.min(10, Math.max(3, text.split("\n").length))}
          placeholder={`Escribile a ${agent}… @ para citar archivos, ⌘↵ para enviar`}
          aria-label={`Prompt para ${agent}`}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setHistoryIndex(-1);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
        {mention && suggestions.length > 0 && (
          <div className="composer-suggest" role="listbox">
            {suggestions.map(({ item, match }, i) => {
              const nameStart = item.lastIndexOf("/") + 1;
              return (
                <div
                  key={item}
                  role="option"
                  aria-selected={i === selected}
                  className={`composer-option ${i === selected ? "is-selected" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(item);
                  }}
                >
                  <FileIcon name={item} size={14} />
                  <span className="truncate">
                    <Highlight text={item.slice(nameStart)} indices={match.indices} offset={nameStart} />
                  </span>
                  <span className="file-dir truncate">{item.slice(0, Math.max(0, nameStart - 1))}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="composer-bar">
        {editorSelection && editorSelection.projectPath === project.path && (
          <button
            type="button"
            className="btn btn-ghost is-small"
            onClick={() => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}${editorSelection.reference} `)}
            title="Agregar la selección del editor como referencia"
          >
            <AtSign size={12} strokeWidth={2} aria-hidden />
            {editorSelection.reference}
          </button>
        )}
        <span className="commit-spacer" />
        <span className="composer-hint">
          <Kbd>↑</Kbd> anteriores · <Kbd>esc</Kbd> cerrar
        </span>
        <button type="button" className="btn btn-primary is-small" onClick={() => void send()} disabled={!text.trim()}>
          <CornerDownLeft size={12} strokeWidth={2} aria-hidden />
          Enviar <Kbd>⌘↵</Kbd>
        </button>
        <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}>
          <X size={14} strokeWidth={2} aria-hidden />
        </button>
      </div>
    </div>
  );
}
