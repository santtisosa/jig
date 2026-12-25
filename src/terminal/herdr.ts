import { errorText, herdrPrune, herdrStopAll, type Config } from "../api";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { liveTerminalKeys } from "./keys";

/**
 * Al abrir Jig: cierra en herdr las terminales que ya no se van a mostrar (un split o un
 * proyecto que se cerró con Jig cerrado). Una sola vez, cuando ya hay config.
 */
export function startHerdrPrune(): () => void {
  let isDone = false;
  const prune = (config: Config | null) => {
    if (isDone || !config) return;
    isDone = true;
    herdrPrune(liveTerminalKeys(config, useJig.getState().splits)).catch((e: unknown) =>
      console.warn("[herdr] limpieza:", errorText(e)),
    );
  };
  prune(useJig.getState().config);
  return useJig.subscribe((s) => prune(s.config));
}

/**
 * «Detener todos los agentes»: corta todo lo que sigue corriendo en herdr (también lo que
 * quedó trabajando con Jig cerrado) y relanza cada Claude limpio. Los splits se cierran.
 */
export async function stopAllAgents(): Promise<void> {
  try {
    await herdrStopAll();
    useJig.getState().restartAllClaude("all");
  } catch (e) {
    toast.error("No pude detener los agentes", errorText(e));
  }
}
