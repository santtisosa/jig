import { useAgent } from "../agent";
import { toast } from "../ui/toast";

/**
 * Relanzar Claude (otra conversación, terminal nueva) mata lo que esté haciendo. Con un turno en
 * curso se pregunta antes; en reposo, se hace.
 */
export function guardRestart(project: string, restart: () => void): void {
  const status = useAgent.getState().status[project];
  if (status !== "working" && status !== "waiting") return restart();
  toast.error(`${project} está en medio de un turno`, "Si lo relanzás ahora, se corta lo que está haciendo.", [
    { label: "Relanzar igual", run: restart },
  ]);
}
