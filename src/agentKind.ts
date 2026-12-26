import type { Project } from "./api";

/** Qué corre en la terminal principal de un proyecto. */
export type AgentKind = "claude" | "codex";

export const AGENT_NAME: Record<AgentKind, string> = { claude: "Claude", codex: "Codex" };

/** Los bots son siempre de Claude: su rol y sus plugins no existen en Codex. */
export const agentOf = (project: Pick<Project, "agent" | "bot"> | undefined): AgentKind =>
  project?.agent === "codex" && !project.bot ? "codex" : "claude";

/**
 * Lo que corre la terminal principal. `chosen` es la conversación elegida; si es del otro agente
 * (la config cambió por otro lado), no vale: Jig trataría a uno como si fuera el otro.
 */
export function mainStartup(project: Pick<Project, "agent" | "bot" | "command">, chosen?: string): string {
  const isForCodex = /^codex(\s|$)/.test(chosen ?? "");
  return chosen && isForCodex === (agentOf(project) === "codex") ? chosen : startupOf(project);
}

/**
 * Comando de arranque. Sin `conversation`, el backend retoma la última de la carpeta.
 * El comando propio del proyecto (flags, wrappers) es el de Claude.
 */
export function startupOf(project: Pick<Project, "agent" | "bot" | "command">, conversation?: string): string {
  if (agentOf(project) === "codex") return conversation ? `codex resume ${conversation}` : "codex";
  const base = project.command?.trim() || "claude";
  return conversation ? `${base} --resume ${conversation}` : base;
}
