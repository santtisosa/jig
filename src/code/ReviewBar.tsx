import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, Send, X } from "lucide-react";

import type { Project } from "../api";
import { askClaude } from "../lib/askClaude";
import { isInside, relative } from "../lib/paths";
import { reviewPrompt, useReview } from "./review";

/**
 * Comentarios para Claude sobre el código (⌘⇧M en el editor o el diff): se
 * juntan acá y se mandan todos en un solo mensaje.
 */
export function ReviewBar({ project }: { project: Project }) {
  const pending = useReview((s) => s.pending);
  const all = useReview((s) => s.comments);
  const { add, remove, removeMany, setPending } = useReview.getState();
  const comments = all.filter((c) => isInside(c.path, project.path));
  const [text, setText] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const rel = (path: string) => relative(path, project.path);

  useEffect(() => {
    if (pending) {
      setText("");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [pending]);

  const send = () => {
    if (comments.length === 0) return;
    void askClaude(project, reviewPrompt(comments, rel)).then((ok) => {
      if (ok) {
        removeMany(comments.map((c) => c.id));
        setIsOpen(false);
      }
    });
  };

  const isPendingHere = !!pending && isInside(pending.path, project.path);
  if (!isPendingHere && comments.length === 0) return null;
  return (
    <div className="review-bar">
      {pending && isPendingHere && (
        <form
          className="review-input"
          onSubmit={(e) => {
            e.preventDefault();
            add(text);
          }}
        >
          <span className="review-where mono">
            {rel(pending.path)}:{pending.start}
            {pending.end !== pending.start ? `-${pending.end}` : ""}
          </span>
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                add(text);
              }
              if (e.key === "Escape") setPending(null);
            }}
            placeholder="¿Qué tiene que cambiar acá? (Enter agrega, Esc cancela)"
            rows={2}
            aria-label="Comentario para Claude"
          />
        </form>
      )}
      {comments.length > 0 && (
        <div className="review-tray">
          <button type="button" className="review-count" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
            <MessageSquarePlus size={13} strokeWidth={1.75} aria-hidden />
            {comments.length} {comments.length === 1 ? "comentario" : "comentarios"} para Claude
          </button>
          <button type="button" className="btn is-small btn-primary" onClick={send}>
            <Send size={11} strokeWidth={2} aria-hidden />
            Enviar a Claude
          </button>
        </div>
      )}
      {isOpen && comments.length > 0 && (
        <ul className="review-list">
          {comments.map((c) => (
            <li key={c.id}>
              <span className="review-where mono">
                {rel(c.path)}:{c.start}
              </span>
              <span className="review-text">{c.text}</span>
              <button type="button" className="icon-btn" aria-label="Quitar comentario" onClick={() => remove(c.id)}>
                <X size={12} strokeWidth={2} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
