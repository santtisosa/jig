import { openUrl } from "@tauri-apps/plugin-opener";

import { useJig } from "../store";
import { toast } from "../ui/toast";

/** Solo esquemas seguros: un link de la terminal podría ser `javascript:` o `file:`. */
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Abre un link en el navegador elegido en Ajustes (vacío = el predeterminado de macOS). */
export function openLink(url: string): void {
  if (!SAFE_URL.test(url)) {
    toast.error("No abro ese link", url);
    return;
  }
  const browser = useJig.getState().prefs.browser || undefined;
  openUrl(url, browser).catch((e: unknown) => {
    toast.error(browser ? `No pude abrirlo en ${browser}` : "No pude abrir el link", String(e));
  });
}
