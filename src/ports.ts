import { create } from "zustand";

import { errorText, listeningPorts, tunnelList, tunnelStart, tunnelStop, type ListeningPort } from "./api";
import { toast } from "./ui/toast";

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
      const all = await listeningPorts();
      set({ all, error: null });
      cutAbandonedTunnels(all);
    } catch (e) {
      set({ error: errorText(e) });
    }
  },
}));

/**
 * Un link público cuyo puerto dejó de escuchar se corta (si no, lo próximo que
 * use ese puerto quedaría expuesto). Con margen: air o make dev sueltan el
 * puerto unos segundos en cada rebuild, y cortar ahí cambiaría el link.
 */
const TUNNEL_GRACE_MS = 30_000;
const missingSince = new Map<number, number>();

function cutAbandonedTunnels(all: ListeningPort[]): void {
  const live = new Set(all.map((p) => p.port));
  const now = Date.now();
  for (const port of Object.keys(useTunnels.getState().byPort).map(Number)) {
    if (live.has(port)) {
      missingSince.delete(port);
      continue;
    }
    const since = missingSince.get(port) ?? now;
    missingSince.set(port, since);
    if (now - since >= TUNNEL_GRACE_MS) {
      missingSince.delete(port);
      void useTunnels.getState().unshare(port);
    }
  }
}

/** Links públicos (ngrok) por puerto. Viven en Rust: esto es el espejo para la UI. */
interface TunnelsState {
  byPort: Record<number, string>;
  pending: number[];
  share: (port: number) => Promise<void>;
  unshare: (port: number) => Promise<void>;
  sync: () => Promise<void>;
}

export const useTunnels = create<TunnelsState>()((set, get) => ({
  byPort: {},
  pending: [],
  share: async (port) => {
    set((s) => ({ pending: [...s.pending, port] }));
    try {
      const { url } = await tunnelStart(port);
      set((s) => ({ byPort: { ...s.byPort, [port]: url } }));
      await navigator.clipboard.writeText(url).catch(() => undefined);
      toast.ok(`:${port} es público`, `${url} (copiado). Cualquiera con el link entra.`);
    } catch (e) {
      toast.error("No pude compartirlo", errorText(e));
    } finally {
      set((s) => ({ pending: s.pending.filter((p) => p !== port) }));
    }
  },
  unshare: async (port) => {
    try {
      await tunnelStop(port);
      const rest = Object.fromEntries(Object.entries(get().byPort).filter(([p]) => Number(p) !== port));
      set({ byPort: rest });
      toast.ok(`:${port} dejó de ser público`);
    } catch (e) {
      toast.error("No pude cortar el link", errorText(e));
    }
  },
  sync: async () => {
    try {
      const list = await tunnelList();
      set({ byPort: Object.fromEntries(list.map((t) => [t.port, t.url])) });
    } catch {
      // Sin túneles o sin backend: no hay nada que mostrar.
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
    if (document.visibilityState !== "visible") return;
    void usePorts.getState().refresh();
    // ngrok puede morir solo (red, sesión vencida): sin esto el link seguía figurando público.
    // Con uno arrancando no se pisa la lista (todavía no figura en el backend).
    const tunnels = useTunnels.getState();
    if (Object.keys(tunnels.byPort).length > 0 && tunnels.pending.length === 0) void tunnels.sync();
  };
  tick();
  const timer = setInterval(tick, POLL_MS);
  document.addEventListener("visibilitychange", tick);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", tick);
  };
}
