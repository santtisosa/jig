import type { PeersState } from "./peers";

/**
 * Pedidos sin terminar, para que cerrar Jig no los pierda. Se guardan en el momento y no cada
 * tanto: si Jig se cierra entre la entrega y el guardado, el pedido se haría dos veces.
 */
const KEY = "jig-peers";

export interface SavedRequest {
  to: string;
  from: string;
  body: string;
  isReply: boolean;
  workdir?: string;
  queuedAt: number;
  /** Ya se había entregado: no vuelve a la cola. */
  isDelivered: boolean;
}

export function savePeers({ queue, log }: Pick<PeersState, "queue" | "log">): void {
  const queued = Object.entries(queue).flatMap(([to, list]) =>
    list.map(({ id: _id, ...item }): SavedRequest => ({ ...item, to, isDelivered: false })),
  );
  const working = log
    .filter((r) => r.status === "working")
    .map(({ to, from, body, isReply, at }): SavedRequest => ({ to, from, body, isReply, queuedAt: at, isDelivered: true }));
  try {
    localStorage.setItem(KEY, JSON.stringify([...working, ...queued]));
  } catch (e) {
    console.warn("[peers] no pude guardar los pedidos:", e);
    forget();
  }
}

/** Lo guardado antes ya no vale: un pedido entregado figuraría en cola, y al reabrir se haría dos veces. */
function forget(): void {
  try {
    localStorage.removeItem(KEY);
  } catch (e) {
    console.warn("[peers] no pude borrar los pedidos guardados:", e);
  }
}

function isSaved(value: unknown): value is SavedRequest {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const hasTexts = [v.to, v.from, v.body].every((text) => typeof text === "string" && text !== "");
  // La cola es un objeto por destino: «constructor» o «__proto__» no pueden ser una clave.
  if (!hasTexts || (v.to as string) in Object.prototype) return false;
  const hasFlags = typeof v.isReply === "boolean" && typeof v.isDelivered === "boolean";
  return hasFlags &&Number.isFinite(v.queuedAt) && ["string", "undefined"].includes(typeof v.workdir);
}

/** Lo que quedó sin terminar la última vez, en orden. Lo que no se entiende se descarta. */
export function loadPeers(): SavedRequest[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isSaved) : [];
  } catch (e) {
    console.warn("[peers] no pude leer los pedidos guardados:", e);
    return [];
  }
}
