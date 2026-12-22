import type { ReactNode } from "react";

import "./sectionTitle.css";

interface SectionTitleProps {
  children: ReactNode;
  count?: number;
  /** Botón al final de la línea; aparece al pasar por la sección. */
  action?: ReactNode;
  title?: string;
}

/** El título de sección de toda la app, como el de una terminal: `te esperan ─────── 2`. */
export function SectionTitle({ children, count, action, title }: SectionTitleProps) {
  return (
    <div className="section-title" title={title}>
      <h2>{children}</h2>
      <span className="section-rule" aria-hidden />
      {action}
      {count !== undefined && <span className="section-count tabular">{count}</span>}
    </div>
  );
}
