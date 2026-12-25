import type { Project } from "../api";
import { hasDraft, isAsking, snapshotBeforeTurn } from "../agent";
import { useJig } from "../store";
import { AGENT_NAME, agentOf } from "../agentKind";
import { isAgentReady, sendRawToClaude } from "../terminal/registry";
import { toast } from "../ui/toast";

/**
 * Le manda un mensaje a la terminal de Claude del proyecto (con checkpoint antes,
 * como el compositor) y lleva la vista a esa terminal.
 */
export async function askClaude(project: Project, prompt: string): Promise<boolean> {
  useJig.getState().activate(project.name);
  return sendPrompt(project, prompt);
}

/** Lo que comparten los botones y el compositor. `false` = no salió, y ya se avisó por qué. */
export async function sendPrompt(project: Project, prompt: string): Promise<boolean> {
  const agent = AGENT_NAME[agentOf(project)];
  if (!(await isAgentReady(project.path))) {
    toast.error(
      `${agent} no está corriendo en este proyecto`,
      "Esperá a que arranque (o relanzá la terminal) e intentá de nuevo.",
    );
    return false;
  }
  // El Enter del final elegiría la opción marcada: aprobaría un permiso que no leíste.
  if (isAsking(project.name)) {
    toast.error(`${agent} está esperando tu respuesta`, "Contestale en la terminal y mandá el mensaje de nuevo.");
    return false;
  }
  if (hasDraft(project.name)) {
    toast.error("Hay un mensaje a medio escribir en la terminal", "Mandalo o borralo: si no, se mezcla con este.");
    return false;
  }
  // La foto va antes del mensaje: es el estado previo al turno.
  snapshotBeforeTurn(project.name);
  return sendRawToClaude(project.path, prompt);
}
