import { codexLoggedIn, type Project } from "../api";
import { hasDraft, isAsking, snapshotBeforeTurn } from "../agent";
import { useJig } from "../store";
import { AGENT_NAME, agentOf } from "../agentKind";
import { isAgentReady, submitToAgent } from "../terminal/registry";
import { toast } from "../ui/toast";

/**
 * Le manda un mensaje a la terminal de Claude del proyecto (con checkpoint antes,
 * como el compositor) y lleva la vista a esa terminal.
 */
export async function askClaude(project: Project, prompt: string): Promise<boolean> {
  useJig.getState().activate(project.name);
  return sendPrompt(project, prompt);
}

/** Codex ya se puede usar: tiene la sesión iniciada, o dijiste que no la necesita. Se pregunta una vez. */
let isCodexUsable = false;

/** Lo que comparten los botones y el compositor. `false` = no salió, y ya se avisó por qué. */
export async function sendPrompt(project: Project, prompt: string): Promise<boolean> {
  const agent = AGENT_NAME[agentOf(project)];
  // En la pantalla de login, el Enter elegiría cómo entrar y el mensaje se perdería.
  if (agentOf(project) === "codex" && !isCodexUsable) {
    isCodexUsable = await codexLoggedIn().catch(() => false);
    if (!isCodexUsable) {
      toast.error("No pude confirmar la sesión de Codex", "Iniciala en su terminal y mandá el mensaje de nuevo.", [
        // Con un proveedor propio en la configuración de Codex no hace falta iniciar sesión.
        { label: "No la necesito", run: () => void (isCodexUsable = true) },
      ]);
      return false;
    }
  }
  // Última espera: si el agente ya salió, el Enter ejecutaría el mensaje en el shell.
  if (!(await isAgentReady(project.path))) {
    toast.error(
      `${agent} no está corriendo en este proyecto`,
      "Esperá a que arranque (o relanzá la terminal) e intentá de nuevo.",
    );
    return false;
  }
  // Esto va después de las esperas: mientras tanto pudiste empezar a escribir.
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
  return submitToAgent(project.path, prompt);
}
