import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, History, RefreshCw, Search } from "lucide-react";

import { claudeChats, errorText, type ClaudeSession, type Project } from "../../api";
import { guardRestart } from "../../lib/guardRestart";
import { relativeTime } from "../../lib/time";
import { useJig } from "../../store";
import { toast } from "../../ui/toast";
import { Note, Section } from "./shared";

/** Solo las conversaciones de verdad: más de 3 mensajes tuyos. */
const MIN_PROMPTS = 4;
const PAGE = 15;

/** Conversaciones pasadas del proyecto; "Retomar" relanza Claude en esa conversación. */
export function ChatsSection({ project }: { project: Project }) {
  const setSessionStartup = useJig((s) => s.setSessionStartup);
  const [chats, setChats] = useState<ClaudeSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);

  const load = useCallback(() => {
    claudeChats(project.path, MIN_PROMPTS)
      .then((list) => {
        setChats(list);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [project.path]);

  useEffect(() => {
    setChats(null);
    setShown(PAGE);
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (chats ?? []).filter((c) => !q || c.title.toLowerCase().includes(q));
  }, [chats, query]);

  const resume = (chat: ClaudeSession) => {
    const base = project.command?.trim() || "claude";
    guardRestart(project.name, () => {
      setSessionStartup(project.name, `${base} --resume ${chat.id}`);
      toast.ok("Retomando la conversación", chat.title);
    });
  };

  return (
    <Section
      title="Conversaciones"
      badge={chats && chats.length > 0 ? <span className="pv-badge tabular">{chats.length}</span> : null}
      isInitiallyOpen={false}
      actions={
        <button type="button" className="icon-btn" aria-label="Actualizar conversaciones" title="Actualizar" onClick={load}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
        </button>
      }
    >
      <Note>Las que tienen más de 3 mensajes tuyos. Retomar relanza la terminal de Claude en esa conversación.</Note>
      {chats && chats.length > PAGE && (
        <label className="chats-search">
          <Search size={13} strokeWidth={1.75} aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por título" aria-label="Buscar conversación" />
        </label>
      )}
      {error && <Note tone="error">{error}</Note>}
      {!chats && !error && <Note>Leyendo tus conversaciones…</Note>}
      {chats?.length === 0 && <Note>Todavía no hay conversaciones largas en este proyecto.</Note>}
      {filtered.slice(0, shown).map((c) => (
        <div key={c.id} className="pv-row chat-row">
          <History size={14} strokeWidth={1.75} className="ci-muted" aria-hidden />
          <div className="pv-row-text">
            <span className="truncate" title={c.title}>
              {c.title}
            </span>
            <span className="pv-sub tabular">
              {relativeTime(c.updated_ms)} · {c.prompts} mensajes tuyos
            </span>
          </div>
          <button type="button" className="btn is-small btn-ghost" onClick={() => resume(c)}>
            Retomar
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Copiar el comando para retomarla"
            title="Copiar claude --resume …"
            onClick={() => void navigator.clipboard.writeText(`claude --resume ${c.id}`).then(() => toast.ok("Comando copiado"))}
          >
            <Copy size={13} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
      {filtered.length > shown && (
        <button type="button" className="btn is-small btn-ghost chats-more" onClick={() => setShown(shown + PAGE)}>
          Ver {Math.min(PAGE, filtered.length - shown)} más
        </button>
      )}
    </Section>
  );
}
