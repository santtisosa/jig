/**
 * ⌘K lo escucha `hotkeys.ts` en captura (para ganarle a xterm). Con la paleta abierta,
 * primero le pregunta a la paleta si ⌘K abre o cierra el panel de acciones del ítem
 * elegido; si no lo usa, ⌘K cierra la paleta como siempre.
 */
let handler: (() => boolean) | null = null;

export function setPaletteActionsHandler(next: (() => boolean) | null): void {
  handler = next;
}

/** true si la paleta usó el ⌘K (abrió o cerró el panel de acciones). */
export function togglePaletteActions(): boolean {
  return handler?.() ?? false;
}
