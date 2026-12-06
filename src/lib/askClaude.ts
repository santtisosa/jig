import type { Project } from "../api";
import { snapshotBeforeTurn } from "../agent";
import { useJig } from "../store";
import { sendRawToClaude } from "../terminal/registry";
import { toast } from "../ui/toast";

/**
 * Le manda un mensaje a la terminal de Claude del proyecto (con checkpoint antes,
 * como el compositor) y lleva la vista a esa terminal.
 */
export function askClaude(project: Project, prompt: string): boolean {
  useJig.getState().activate(project.name);
  snapshotBeforeTurn(project.name);
  if (!sendRawToClaude(project.path, prompt)) {
    toast.error("La terminal de Claude no está lista", "Abrí el proyecto, esperá a que arranque e intentá de nuevo.");
    return false;
  }
  return true;
}
