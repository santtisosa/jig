import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, MessagesSquare } from "lucide-react";

import { claudeSessions, errorText, type ClaudeSession, type Project } from "../api";
import { useJig } from "../store";
import { toast } from "../ui/toast";

const RELATIVE = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["week", 604_800_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export function relativeTime(ms: number, now = Date.now()): string {
  const diff = ms - now;
  for (const [unit, size] of UNITS) {
    if (Math.abs(diff) >= size) return RELATIVE.format(Math.round(diff / size), unit);
  }
  return "recién";
}

/** UUID de sesión: va dentro del comando del shell, se valida estricto. */
const SESSION_ID = /^[0-9a-f-]{8,64}$/i;

/**
 * Conversaciones anteriores de Claude en este proyecto. Elegir una relanza la
 * terminal con `claude --resume <id>`; "Nueva" arranca sin --continue.
 */
export function SessionPicker({ project, onClose }: { project: Project; onClose: () => void }) {
  const [sessions, setSessions] = useState<ClaudeSession[] | null>(null);
  const setSessionStartup = useJig((s) => s.setSessionStartup);
  const restartProject = useJig((s) => s.restartProject);
  // Se respeta el comando del proyecto (flags, wrappers): solo se le agrega --resume.
  const base = project.command?.trim() || "claude";
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    claudeSessions(project.path)
      .then(setSessions)
      .catch((e: unknown) => {
        toast.error("No pude leer las conversaciones", errorText(e));
        onClose();
      });
  }, [project.path, onClose]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      // El botón que abre el popover lo maneja él mismo (si no, cierra y reabre).
      if (target.closest?.(".branch-anchor, .timeline-anchor")) return;
      if (rootRef.current && !rootRef.current.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const start = (startup: string) => {
    setSessionStartup(project.name, startup);
    // Siempre relanza (elegir la misma o "Nueva" dos veces no puede quedar sin efecto).
    restartProject(project.name);
    onClose();
  };

  return (
    <div ref={rootRef} className="branch-picker session-picker" role="dialog" aria-label="Conversaciones de Claude">
      <button type="button" className="branch-item session-new" onClick={() => start(base === "claude" ? "command claude" : base)}>
        <MessageSquarePlus size={14} strokeWidth={1.75} aria-hidden />
        <span className="branch-name">Nueva conversación</span>
      </button>
      <div className="branch-list" role="listbox">
        {!sessions && <p className="branch-empty">Leyendo conversaciones…</p>}
        {sessions?.length === 0 && <p className="branch-empty">Todavía no hay conversaciones en este proyecto</p>}
        {sessions?.map((s) => (
          <button
            key={s.id}
            type="button"
            role="option"
            aria-selected={false}
            className="branch-item session-item"
            disabled={!SESSION_ID.test(s.id)}
            onClick={() => start(`${base} --resume ${s.id}`)}
            title={`Retomar esta conversación (${s.id.slice(0, 8)})`}
          >
            <MessagesSquare size={14} strokeWidth={1.75} aria-hidden />
            <span className="session-text">
              <span className="branch-name truncate">{s.title}</span>
              <span className="branch-date">
                {relativeTime(s.updated_ms)}
                {s.messages !== null && ` · ${s.messages} mensajes`}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
