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
  | "done"
  | "queued"
  | "offline"
  | "idle";

export const STATE_LABEL: Record<AgentState, string> = {
  closed: "Sin abrir",
  permission: "Pide permiso",
  question: "Te pregunta",
  working: "Trabajando",
  done: "Terminó",
  queued: "Con pedidos en cola",
  offline: "Sin señal de Claude",
  idle: "En reposo",
};

/** El aviso de Claude ("…permission to use Bash") o el título de su diálogo ("Do you want to…"). */
const PERMISSION = /permission|^do you want to /i;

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
  /** Llegan avisos de Claude (hooks o statusline). */
  isLive: boolean;
  queued: number;
}

/** Gana la primera condición que se cumple: lo que te frena va antes que todo lo demás. */
export function agentStateOf({ isStarted, status, reason, isLive, queued }: AgentSignals): AgentState {
  const need = needOf(status, reason);
  if (need) return need;
  if (status === "working") return "working";
  if (status === "attention") return "done";
  if (!isStarted) return "closed";
  if (!isLive) return "offline";
  return queued > 0 ? "queued" : "idle";
}

export const isBlocked = (state: AgentState): boolean => state === "permission" || state === "question";

/** Estado de cualquier agente por nombre; se vuelve a dibujar cuando cambia alguna señal. */
export function useAgentStates(): (name: string) => AgentState {
  const started = useJig((s) => s.started);
  const status = useAgent((s) => s.status);
  const reason = useAgent((s) => s.reason);
  const live = useAgent((s) => s.live);
  const queue = usePeers((s) => s.queue);
  return (name) =>
    agentStateOf({
      isStarted: started.includes(name),
      status: status[name] ?? "idle",
      reason: reason[name],
      isLive: live[name] ?? false,
      queued: queue[name]?.length ?? 0,
    });
}

/** Estado de un solo agente: la fila se redibuja solo si cambia el suyo. */
export function useAgentState(name: string): AgentState {
  const isStarted = useJig((s) => s.started.includes(name));
  const status = useAgent((s) => s.status[name] ?? "idle");
  const reason = useAgent((s) => s.reason[name]);
  const isLive = useAgent((s) => s.live[name] ?? false);
  const queued = usePeers((s) => s.queue[name]?.length ?? 0);
  return agentStateOf({ isStarted, status, reason, isLive, queued });
}
