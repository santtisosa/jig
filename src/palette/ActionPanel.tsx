import { useEffect, useMemo, useRef, useState } from "react";

import { fuzzyRank } from "../lib/fuzzy";
import { Kbd } from "../ui/primitives";
import { matchesShortcut, type ItemAction } from "./itemActions";

interface ActionPanelProps {
  /** Nombre del ítem: encabeza el panel («Atlas»). */
  title: string;
  actions: ItemAction[];
  /** Volver a la lista (Esc o ⌘K otra vez). */
  onBack: () => void;
  /** Una acción corrió: se cierra la paleta. */
  onDone: () => void;
}

/**
 * Panel de acciones del ítem elegido (Raycast: ⌘K). Búsqueda propia, lista plana al
 * buscar, lo destructivo al final en «Peligro» con un segundo ↵ para confirmar.
 */
export function ActionPanel({ title, actions, onBack, onDone }: ActionPanelProps) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    const q = query.trim();
    if (q) return fuzzyRank(actions, q, (a) => a.label, actions.length).map((r) => r.item);
    // Sin búsqueda: lo seguro primero, lo destructivo al final (sección «Peligro»).
    return [...actions.filter((a) => !a.isDanger), ...actions.filter((a) => a.isDanger)];
  }, [actions, query]);

  useEffect(() => setSelected(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const run = (action: ItemAction | undefined) => {
    if (!action) return;
    if (action.isDanger && confirmingId !== action.id) {
      setConfirmingId(action.id);
      return;
    }
    onDone();
    action.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // El panel es dueño del teclado: la lista de atrás no se mueve.
    e.stopPropagation();
    const byShortcut = actions.find((a) => a.shortcut && matchesShortcut(e.nativeEvent, a.shortcut));
    if (byShortcut) {
      e.preventDefault();
      run(byShortcut);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(visible.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(visible[selected]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onBack();
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  };

  const hasQuery = query.trim().length > 0;
  let isDangerShown = false;
  return (
    <div className="action-panel" role="dialog" aria-label={`Acciones de ${title}`} onKeyDown={onKeyDown}>
      <div className="action-panel-title truncate">{title}</div>
      <div className="action-panel-list" role="listbox" ref={listRef}>
        {visible.length === 0 && <p className="action-panel-empty">Ninguna acción coincide.</p>}
        {visible.map((action, index) => {
          const header = !hasQuery && action.isDanger && !isDangerShown;
          if (action.isDanger) isDangerShown = true;
          const isConfirming = confirmingId === action.id;
          const Icon = action.icon;
          return (
            <div key={action.id}>
              {header && <div className="action-panel-section">Peligro</div>}
              <div
                role="option"
                aria-selected={index === selected}
                data-index={index}
                className={[
                  "palette-item",
                  index === selected ? "is-selected" : "",
                  action.isDanger ? "is-danger" : "",
                ].join(" ")}
                onMouseMove={() => index !== selected && setSelected(index)}
                onClick={() => run(action)}
              >
                <span className="palette-leading">
                  <Icon size={14} strokeWidth={1.75} aria-hidden />
                </span>
                <span className="palette-label truncate">
                  {isConfirming ? "¿Seguro? ↵ otra vez" : action.label}
                </span>
                {action.shortcut && <Kbd>{action.shortcut}</Kbd>}
              </div>
            </div>
          );
        })}
      </div>
      <input
        autoFocus
        className="action-panel-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Buscar acciones…"
        aria-label="Buscar acciones"
        spellCheck={false}
      />
    </div>
  );
}
