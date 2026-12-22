import { useEffect, useRef } from "react";

/**
 * Teclado del tablero del Harness (como las listas de Raycast): ↑↓ recorren las tareas en el
 * orden de las columnas, N escribe una tarea nueva, ↵ la acción principal, ⌘↵ la secundaria, Esc cierra el detalle.
 */

/** La tarea siguiente (delta 1) o anterior (-1); sin selección, la primera o la última. */
export function step(ids: readonly string[], selectedId: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = selectedId ? ids.indexOf(selectedId) : -1;
  if (at === -1) return delta === 1 ? ids[0] : ids[ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))];
}

/** Escribiendo en un campo o con un diálogo abierto (la búsqueda): las teclas no son del tablero. */
function isElsewhere(e: KeyboardEvent): boolean {
  const el = e.target instanceof HTMLElement ? e.target : null;
  const isTyping = !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
  return e.defaultPrevented || isTyping || !!document.querySelector('[role="dialog"]');
}

/** Con el foco en un botón del detalle («Detener», «Descartar»), Enter lo aprieta: no es del tablero. */
function isOnControl(e: KeyboardEvent): boolean {
  return e.target instanceof HTMLElement && e.target.closest(".run-detail button, .run-detail a") !== null;
}

interface BoardKeys {
  ids: readonly string[];
  selectedId: string | null;
  select: (id: string | null) => void;
  onCreate: () => void;
  onPrimary: () => void;
  onSecondary: () => void;
}

export function useBoardKeys(keys: BoardKeys): void {
  // Ref: el listener se registra una vez y siempre ve lo último.
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isElsewhere(e) || e.altKey || e.ctrlKey) return;
      const { ids, selectedId, select, onCreate, onPrimary, onSecondary } = latest.current;
      const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (move !== 0 && !e.metaKey) {
        e.preventDefault();
        select(step(ids, selectedId, move));
      } else if (e.key.toLowerCase() === "n" && !e.metaKey) {
        // preventDefault: la "n" no se escribe en el campo que recibe el foco.
        e.preventDefault();
        onCreate();
      } else if (e.key === "Enter" && selectedId && !isOnControl(e)) {
        e.preventDefault();
        if (e.metaKey) onSecondary();
        else onPrimary();
      } else if (e.key === "Escape" && selectedId && !e.metaKey) {
        e.preventDefault();
        select(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
