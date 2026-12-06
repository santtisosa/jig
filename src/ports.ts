import { create } from "zustand";

import { errorText, listeningPorts, type ListeningPort } from "./api";

/** Cada cuánto se mira qué dev servers están escuchando (solo con la ventana visible). */
const POLL_MS = 5000;
/** Procesos que escuchan pero no son tu dev server (Claude abre un puerto para el IDE). */
const IGNORED = new Set(["claude", "claude.exe", "jig", "Code Helper", "Cursor Helper"]);

interface PortsState {
  all: ListeningPort[];
  error: string | null;
  refresh: () => Promise<void>;
}

export const usePorts = create<PortsState>()((set) => ({
  all: [],
  error: null,
  refresh: async () => {
    try {
      set({ all: await listeningPorts(), error: null });
    } catch (e) {
      set({ error: errorText(e) });
    }
  },
}));

/** Puertos de un proyecto: el proceso corre dentro de su carpeta. */
export function portsOf(all: ListeningPort[], projectPath: string): ListeningPort[] {
  const prefix = projectPath.endsWith("/") ? projectPath : `${projectPath}/`;
  return all
    .filter((p) => p.cwd && (p.cwd === projectPath || p.cwd.startsWith(prefix)) && !IGNORED.has(p.command))
    .sort((a, b) => a.port - b.port);
}

/** Arranca el sondeo; devuelve cómo pararlo. Se pausa con la ventana oculta. */
export function startPortsWatcher(): () => void {
  const tick = () => {
    if (document.visibilityState === "visible") void usePorts.getState().refresh();
  };
  tick();
  const timer = setInterval(tick, POLL_MS);
  document.addEventListener("visibilitychange", tick);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", tick);
  };
}
