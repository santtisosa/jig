import { BotAvatar, type BotAvatarState } from "bot-avatars";
import { useReducedMotionConfig } from "motion/react";

import type { Project } from "../api";
import { useAgentState, type AgentState } from "../agentState";
import { useJig } from "../store";
import { avatarOf } from "./avatars";

/** Salta mientras trabaja y duerme si su Claude no está; en el resto mira alrededor. */
const FACE: Partial<Record<AgentState, BotAvatarState>> = {
  working: "working",
  closed: "sleeping",
  offline: "sleeping",
};

interface BotFaceProps {
  bot: Project;
  size?: number;
  /** Quieto salvo mientras trabaja: en una lista larga, solo se mueve el que está haciendo algo. */
  isStillUnlessWorking?: boolean;
}

/** El personaje del bot, con la pose de su estado. */
export function BotFace({ bot, size = 48, isStillUnlessWorking = false }: BotFaceProps) {
  const type = useJig((s) => avatarOf(s.config?.projects ?? [], bot.name));
  const state = useAgentState(bot.name);
  // Respeta el ajuste de macOS por su cuenta, pero no conoce el de Jig.
  const isReduced = useReducedMotionConfig() ?? false;
  const isPaused = isReduced || (isStillUnlessWorking && state !== "working");
  return (
    // Sin nombre accesible: al lado ya están el nombre y el estado en texto.
    <span className="bot-face" style={{ width: size, height: size }} aria-hidden>
      <BotAvatar type={type} state={FACE[state] ?? "default"} size={size} theme="dark" paused={isPaused} />
    </span>
  );
}
