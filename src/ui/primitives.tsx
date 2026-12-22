import { useRef, type MouseEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import type { StatusKind } from "../lib/gitStatus";
import { LABEL, LETTER } from "../lib/gitStatus";
import { AsciiField } from "./Ascii";
import "./primitives.css";

interface IconButtonProps {
  icon: LucideIcon;
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  shortcut?: string;
  isActive?: boolean;
  size?: number;
}

/** Botón de ícono con nombre accesible y tooltip nativo (incluye el atajo). */
export function IconButton({ icon: Icon, label, onClick, shortcut, isActive, size = 16 }: IconButtonProps) {
  return (
    <button
      type="button"
      className={`icon-btn ${isActive ? "is-active" : ""}`}
      onClick={onClick}
      aria-label={label}
      aria-pressed={isActive}
      title={shortcut ? `${label}  ${shortcut}` : label}
    >
      <Icon size={size} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export interface KeyHint {
  label: string;
  keys: string;
}

/** Barra de teclas al pie (como la de Raycast): a la izquierda el contexto, a la derecha qué hace cada tecla. */
export function KeyBar({ hint, keys }: { hint: ReactNode; keys: readonly KeyHint[] }) {
  return (
    <div className="keybar">
      <span className="keybar-hint truncate">{hint}</span>
      <span className="keybar-keys">
        {keys.map((k) => (
          <span key={k.keys}>
            {k.label} <Kbd>{k.keys}</Kbd>
          </span>
        ))}
      </span>
    </div>
  );
}

export function StatusLetter({ kind }: { kind: StatusKind }) {
  return (
    <span className={`status-letter st-${kind}`} title={LABEL[kind]} aria-label={LABEL[kind]}>
      {LETTER[kind]}
    </span>
  );
}

interface ChipProps {
  icon?: LucideIcon;
  children: ReactNode;
  title?: string;
  /** Texto de código (rama, modelo, ruta): va en mono. */
  isMono?: boolean;
}

/** Dato de contexto chico (rama, worktree, modelo), como los chips del header de Raycast Agents. */
export function Chip({ icon: Icon, children, title, isMono = false }: ChipProps) {
  return (
    <span className={isMono ? "chip mono" : "chip"} title={title}>
      {Icon && <Icon size={12} strokeWidth={1.75} aria-hidden />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * Barra fina de carga (Raycast la pone bajo la búsqueda): avisa que llegan datos sin
 * tapar lo que ya se ve. Ocupa siempre su alto, así aparecer o irse no mueve nada.
 */
export function LoadingBar({ isLoading, label = "Cargando" }: { isLoading: boolean; label?: string }) {
  return (
    <div
      className={isLoading ? "loading-bar is-loading" : "loading-bar"}
      role={isLoading ? "progressbar" : undefined}
      aria-label={isLoading ? label : undefined}
      aria-hidden={!isLoading}
    />
  );
}

export function Spinner({ size = 12 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} role="status" aria-label="Trabajando" />;
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  tone?: "neutral" | "error";
}

export function EmptyState({ icon: Icon, title, children, tone = "neutral" }: EmptyStateProps) {
  return (
    <div className={`empty-state tone-${tone}`}>
      {/* Un error se lee, no se decora. */}
      {tone === "neutral" && <AsciiField cols={36} rows={4} className="empty-art" />}
      <Icon size={22} strokeWidth={1.5} aria-hidden />
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

interface SplitterProps {
  orientation: "vertical" | "horizontal";
  /** Recibe el desplazamiento en px desde que empezó el arrastre. */
  onDrag: (delta: number) => void;
  onDragStart: () => void;
  label: string;
}

/** Paso de las flechas del teclado al mover un divisor. */
const KEY_STEP = 16;

/**
 * Divisor arrastrable (pointer capture: sigue andando si el mouse sale del borde).
 * También se mueve con el teclado: foco + flechas.
 */
export function Splitter({ orientation, onDrag, onDragStart, label }: SplitterProps) {
  const origin = useRef<number | null>(null);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const back = orientation === "vertical" ? "ArrowLeft" : "ArrowUp";
    const forward = orientation === "vertical" ? "ArrowRight" : "ArrowDown";
    if (e.key !== back && e.key !== forward) return;
    e.preventDefault();
    onDragStart();
    onDrag(e.key === forward ? KEY_STEP : -KEY_STEP);
  };
  const axis = (e: React.PointerEvent) => (orientation === "vertical" ? e.clientX : e.clientY);
  return (
    <div
      className={`splitter splitter-${orientation}`}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      // Arrastrar con el mouse no se lleva el foco (con Tab sí): si no, después de mover un
      // divisor las flechas lo siguen moviendo en vez de llegar a la terminal.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        origin.current = axis(e);
        onDragStart();
        document.body.classList.add(`is-resizing-${orientation}`);
      }}
      onPointerMove={(e) => {
        if (origin.current !== null) onDrag(axis(e) - origin.current);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        origin.current = null;
        document.body.classList.remove(`is-resizing-${orientation}`);
      }}
    />
  );
}

/** Resalta en `text` los índices que matchearon en la búsqueda difusa. */
export function Highlight({ text, indices, offset = 0 }: { text: string; indices: number[]; offset?: number }) {
  if (indices.length === 0) return <>{text}</>;
  const marked = new Set(indices.map((i) => i - offset));
  return (
    <>
      {[...text].map((ch, i) =>
        marked.has(i) ? (
          <mark key={i} className="hl">
            {ch}
          </mark>
        ) : (
          ch
        ),
      )}
    </>
  );
}
