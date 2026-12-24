import { useAgent, type AgentStatus } from "./agent";
import { usePeers } from "./peers";
import { useJig } from "./store";

/**
 * El estado de un agente tal como se muestra. Sale de un solo lugar para que la barra,
 * Bots, Agentes y el Dock no se contradigan. `AgentStatus` (agent.ts) sigue siendo la
 * señal cruda: la cola de pedidos de peers.ts depende de ella.
 */
export type AgentState =
  | "closed"
  | "permission"
  | "question"
  | "working"
  | "failed"
  | "done"
  | "queued"
  | "offline"
  | "idle";

export const STATE_LABEL: Record<AgentState, string> = {
  closed: "Sin abrir",
  permission: "Pide permiso",
  question: "Te pregunta",
  working: "Trabajando",
  failed: "Falló",
  done: "Terminó",
  queued: "Con pedidos en cola",
  offline: "Sin señal de Claude",
  idle: "En reposo",
};

/**
 * Lo que arma agent.ts ("Permiso: $ npm publish"), el aviso de Claude ("…permission to use Bash")
 * o el título de su diálogo ("Do you want to…").
 */
const PERMISSION = /^permiso: |permission to |needs your permission|^do you want to /i;

/** Qué necesita de vos, o `null` si no está frenado. Un turno terminado no frena nada. */
export function needOf(status: AgentStatus | undefined, reason: string | undefined): "permission" | "question" | null {
  const isBlocked = status === "waiting" || (status === "attention" && Boolean(reason));
  if (!isBlocked) return null;
  return PERMISSION.test(reason ?? "") ? "permission" : "question";
}

export interface AgentSignals {
  isStarted: boolean;
  status: AgentStatus;
  reason?: string;
  /** Se sabe qué hace: llegan avisos de Claude (hooks o statusline) o lo lee herdr. */
  isLive: boolean;
  queued: number;
  /** Por qué falló el último turno, si falló. */
  failure?: string;
}

/** Gana la primera condición que se cumple: lo que te frena va antes que todo lo demás. */
export function agentStateOf({ isStarted, status, reason, isLive, queued, failure }: AgentSignals): AgentState {
  const need = needOf(status, reason);
  if (need) return need;
  if (status === "working") return "working";
  if (failure) return "failed";
  if (status === "attention") return "done";
  if (!isStarted) return "closed";
  if (!isLive) return "offline";
  return queued > 0 ? "queued" : "idle";
}

export const isBlocked = (state: AgentState): boolean => state === "permission" || state === "question";

type AgentStore = Pick<ReturnType<typeof useAgent.getState>, "status" | "reason" | "live" | "failure" | "herdr">;

/** ¿Se sabe qué hace `name`? Sin avisos de Claude alcanza con lo que lee herdr. */
export const hasSignal = ({ live, herdr }: Pick<AgentStore, "live" | "herdr">, name: string): boolean =>
  Boolean(live[name] || herdr[name]);

/**
 * Por qué no se entregan los pedidos en cola, o `undefined` si solo esperan su turno: un Claude
 * que no abrió Jig arrancó sin las instrucciones para responderlos (ver `isFree` en peers.ts).
 */
export function useQueueHint(name: string): string | undefined {
  const isHooked = useAgent((s) => s.live[name] ?? false);
  const queued = usePeers((s) => s.queue[name]?.length ?? 0);
  if (isHooked || queued === 0) return undefined;
  return "Este Claude no recibe pedidos: arrancó sin los avisos de Jig. Prendé «Avisos de cualquier Claude» en Ajustes → Claude Code y reabrilo.";
}

/** Estado de `name` con lo que hay en los stores ahora. */
function stateIn(name: string, started: readonly string[], agent: AgentStore, queued: number): AgentState {
  return agentStateOf({
    isStarted: started.includes(name),
    status: agent.status[name] ?? "idle",
    reason: agent.reason[name],
    isLive: hasSignal(agent, name),
    queued,
    failure: agent.failure[name],
  });
}

/** Estado de cualquier agente por nombre; se vuelve a dibujar cuando cambia alguna señal. */
export function useAgentStates(): (name: string) => AgentState {
  const started = useJig((s) => s.started);
  const status = useAgent((s) => s.status);
  const reason = useAgent((s) => s.reason);
  const live = useAgent((s) => s.live);
  const failure = useAgent((s) => s.failure);
  const herdr = useAgent((s) => s.herdr);
  const queue = usePeers((s) => s.queue);
  return (name) => stateIn(name, started, { status, reason, live, failure, herdr }, queue[name]?.length ?? 0);
}

/** Qué se mira primero al saltar de agente en agente: lo frenado, lo roto y lo terminado. */
const ATTENTION_RANK: Partial<Record<AgentState, number>> = { permission: 0, question: 0, failed: 1, done: 2 };

export interface Waiting {
  name: string;
  state: AgentState;
  /** Desde cuándo está así (ms). */
  since: number;
}

/** Los que piden que los mires, en orden; a igual urgencia, primero el que espera hace más. */
export function byAttention(agents: readonly Waiting[]): Waiting[] {
  return agents
    .filter((a) => ATTENTION_RANK[a.state] !== undefined)
    .sort((a, b) => (ATTENTION_RANK[a.state] ?? 0) - (ATTENTION_RANK[b.state] ?? 0) || a.since - b.since);
}

/**
 * ⌘⇧J: el agente que sigue al que estás mirando, en orden de urgencia y dando la vuelta: con
 * varios frenados, apretarlo seguido los recorre todos. `null` si no hay otro.
 */
export function nextNeedy(names: readonly string[], current: string | null): string | null {
  const agent = useAgent.getState();
  const { started } = useJig.getState();
  const waiting = byAttention(
    names.map((name) => ({ name, state: stateIn(name, started, agent, 0), since: agent.since[name] ?? 0 })),
  );
  const at = waiting.findIndex((a) => a.name === current);
  const next = waiting[(at + 1) % waiting.length]?.name ?? null;
  return next === current ? null : next;
}

/** Estado de un solo agente: la fila se redibuja solo si cambia el suyo. */
export function useAgentState(name: string): AgentState {
  const isStarted = useJig((s) => s.started.includes(name));
  const status = useAgent((s) => s.status[name] ?? "idle");
  const reason = useAgent((s) => s.reason[name]);
  const isLive = useAgent((s) => hasSignal(s, name));
  const queued = usePeers((s) => s.queue[name]?.length ?? 0);
  const failure = useAgent((s) => s.failure[name]);
  return agentStateOf({ isStarted, status, reason, isLive, queued, failure });
}
