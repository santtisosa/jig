import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

/** Notificación del sistema si ya hay permiso (no lo pide: eso lo hace agent.ts al primer aviso). */
export async function notify(title: string, body: string): Promise<void> {
  try {
    if (await isPermissionGranted()) sendNotification({ title, body });
  } catch (e) {
    console.warn("[notificación]", e);
  }
}
