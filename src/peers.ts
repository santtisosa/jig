import { create } from "zustand";

import { botGrantDir, bridgeRoster, errorText, type Config, type Project } from "./api";
import { isHooked, projectOfPty, useAgent, type BridgeMsg } from "./agent";
import { useJig } from "./store";
import { sendRawToClaude } from "./terminal/registry";
import { toast } from "./ui/toast";

/**
 * Pedidos entre agentes (`jig-send`) y tuyos a un bot: cola por destino, entrega solo con
 * el destino libre (Claude vivo, sin diálogo, sin turno en curso) y un tope anti-bucle.
 * Un pedido entregado queda «en curso» hasta que su turno termina; si nunca empieza, se
 * corta o el destino nunca se libera, termina «falló» con un aviso: nada queda colgado.
 */

/** Tope anti-bucle: pedidos entre agentes entregados a un mismo destino por ventana. */
const MAX_PER_WINDOW = 8;
const WINDOW_MS = 10 * 60_000;
/** Tras entregar, Claude tarda en arrancar el turno: hasta entonces no se le escribe de nuevo. */
const SETTLE_MS = 5000;
/** Claude relee settings tras un breve "file-stability delay": el acceso llega antes que el pedido. */
const GRANT_SETTLE_MS = 1500;
/** Con pedidos en cola o en curso se vuelve a mirar cada tanto (un turno corto no avisa dos veces). */
const RETRY_MS = 3000;
/** Un pedido que espera más que esto avisa una vez (sigue en cola: el destino puede estar en algo largo). */
const QUEUE_WARN_MS = 10 * 60_000;
/** Entregado pero Claude nunca empezó a trabajar en él (se pegó con un diálogo abierto, etc.). */
const START_TIMEOUT_MS = 2 * 60_000;
/** Quien pide desde la caja «Pedile algo» de un bot. */
export const FROM_YOU = "vos";
/** La actividad es de la sesión: se guardan los últimos. */
const MAX_LOG = 200;

interface Pending {
  id: number;
  from: string;
  isReply: boolean;
  body: string;
  /** Proyecto en cuya carpeta se trabaja (un bot recibe acceso a ella). */
  workdir?: string;
  queuedAt: number;
}

export type RequestStatus = "queued" | "working" | "done" | "failed";

/** Un pedido en la actividad: de quién, para quién y en qué quedó. */
export interface PeerRequest {
  id: number;
  from: string;
  to: string;
  body: string;
  isReply: boolean;
  status: RequestStatus;
  at: number;
}

interface PeersState {
  /** destino → pedidos esperando que se libere. */
  queue: Record<string, Pending[]>;
  /** destino → para quién trabaja ahora (pedido entregado, turno sin terminar). */
  servingFor: Record<string, string>;
  /** Pedidos de la sesión, el más nuevo al final. */
  log: PeerRequest[];
}

export const usePeers = create<PeersState>()(() => ({ queue: {}, servingFor: {}, log: [] }));

/** Pedido entregado que todavía no terminó. */
interface InFlight {
  id: number;
  deliveredAt: number;
  /** Se vio a Claude trabajando después de entregarlo: recién ahí puede quedar «listo». */
  sawWorking: boolean;
}

let nextId = 1;
const inFlight = new Map<string, InFlight>();
const deliveredAt = new Map<string, number[]>();
/** Entregas entre agentes (las tuyas no cuentan para el tope anti-bucle). */
const peerDeliveredAt = new Map<string, number[]>();
/** Destinos frenados por el tope: siguen así hasta que abrís ese agente. */
const blocked = new Set<string>();
/** Pedidos por los que ya se avisó que esperan mucho. */
const warnedSlow = new Set<number>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const projectNamed = (name: string): Project | undefined =>
  useJig.getState().config?.projects.find((p) => p.name === name);

/** Proyecto dueño de `cwd` (la carpeta más larga que la contiene): para pedidos desde un split. */
function projectAt(cwd: string | null): string | undefined {
  if (!cwd) return undefined;
  const inside = (p: Project) => cwd === p.path || cwd.startsWith(`${p.path}/`);
  const matches = (useJig.getState().config?.projects ?? []).filter(inside);
  return matches.sort((a, b) => b.path.length - a.path.length)[0]?.name;
}

function setStatus(id: number, status: RequestStatus): void {
  usePeers.setState((s) => ({ log: s.log.map((r) => (r.id === id ? { ...r, status } : r)) }));
}

/** Termina el pedido en curso de `name` (listo o falló) y lo libera. */
function finish(name: string, status: "done" | "failed"): void {
  const current = inFlight.get(name);
  if (current) setStatus(current.id, status);
  inFlight.delete(name);
  usePeers.setState((s) => {
    if (!(name in s.servingFor)) return s;
    const { [name]: _done, ...servingFor } = s.servingFor;
    return { servingFor };
  });
}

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
  const recent = (peerDeliveredAt.get(name) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  peerDeliveredAt.set(name, recent);
  if (recent.length < MAX_PER_WINDOW) return false;
  blocked.add(name);
  toast.error(
    `Frené los pedidos a ${name}`,
    `Recibió ${MAX_PER_WINDOW} en 10 minutos (¿dos agentes en bucle?). Abrí ${name} para reanudar; los que faltan quedan en cola.`,
  );
  return true;
}

function enqueue(to: string, item: Omit<Pending, "id" | "queuedAt">): void {
  const pending: Pending = { ...item, id: nextId++, queuedAt: Date.now() };
  const entry: PeerRequest = {
    id: pending.id,
    from: item.from,
    to,
    body: item.body,
    isReply: item.isReply,
    status: "queued",
    at: pending.queuedAt,
  };
  usePeers.setState((s) => ({
    queue: { ...s.queue, [to]: [...(s.queue[to] ?? []), pending] },
    log: [...s.log, entry].slice(-MAX_LOG),
  }));
  // Destino sin terminal abierta: arranca en segundo plano (sin sacarte de donde estás).
  useJig.getState().startInBackground(to);
}

function enqueuePeer(msg: Extract<BridgeMsg, { kind: "peer" }>): void {
  const ptyOwner = projectOfPty(msg.pty);
  // Desde un split (sin pty de proyecto) la carpeta solo sirve para nombrar a quién pide.
  const from = ptyOwner ?? projectAt(msg.cwd) ?? "una terminal de Jig";
  // jig-send ya dijo «en cola»: lo que no se puede entregar se avisa, no se pierde callado.
  if (msg.to === from) {
    toast.error(`${from} se mandó un pedido a sí mismo`, "No lo entregué.");
    return;
  }
  if (!projectNamed(msg.to)) {
    toast.error(`No existe «${msg.to}»`, `${from} le mandó un pedido a alguien que ya no está en Jig.`);
    return;
  }
  enqueue(msg.to, {
    from,
    isReply: msg.reply,
    body: msg.body,
    // Acceso solo a la carpeta del que pide según Jig, nunca a la que dice el mensaje (`cwd` lo escribe el agente).
    workdir: msg.reply ? undefined : ptyOwner,
  });
}

/** Pedido tuyo a un bot (caja «Pedile algo»): misma cola, y acceso a la carpeta de `project`. */
export function askBot(name: string, body: string, project: string | null): void {
  enqueue(name, { from: FROM_YOU, isReply: false, body, workdir: project ?? undefined });
  deliverPending();
}

/** Texto que recibe Claude. Un pedido tuyo va sin etiqueta: no hay a quién responderle con jig-send. */
function messageFor(item: Pending, workdirPath: string | undefined): string {
  if (item.from === FROM_YOU) {
    return workdirPath ? `(trabajá en la carpeta de ${item.workdir}: ${workdirPath}) ${item.body}` : item.body;
  }
  const tag = item.isReply ? "respuesta" : "pedido";
  const where = workdirPath ? ` (carpeta de ${item.workdir}: ${workdirPath})` : "";
  return `[${tag} de ${item.from}]${where} ${item.body}`;
}

async function deliver(name: string, item: Pending): Promise<void> {
  const target = projectNamed(name);
  const workdir = item.workdir ? projectNamed(item.workdir) : undefined;
  deliveredAt.set(name, [...(deliveredAt.get(name) ?? []), Date.now()]);
  if (item.from !== FROM_YOU) peerDeliveredAt.set(name, [...(peerDeliveredAt.get(name) ?? []), Date.now()]);
  usePeers.setState((s) => ({
    queue: { ...s.queue, [name]: (s.queue[name] ?? []).filter((p) => p.id !== item.id) },
    servingFor: item.isReply ? s.servingFor : { ...s.servingFor, [name]: item.from },
  }));
  // Una respuesta solo se entrega; un pedido queda «en curso» hasta que termine su turno.
  if (item.isReply) setStatus(item.id, "done");
  else {
    inFlight.set(name, { id: item.id, deliveredAt: Date.now(), sawWorking: false });
    setStatus(item.id, "working");
  }
  try {
    if (!target) throw new Error(`${name} ya no está en Jig.`);
    // Un bot trabaja sobre la carpeta del proyecto que le pide algo.
    if (target.bot && workdir && !workdir.bot) {
      await botGrantDir(name, workdir.path);
      await new Promise((r) => setTimeout(r, GRANT_SETTLE_MS));
    }
    const isSent = await sendRawToClaude(target.path, messageFor(item, workdir?.path), false);
    if (!isSent) throw new Error(`${name} no tiene Claude abierto en su terminal.`);
  } catch (e) {
    if (item.isReply) setStatus(item.id, "failed");
    else finish(name, "failed");
    toast.error(`No pude entregarle el pedido a ${name}`, errorText(e));
  }
}

/** Pedidos en curso: marca si Claude empezó y cierra los que terminaron o nunca arrancaron. */
function settleInFlight(): void {
  const { status } = useAgent.getState();
  for (const [name, current] of inFlight) {
    if (status[name] === "working") current.sawWorking = true;
    if (!isFree(name)) continue;
    if (current.sawWorking) finish(name, "done");
    else if (Date.now() - current.deliveredAt > START_TIMEOUT_MS) {
      finish(name, "failed");
      toast.error(`${name} no empezó el pedido`, "Mirá su terminal: puede haber quedado un diálogo abierto.");
    }
  }
}

/** Saca de la cola los pedidos a destinos quitados; avisa (una vez) de los que esperan mucho. */
function dropStale(): void {
  const gone: Pending[] = [];
  for (const [name, list] of Object.entries(usePeers.getState().queue)) {
    if (!projectNamed(name)) {
      gone.push(...list);
      if (list.length > 0) toast.error(`No pude entregarle ${list.length} pedido(s) a ${name}`, `${name} ya no está en Jig.`);
      continue;
    }
    const slow = list.find((p) => !warnedSlow.has(p.id) && Date.now() - p.queuedAt > QUEUE_WARN_MS);
    if (!slow) continue;
    list.forEach((p) => warnedSlow.add(p.id));
    toast.error(`${name} lleva 10 minutos sin poder recibir pedidos`, "Siguen en cola. Mirá su terminal por si quedó trabado.");
  }
  if (gone.length === 0) return;
  const ids = new Set(gone.map((item) => item.id));
  usePeers.setState((s) => ({
    queue: Object.fromEntries(Object.entries(s.queue).filter(([n]) => projectNamed(n))),
  }));
  for (const id of ids) setStatus(id, "failed");
}

/** Primer pedido entregable: uno tuyo pasa aunque el destino esté frenado por el tope. */
function nextDeliverable(name: string, list: Pending[]): Pending | undefined {
  const hasPeerItems = list.some((p) => p.from !== FROM_YOU);
  const isBlocked = hasPeerItems && isOverLimit(name);
  return list.find((p) => p.from === FROM_YOU || !isBlocked);
}

/** Entrega lo que esté en cola a cada destino libre. */
function deliverPending(): void {
  settleInFlight();
  dropStale();
  for (const [name, list] of Object.entries(usePeers.getState().queue)) {
    if (list.length === 0 || inFlight.has(name) || !isFree(name)) continue;
    const item = nextDeliverable(name, list);
    if (item) void deliver(name, item);
  }
  clearTimeout(retryTimer);
  const isPending = Object.values(usePeers.getState().queue).some((list) => list.length > 0) || inFlight.size > 0;
  if (isPending) retryTimer = setTimeout(deliverPending, RETRY_MS);
}

/** Cada mensaje del puente: los `peer` entran a la cola; cualquier otro puede liberar a un destino. */
export function handlePeerMsg(msg: BridgeMsg): void {
  if (msg.kind === "peer") enqueuePeer(msg);
  deliverPending();
}

function syncRoster(config: Config | null): void {
  if (!config) return;
  bridgeRoster(config.projects.map((p) => [p.name, p.path])).catch((e: unknown) =>
    console.warn("[peers] roster:", errorText(e)),
  );
}

/** Roster de `jig-send` al día y seguimiento de los pedidos en curso. Devuelve la limpieza. */
export function startPeers(): () => void {
  syncRoster(useJig.getState().config);
  const stopJig = useJig.subscribe((s, prev) => {
    if (s.config !== prev.config) syncRoster(s.config);
    // Reiniciar el Claude de un destino corta su pedido: no quedó hecho.
    for (const name of [...inFlight.keys()]) {
      const isRestarted =
        s.mainRestarts[name] !== prev.mainRestarts[name] || s.restarts[name] !== prev.restarts[name];
      if (isRestarted) {
        finish(name, "failed");
        toast.error(`Se cortó el pedido de ${name}`, "Su Claude se reinició antes de terminarlo.");
      }
    }
    // Abrir un destino frenado = lo viste: se reanudan sus pedidos.
    if (s.activeProject !== prev.activeProject && blocked.delete(s.activeProject ?? "")) {
      peerDeliveredAt.delete(s.activeProject ?? "");
      deliverPending();
    }
  });
  const stopAgent = useAgent.subscribe((s, prev) => {
    for (const [name, current] of [...inFlight]) {
      if (s.status[name] === "working") current.sawWorking = true;
      // Claude salió (/exit, se cerró): el pedido no se terminó.
      if (prev.live[name] && !s.live[name]) {
        finish(name, "failed");
        toast.error(`Se cortó el pedido de ${name}`, "Su Claude se cerró antes de terminarlo.");
      }
    }
  });
  return () => {
    stopJig();
    stopAgent();
  };
}
