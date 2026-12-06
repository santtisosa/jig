import { useEffect, useRef, useState } from "react";
import { GitCommitHorizontal } from "lucide-react";

import { errorText, gitFileLog, type Commit, type Project } from "../api";
import { useJig } from "../store";

interface TimelineProps {
  project: Project;
  path: string;
  onClose: () => void;
}

/** Historial git del archivo (sigue renombres); clic compara esa versión con la actual. */
export function Timeline({ project, path, onClose }: TimelineProps) {
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openTab = useJig((s) => s.openTab);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    gitFileLog(path)
      .then(setCommits)
      .catch((e: unknown) => setError(errorText(e)));
  }, [path]);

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

  return (
    <div ref={rootRef} className="timeline-pop" role="dialog" aria-label="Historial del archivo">
      <header className="timeline-head">Historial</header>
      <div className="timeline-list">
        {error && <p className="branch-empty">{error.includes("not a git") ? "El archivo no está en un repo" : error}</p>}
        {!error && !commits && <p className="branch-empty">Leyendo historial…</p>}
        {commits?.length === 0 && <p className="branch-empty">Todavía no hay commits de este archivo</p>}
        {commits?.map((c) => (
          <button
            key={c.sha}
            type="button"
            className="timeline-item"
            title={`${c.sha.slice(0, 10)} — comparar con la versión actual`}
            onClick={() => {
              openTab(project.name, { path, mode: "diff", rev: c.sha, revLabel: c.sha.slice(0, 7) });
              onClose();
            }}
          >
            <GitCommitHorizontal size={14} strokeWidth={1.75} aria-hidden />
            <span className="timeline-text">
              <span className="timeline-subject truncate">{c.subject}</span>
              <span className="timeline-meta">
                {c.author} · {c.relative_date} · <span className="mono">{c.sha.slice(0, 7)}</span>
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
