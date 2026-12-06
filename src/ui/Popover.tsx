import { useEffect, useRef, useState, type ReactNode } from "react";

import "./overlay.css";

interface PopoverProps {
  /** El botón que lo abre; recibe si está abierto y cómo alternarlo. */
  trigger: (state: { isOpen: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  width?: number;
  label: string;
}

/**
 * Panel flotante anclado a un botón (vidrio, como el selector de ramas). Se
 * cierra con Escape o con un clic afuera; el botón que lo abre lo alterna.
 */
export function Popover({ trigger, children, align = "left", width = 360, label }: PopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      // Una hoja de logs abierta desde el popover no lo cierra.
      const target = e.target as Element;
      if (target.closest?.(".sheet-backdrop")) return;
      if (anchorRef.current && !anchorRef.current.contains(target)) setIsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".sheet-backdrop")) setIsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  return (
    <span ref={anchorRef} className="popover-anchor">
      {trigger({ isOpen, toggle: () => setIsOpen((v) => !v) })}
      {isOpen && (
        <div className={`popover align-${align}`} style={{ width }} role="dialog" aria-label={label}>
          {children(() => setIsOpen(false))}
        </div>
      )}
    </span>
  );
}
