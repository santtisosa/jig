import { useReducedMotionConfig } from "motion/react";
import { ThinkingOrb } from "thinking-orbs";

import { STATE_LABEL } from "../agentState";
import { StateGlyph, type GlyphState } from "../ui/StateGlyph";

/**
 * El estado en las filas de la página Agentes: un orbe de puntos mientras trabaja y el glifo
 * de siempre en el resto. La barra lateral no lo usa: el orbe mide 20 px y ahí entran 16.
 */
export function AgentGlyph({ state, isMuted }: { state: GlyphState; isMuted?: boolean }) {
  // El orbe respeta el ajuste de macOS por su cuenta, pero no conoce el de Jig.
  const isReduced = useReducedMotionConfig() ?? false;
  if (state !== "working") return <StateGlyph state={state} isMuted={isMuted} />;
  return <ThinkingOrb state="working" size={20} theme="dark" paused={isReduced} aria-label={STATE_LABEL.working} />;
}
