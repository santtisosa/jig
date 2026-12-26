import { useEffect, useState } from "react";

import { AGENT_NAME, agentOf, type AgentKind } from "../agentKind";
import { codexInstalled, type Project } from "../api";
import { CODEX_INSTALL_HINT, switchAgent } from "../switchAgent";

const KINDS: readonly AgentKind[] = ["claude", "codex"];

/** Con qué agente trabaja la terminal principal. Cambiar cierra uno y retoma la conversación del otro. */
export function AgentPicker({ project }: { project: Project }) {
  const current = agentOf(project);
  const [hasCodex, setHasCodex] = useState(true);
  useEffect(() => {
    // Si no se puede averiguar queda habilitado: al elegirlo se dice qué falló.
    codexInstalled().then(setHasCodex, () => undefined);
  }, []);
  // Los bots tienen rol y plugins de Claude.
  if (project.bot) return null;
  return (
    <div className="segmented agent-picker" role="group" aria-label="Agente de esta terminal">
      {KINDS.map((kind) => {
        const isMissing = kind === "codex" && !hasCodex && current !== "codex";
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={current === kind}
            className={current === kind ? "is-on" : ""}
            // No `disabled`: sin foco, el teclado no llega a saber por qué. Al elegirlo, un aviso lo explica.
            aria-disabled={isMissing}
            title={isMissing ? `No encontré Codex. ${CODEX_INSTALL_HINT}` : `Trabajar con ${AGENT_NAME[kind]}`}
            onClick={() => switchAgent(project.name, kind)}
          >
            {AGENT_NAME[kind]}
          </button>
        );
      })}
    </div>
  );
}
