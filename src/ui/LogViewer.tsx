import { useEffect, useRef, useState } from "react";
import { Check, Copy, Send, X } from "lucide-react";

import { Spinner } from "./primitives";
import "./overlay.css";

interface LogViewerProps {
  title: string;
  subtitle?: string;
  /** El texto, o una promesa que lo trae (se muestra cargando). */
  load: () => Promise<string>;
  /** "Mandar a Claude": recibe el texto ya cargado. */
  onSend?: (text: string) => void;
  sendLabel?: string;
  onClose: () => void;
}

/** Hoja con un log largo (CI, Cloud Run, auditorías): copiar o pasárselo a Claude. */
export function LogViewer({ title, subtitle, load, onSend, sendLabel = "Mandar a Claude", onClose }: LogViewerProps) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCopied, setIsCopied] = useState(false);
  const bodyRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let isLive = true;
    load()
      .then((t) => isLive && setText(t))
      .catch((e: unknown) => isLive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      isLive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El error suele estar al final: se abre scrolleado abajo.
  useEffect(() => {
    if (text && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [text]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const copy = () => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 1500);
    });
  };

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="sheet" role="dialog" aria-label={title}>
        <header className="sheet-header">
          <div className="sheet-title">
            <h2 className="truncate">{title}</h2>
            {subtitle && <span className="truncate">{subtitle}</span>}
          </div>
          <button type="button" className="btn btn-ghost" onClick={copy} disabled={!text}>
            {isCopied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
            {isCopied ? "Copiado" : "Copiar"}
          </button>
          {onSend && (
            <button type="button" className="btn btn-primary" onClick={() => text && onSend(text)} disabled={!text}>
              <Send size={13} aria-hidden />
              {sendLabel}
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}>
            <X size={16} strokeWidth={1.75} aria-hidden />
          </button>
        </header>
        {text === null && !error && (
          <div className="sheet-loading">
            <Spinner size={14} /> Cargando…
          </div>
        )}
        {error && <p className="sheet-error">{error}</p>}
        {text !== null && (
          <pre ref={bodyRef} className="sheet-body mono">
            {text}
          </pre>
        )}
      </section>
    </div>
  );
}
