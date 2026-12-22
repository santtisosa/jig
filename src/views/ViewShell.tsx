import type { ReactNode } from "react";
import { motion } from "motion/react";

import { AsciiGl } from "../ui/AsciiGl";
import "./views.css";

interface ViewShellProps {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** `null`: sin textura (cuando adentro ya hay cosas que se mueven). */
  pattern?: "plasma" | "waves" | "rain" | null;
  /** Fija abajo, fuera del scroll (la barra de teclas). */
  footer?: ReactNode;
  children: ReactNode;
}

/** Página de pantalla completa (Agentes, Harness, Claude): encabezado compacto con textura ASCII viva. */
export function ViewShell({ title, subtitle, actions, pattern = "waves", footer, children }: ViewShellProps) {
  return (
    <section className="workspace view" aria-label={title}>
      <header className="view-hero" data-tauri-drag-region>
        {pattern && <AsciiGl pattern={pattern} cols={140} rows={5} className="view-hero-art" />}
        <div className="view-hero-text" data-tauri-drag-region>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="view-hero-actions">{actions}</div>}
      </header>
      {/* layoutScroll: las animaciones de layout de adentro descuentan el scroll. */}
      <motion.div layoutScroll className="view-body">
        {children}
      </motion.div>
      {footer}
    </section>
  );
}

interface CardProps {
  title?: string;
  hint?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Card({ title, hint, actions, className = "", children }: CardProps) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {hint && <p className="card-hint">{hint}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/** Un número con su etiqueta: celda de la tira de métricas (`.stats`). */
export function Stat({ label, value, detail }: { label: string; value: ReactNode; detail?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value tabular">{value}</span>
      {detail && <span className="stat-detail">{detail}</span>}
    </div>
  );
}
