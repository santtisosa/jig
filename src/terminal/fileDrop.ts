import { listen, TauriEvent } from "@tauri-apps/api/event";

/** Evento que recibe el `.terminal-host` sobre el que se soltaron archivos (`detail` = rutas). */
export const DROP_EVENT = "jig:drop";
const TARGET_CLASS = "is-drop-target";

interface DragPayload {
  paths?: string[];
  /** En macOS wry la manda en puntos de la vista (= px de CSS), aunque Tauri la tipe como física. */
  position: { x: number; y: number };
}

/** La terminal bajo el puntero; con la paleta u otra vista encima, ninguna. */
function terminalAt({ x, y }: DragPayload["position"]): HTMLElement | null {
  return document.elementFromPoint(x, y)?.closest(".terminal-frame")?.querySelector<HTMLElement>(".terminal-host") ?? null;
}

function highlight(host: HTMLElement | null): void {
  for (const el of document.querySelectorAll(`.${TARGET_CLASS}`)) if (el !== host) el.classList.remove(TARGET_CLASS);
  host?.classList.add(TARGET_CLASS);
}

/**
 * Archivos arrastrados desde Finder. Tauri se queda con el arrastre (es el único que conoce las
 * rutas reales), así que el WebView no ve un `drop` normal: se busca la terminal por posición.
 */
export function startFileDrop(): () => void {
  const onMove = ({ payload }: { payload: DragPayload }) => highlight(terminalAt(payload.position));
  const listeners = [
    listen<DragPayload>(TauriEvent.DRAG_ENTER, onMove),
    listen<DragPayload>(TauriEvent.DRAG_OVER, onMove),
    listen(TauriEvent.DRAG_LEAVE, () => highlight(null)),
    listen<DragPayload>(TauriEvent.DRAG_DROP, ({ payload }) => {
      highlight(null);
      if (!payload.paths?.length) return;
      terminalAt(payload.position)?.dispatchEvent(new CustomEvent<string[]>(DROP_EVENT, { detail: payload.paths }));
    }),
  ];
  return () => listeners.forEach((l) => void l.then((stop) => stop()).catch(() => undefined));
}
