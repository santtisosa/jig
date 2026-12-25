import { isAsking, useAgent } from "../agent";
import { toast } from "../ui/toast";

/** ¿Trabaja o espera tu respuesta? Un turno frenado por un permiso también está a medias. */
export const isMidTurn = (project: string): boolean =>
  useAgent.getState().status[project] === "working" || isAsking(project);

/**
 * Relanzar el agente (otra conversación, terminal nueva) mata lo que esté haciendo. Con un turno en
 * curso se pregunta antes; en reposo, se hace.
 */
export function guardRestart(project: string, restart: () => void): void {
  if (!isMidTurn(project)) return restart();
  toast.error(`${project} está en medio de un turno`, "Si lo relanzás ahora, se corta lo que está haciendo.", [
    { label: "Relanzar igual", run: restart },
  ]);
}
