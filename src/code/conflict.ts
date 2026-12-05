export type DiskChange = "ignore" | "reload" | "conflict" | "deleted";

/**
 * Qué hacer cuando el archivo abierto cambia en disco.
 * - `disk`: contenido nuevo en disco (`null` si se borró).
 * - `saved`: último contenido que cargamos o guardamos.
 * - `buffer`: lo que hay en el editor.
 *
 * TODO(human): la decisión de conflicto. Default:
 * igual a lo último cargado/guardado → era nuestro ⌘S; sin cambios sin guardar
 * (o Claude escribió exactamente lo mismo que tu buffer) → recargar; si no, barra.
 */
export function resolveDiskChange(disk: string | null, saved: string, buffer: string): DiskChange {
  if (disk === null) return "deleted";
  if (disk === saved) return "ignore";
  if (buffer === saved || buffer === disk) return "reload";
  return "conflict";
}
