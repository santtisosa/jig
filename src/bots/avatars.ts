import { avatarFromSeed, resolveConfig, type AvatarConfig } from "@jamesalmeida/agent-avatars";

import type { Project } from "../api";

/** Lo que se guarda y se elige en Ajustes → Bots. El resto (pokes, dormirse) no aplica en Jig. */
export const LOOK_KEYS = ["shape", "color", "fill", "eyes", "eyeColor"] as const;

export type BotLook = Pick<AvatarConfig, (typeof LOOK_KEYS)[number]>;

/** Cara de cada plantilla, hasta que el usuario elija otra. */
const TEMPLATE_LOOKS: Record<string, Partial<BotLook>> = {
  builder: { shape: "hexagon", color: "clay", eyes: "tall" },
  designer: { shape: "blob", color: "plum", eyes: "curious" },
  researcher: { shape: "drop", color: "ocean", eyes: "round" },
  content: { shape: "pill", color: "moss", eyes: "calm" },
  officer: { shape: "squircle", color: "slate", eyes: "calm" },
  reviewer: { shape: "circle", color: "teal", eyes: "round" },
};

/** Solo el aspecto de una config de la librería (lo que se guarda en `proyectos.toml`). */
export function lookOf(config: AvatarConfig): BotLook {
  // `fromEntries` no sabe qué claves salen: el test de avatarOf lo comprueba.
  return Object.fromEntries(LOOK_KEYS.map((k) => [k, config[k]])) as BotLook;
}

/**
 * La cara del bot: la que se eligió; si no, la de su plantilla; si no, una que sale del nombre
 * (siempre la misma). Un valor guardado que la librería no conoce vuelve al de por defecto.
 */
export function avatarOf(bot: Pick<Project, "name" | "avatar">): BotLook {
  const template = TEMPLATE_LOOKS[bot.name.trim().toLowerCase()];
  const base = template ? resolveConfig(template) : avatarFromSeed(bot.name);
  return lookOf(resolveConfig({ ...base, ...bot.avatar }));
}
