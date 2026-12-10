import { create } from "zustand";

import { botGrantDir, bridgeRoster, errorText, type Config } from "./api";
import { isHooked, projectOfPty, useAgent, type BridgeMsg } from "./agent";
import { useJig } from "./store";
import { sendRawToClaude } from "./terminal/registry";
import { toast } from "./ui/toast";

/**
 * Pedidos entre agentes (`jig-send`): cola por destino, entrega solo con el destino
 * libre (Claude vivo, sin diálogo, sin turno en curso) y un tope anti-bucle.
 */

/** Tope anti-bucle: pedidos entregados a un mismo destino por ventana de tiempo. */
const MAX_PER_WINDOW = 8;
const WINDOW_MS = 10 * 60_000;
/** Tras entregar, Claude tarda en arrancar el turno: hasta entonces no se le escribe de nuevo. */
const SETTLE_MS = 5000;
/** Claude relee settings tras un breve "file-stability delay": el acceso llega antes que el pedido. */
const GRANT_SETTLE_MS = 1500;
/** Con pedidos en cola se vuelve a mirar cada tanto (un turno corto o el tope no avisan solos). */
const RETRY_MS = 3000;

interface Pending {
  from: string;
  isReply: boolean;
  body: string;
}

interface PeersState {
  /** destino → pedidos esperando que se libere. */
  queue: Record<string, Pending[]>;
  /** destino → para quién trabaja ahora (pedido entregado, turno sin terminar). */
  servingFor: Record<string, string>;
}

export const usePeers = create<PeersState>()(() => ({ queue: {}, servingFor: {} }));

const deliveredAt = new Map<string, number[]>();
/** Destinos frenados por el tope: siguen así hasta que abrís ese agente. */
const blocked = new Set<string>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const projectNamed = (name: string) => useJig.getState().config?.projects.find((p) => p.name === name);

/** Libre = Claude vivo con hooks, sin turno en curso y sin un diálogo/permiso esperándote. */
function isFree(name: string): boolean {
  const { status, reason } = useAgent.getState();
  const last = Math.max(0, ...(deliveredAt.get(name) ?? []));
  // Terminal recién abierta: todavía sin estado = idle.
  const current = status[name] ?? "idle";
  const isResting = current === "idle" || current === "attention";
  return isHooked(name) && isResting && !reason[name] && Date.now() - last > SETTLE_MS;
}

/** Pasar el tope frena al destino hasta que lo abras: un bucle no se reanuda solo. */
function isOverLimit(name: string): boolean {
  if (blocked.has(name)) return true;
  const recent = (deliveredAt.get(name) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  deliveredAt.set(name, recent);
  if (recent.length < MAX_PER_WINDOW) return false;
  blocked.add(name);
  toast.error(
    `Frené los pedidos a ${name}`,
    `Recibió ${MAX_PER_WINDOW} en 10 minutos (¿dos agentes en bucle?). Abrí ${name} para reanudar; los que faltan quedan en cola.`,
  );
  return true;
}

function enqueue(msg: Extract<BridgeMsg, { kind: "peer" }>): void {
  const from = projectOfPty(msg.pty) ?? "una terminal de Jig";
  if (msg.to === from || !projectNamed(msg.to)) return;
  const item: Pending = { from, isReply: msg.reply, body: msg.body };
  usePeers.setState((s) => ({ queue: { ...s.queue, [msg.to]: [...(s.queue[msg.to] ?? []), item] } }));
  // Destino sin terminal abierta: arranca en segundo plano (sin sacarte de donde estás).
  useJig.getState().startInBackground(msg.to);
}

async function deliver(name: string, item: Pending): Promise<void> {
  const target = projectNamed(name);
  const sender = projectNamed(item.from);
  deliveredAt.set(name, [...(deliveredAt.get(name) ?? []), Date.now()]);
  usePeers.setState((s) => {
    const { [name]: _done, ...serving } = s.servingFor;
    return {
      queue: { ...s.queue, [name]: (s.queue[name] ?? []).slice(1) },
      servingFor: item.isReply ? serving : { ...serving, [name]: item.from },
    };
  });
  if (!target) return;
  try {
    // Un bot trabaja sobre la carpeta del proyecto que le pide algo.
    const needsAccess = target.bot && sender && !sender.bot && !item.isReply;
    if (needsAccess) {
      await botGrantDir(name, sender.path);
      await new Promise((r) => setTimeout(r, GRANT_SETTLE_MS));
    }
    const tag = item.isReply ? "respuesta" : "pedido";
    const where = sender && !item.isReply ? ` (carpeta de ${item.from}: ${sender.path})` : "";
    const isSent = await sendRawToClaude(target.path, `[${tag} de ${item.from}]${where} ${item.body}`, false);
    if (!isSent) throw new Error(`${name} no tiene Claude abierto en su terminal.`);
  } catch (e) {
    toast.error(`No pude entregarle el pedido a ${name}`, errorText(e));
  }
}

/** Entrega lo que esté en cola a cada destino libre. */
function deliverPending(): void {
  const { queue, servingFor } = usePeers.getState();
  // El turno del pedido terminó: ya no trabaja "para" nadie.
  const finished = Object.keys(servingFor).filter(isFree);
  if (finished.length > 0) {
    usePeers.setState((s) => ({
      servingFor: Object.fromEntries(Object.entries(s.servingFor).filter(([n]) => !finished.includes(n))),
    }));
  }
  for (const [name, list] of Object.entries(queue)) {
    if (list.length === 0 || !isFree(name) || isOverLimit(name)) continue;
    void deliver(name, list[0]);
  }
  clearTimeout(retryTimer);
  const hasQueued = Object.values(usePeers.getState().queue).some((list) => list.length > 0);
  if (hasQueued) retryTimer = setTimeout(deliverPending, RETRY_MS);
}

/** Cada mensaje del puente: los `peer` entran a la cola; cualquier otro puede liberar a un destino. */
export function handlePeerMsg(msg: BridgeMsg): void {
  if (msg.kind === "peer") enqueue(msg);
  deliverPending();
}

function syncRoster(config: Config | null): void {
  if (!config) return;
  bridgeRoster(config.projects.map((p) => [p.name, p.path])).catch((e: unknown) =>
    console.warn("[peers] roster:", errorText(e)),
  );
}

/** Mantiene el roster de `jig-send` al día con la config. Devuelve la limpieza. */
export function startPeers(): () => void {
  syncRoster(useJig.getState().config);
  return useJig.subscribe((s, prev) => {
    if (s.config !== prev.config) syncRoster(s.config);
    // Abrir un destino frenado = lo viste: se reanudan sus pedidos.
    if (s.activeProject !== prev.activeProject && blocked.delete(s.activeProject ?? "")) {
      deliveredAt.delete(s.activeProject ?? "");
      deliverPending();
    }
  });
}
