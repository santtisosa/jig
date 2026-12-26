import { useEffect, useMemo, useRef, useState } from "react";
import { GripVertical, X } from "lucide-react";

import { agentOf, mainStartup } from "../agentKind";
import type { Project } from "../api";
import { useJig } from "../store";
import { Splitter } from "../ui/primitives";
import { Composer } from "./Composer";
import { terminalKey } from "./keys";
import { TerminalPane } from "./TerminalPane";
import { layoutOf, leaf, leafIds, MAIN_PANE, sideAt, type Rect, type Side } from "./splitLayout";

const SINGLE = leaf(MAIN_PANE);
/** Píxeles que hay que mover el mouse antes de que la barra empiece a arrastrar. */
const DRAG_THRESHOLD = 4;

interface SplitAreaProps {
  project: Project;
  isActive: boolean;
}

interface DragState {
  id: string;
  startX: number;
  startY: number;
  isDragging: boolean;
  drop: { id: string; side: Side } | null;
}

const pct = (n: number) => `${n * 100}%`;
const rectStyle = (r: Rect) => ({ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) });

/** Mitad del rectángulo destino donde va a caer el panel (lo que se resalta al arrastrar). */
function dropRect(r: Rect, side: Side): Rect {
  if (side === "left") return { ...r, w: r.w / 2 };
  if (side === "right") return { ...r, x: r.x + r.w / 2, w: r.w / 2 };
  if (side === "top") return { ...r, h: r.h / 2 };
  return { ...r, y: r.y + r.h / 2, h: r.h / 2 };
}

/**
 * Terminal de Claude + splits. Todos los paneles son hermanos con `key` estable y se
 * posicionan en absoluto desde el árbol: mover uno no lo desmonta (no se corta el proceso).
 */
export function SplitArea({ project, isActive }: SplitAreaProps) {
  const name = project.name;
  // Cambiar de conversación cambia el comando: TerminalPane relanza la PTY sola.
  const sessionStartup = useJig((s) => s.sessionStartup[name]);
  const mainRestart = useJig((s) => s.mainRestarts[name] ?? 0);
  const isComposerOpen = useJig((s) => s.isComposerOpen);
  const setComposerOpen = useJig((s) => s.setComposerOpen);
  const tree = useJig((s) => s.splits[name]) ?? SINGLE;
  const closeSplit = useJig((s) => s.closeSplit);
  const moveSplit = useJig((s) => s.moveSplit);
  const setSplitRatio = useJig((s) => s.setSplitRatio);
  const setFocusedSplit = useJig((s) => s.setFocusedSplit);
  const layout = useMemo(() => layoutOf(tree), [tree]);
  // Orden fijo (por id, no por posición): mover no reordena el DOM.
  const ids = useMemo(() => leafIds(tree).sort(), [tree]);
  const isSplit = ids.length > 1;
  const areaRef = useRef<HTMLDivElement>(null);
  const ratioStart = useRef(0);
  const [drag, setDrag] = useState<DragState | null>(null);

  // Al cerrar un split con foco, el foco cae al body: devolverlo a Claude.
  useEffect(() => {
    if (!isActive || document.activeElement !== document.body) return;
    areaRef.current?.querySelector<HTMLElement>(`[data-pane="${MAIN_PANE}"] .xterm-helper-textarea`)?.focus();
  }, [ids.length, isActive]);

  /** Panel y lado bajo el puntero, en fracciones del área. */
  const dropAt = (clientX: number, clientY: number, dragged: string) => {
    const box = areaRef.current?.getBoundingClientRect();
    if (!box) return null;
    const x = (clientX - box.left) / box.width;
    const y = (clientY - box.top) / box.height;
    const target = ids.find((id) => {
      const r = layout.leaves[id];
      return r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    });
    return target && target !== dragged ? { id: target, side: sideAt(layout.leaves[target], x, y) } : null;
  };

  const barHandlers = (id: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || (e.target as Element).closest("button")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ id, startX: e.clientX, startY: e.clientY, isDragging: false, drop: null });
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!drag) return;
      const moved = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= DRAG_THRESHOLD;
      if (!drag.isDragging && !moved) return;
      setDrag({ ...drag, isDragging: true, drop: dropAt(e.clientX, e.clientY, drag.id) });
    },
    onPointerUp: (e: React.PointerEvent) => {
      e.currentTarget.releasePointerCapture(e.pointerId);
      if (drag?.drop) moveSplit(name, drag.id, drag.drop.id, drag.drop.side);
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  });

  return (
    <div ref={areaRef} className={`split-area ${isSplit ? "is-split" : ""} ${drag?.isDragging ? "is-dragging" : ""}`}>
      {ids.map((id) => {
        const isMain = id === MAIN_PANE;
        return (
          <div
            key={id}
            data-pane={id}
            className={`split-pane ${drag?.isDragging && drag.id === id ? "is-dragged" : ""}`}
            style={rectStyle(layout.leaves[id])}
            onFocusCapture={() => setFocusedSplit(name, id)}
          >
            {isSplit && (
              <header className="split-pane-bar" {...barHandlers(id)} title="Arrastrá para mover">
                <GripVertical size={12} strokeWidth={2} aria-hidden />
                <span className="mono truncate">{isMain ? agentOf(project) : "shell"}</span>
                {!isMain && (
                  <button
                    type="button"
                    className="split-pane-close"
                    aria-label="Cerrar split (corta el proceso)"
                    title="Cerrar (corta el proceso)"
                    onClick={() => closeSplit(name, id)}
                  >
                    <X size={12} strokeWidth={2} aria-hidden />
                  </button>
                )}
              </header>
            )}
            <div className="split-pane-body">
              {isMain ? (
                <TerminalPane
                  key={mainRestart}
                  cwd={project.path}
                  startup={mainStartup(project, sessionStartup)}
                  isVisible={isActive}
                  agentProject={name}
                  shouldAutoFocus
                  terminalKey={terminalKey(project.path, MAIN_PANE)}
                  paneCount={ids.length}
                />
              ) : (
                <TerminalPane
                  cwd={project.path}
                  isVisible={isActive}
                  onExit={() => closeSplit(name, id)}
                  shouldFocusOnOpen
                  terminalKey={terminalKey(project.path, id)}
                />
              )}
              {isMain && isActive && isComposerOpen && (
                <Composer project={project} onClose={() => setComposerOpen(false)} />
              )}
            </div>
          </div>
        );
      })}
      {layout.dividers.map((d) => {
        const isRow = d.dir === "row";
        const at = isRow ? d.rect.x + d.rect.w * d.ratio : d.rect.y + d.rect.h * d.ratio;
        const style = isRow
          ? { left: pct(at), top: pct(d.rect.y), height: pct(d.rect.h) }
          : { top: pct(at), left: pct(d.rect.x), width: pct(d.rect.w) };
        return (
          <div key={`div:${d.path}`} className={`split-divider is-${d.dir}`} style={style}>
            <Splitter
              orientation={isRow ? "vertical" : "horizontal"}
              label="Tamaño del split"
              onDragStart={() => (ratioStart.current = d.ratio)}
              onDrag={(delta) => {
                const area = areaRef.current;
                if (!area) return;
                // Px del arrastre sobre el tamaño en px de ESTE split, no del área entera.
                const size = isRow ? area.clientWidth * d.rect.w : area.clientHeight * d.rect.h;
                setSplitRatio(name, d.path, ratioStart.current + delta / size);
              }}
            />
          </div>
        );
      })}
      {drag?.drop && layout.leaves[drag.drop.id] && (
        <div className="split-drop" style={rectStyle(dropRect(layout.leaves[drag.drop.id], drag.drop.side))} />
      )}
    </div>
  );
}
