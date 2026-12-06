import type { Project } from "../api";
import { snapshotBeforeTurn } from "../agent";
import { useJig } from "../store";
import { sendRawToClaude } from "../terminal/registry";
import { toast } from "../ui/toast";

/**
 * Le manda un mensaje a la terminal de Claude del proyecto (con checkpoint antes,
 * como el compositor) y lleva la vista a esa terminal.
 */
export async function askClaude(project: Project, prompt: string): Promise<boolean> {
  useJig.getState().activate(project.name);
  if (!(await sendRawToClaude(project.path, prompt))) {
    toast.error(
      "Claude no está corriendo en este proyecto",
      "Abrí el proyecto y esperá a que arranque (o relanzá la terminal) e intentá de nuevo.",
    );
    return false;
  }
  snapshotBeforeTurn(project.name);
  return true;
}
