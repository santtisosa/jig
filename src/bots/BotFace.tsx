import { BotAvatar, type BotAvatarState } from "bot-avatars";
import { useReducedMotionConfig } from "motion/react";

import type { Project } from "../api";
import { useAgentState, type AgentState } from "../agentState";
import { useJig } from "../store";
import { avatarOf } from "./avatars";

const SIZE = 48;

/** Salta mientras trabaja y duerme si su Claude no está; en el resto mira alrededor. */
const FACE: Partial<Record<AgentState, BotAvatarState>> = {
  working: "working",
  closed: "sleeping",
  offline: "sleeping",
};

/** El personaje del bot, donde hay lugar para verle la cara. En las filas de 16 px va su ícono. */
export function BotFace({ bot }: { bot: Project }) {
  const type = useJig((s) => avatarOf(s.config?.projects ?? [], bot.name));
  const state = useAgentState(bot.name);
  // Respeta el ajuste de macOS por su cuenta, pero no conoce el de Jig.
  const isReduced = useReducedMotionConfig() ?? false;
  return (
    // Sin nombre accesible: al lado ya están el nombre y el estado en texto.
    <span className="bot-face" aria-hidden>
      <BotAvatar type={type} state={FACE[state] ?? "default"} size={SIZE} theme="dark" paused={isReduced} />
    </span>
  );
}
