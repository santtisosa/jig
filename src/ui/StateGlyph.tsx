import { Check, Clock, Unplug, X } from "lucide-react";

import { STATE_LABEL, type AgentState } from "../agentState";
import { AsciiSpinner } from "./Ascii";
import "./stateGlyph.css";

const ICONS = { done: Check, queued: Clock, offline: Unplug, failed: X } as const;

/**
 * El estado de un agente en 16 px, siempre con forma propia: cuadrado con ! (permiso),
 * círculo con ? (pregunta), tilde, cruz (falló), reloj, enchufe suelto. En reposo o sin abrir no dibuja
 * nada, pero guarda el lugar para que la columna quede derecha.
 */
export function StateGlyph({ state, isMuted = false }: { state: AgentState; isMuted?: boolean }) {
  if (state === "idle" || state === "closed") return <span className="state-glyph" aria-hidden />;
  const label = STATE_LABEL[state];
  if (state === "working")
    return (
      <span className="state-glyph is-working">
        <AsciiSpinner label={label} />
      </span>
    );
  if (state === "permission" || state === "question")
    return (
      <span className={`state-glyph is-${state} ${isMuted ? "is-muted" : ""}`} role="img" aria-label={label}>
        <b aria-hidden>{state === "permission" ? "!" : "?"}</b>
      </span>
    );
  const Icon = ICONS[state];
  return (
    <span className={`state-glyph is-${state}`} role="img" aria-label={label}>
      <Icon size={14} strokeWidth={2} aria-hidden />
    </span>
  );
}
