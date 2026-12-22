import { AgentAvatar, type AvatarMood } from "@jamesalmeida/agent-avatars";
import { useReducedMotionConfig } from "motion/react";

import type { Project } from "../api";
import { useAgentState, type AgentState } from "../agentState";
import { avatarOf } from "./avatars";

/** La cara que pone en cada estado. */
const MOOD: Record<AgentState, AvatarMood> = {
  working: "working",
  permission: "listening",
  question: "listening",
  failed: "dizzy",
  done: "happy",
  queued: "thinking",
  idle: "idle",
  closed: "asleep",
  offline: "asleep",
};

interface BotFaceProps {
  bot: Project;
  size?: number;
  /** Quieto salvo mientras trabaja: en una lista larga, solo se mueve el que está haciendo algo. */
  isStillUnlessWorking?: boolean;
}

/** La cara del bot, con el gesto de su estado. */
export function BotFace({ bot, size = 48, isStillUnlessWorking = false }: BotFaceProps) {
  const state = useAgentState(bot.name);
  // La librería respeta el ajuste de macOS por su cuenta, pero no conoce el de Jig.
  const isReduced = useReducedMotionConfig() ?? false;
  const isStill = isReduced || (isStillUnlessWorking && state !== "working");
  return (
    // Sin nombre accesible: al lado ya están el nombre y el estado en texto.
    <span className="bot-face" style={{ width: size, height: size }} aria-hidden>
      <AgentAvatar {...avatarOf(bot)} mood={MOOD[state]} size={size} animated={!isStill} outline />
    </span>
  );
}
