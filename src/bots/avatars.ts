import type { BotAvatarType } from "bot-avatars";

import type { Project } from "../api";

/** Personaje de cada plantilla. */
const TEMPLATE_AVATARS: Record<string, BotAvatarType> = {
  builder: "mech",
  designer: "flower",
  researcher: "alien",
  content: "cat",
  officer: "hexagon",
  reviewer: "droid",
};

/** Para los demás bots. El orden no se toca: de él sale cuál le toca a cada uno. */
const FREE_AVATARS: readonly BotAvatarType[] = [
  "clover", "triangle", "square", "blob", "ghost", "circle",
  "drop", "star", "cloud", "pill", "pebble", "puddle",
];

/** Los libres primero: los de plantilla se reparten recién cuando aquellos se acaban. */
export const AVATARS: readonly BotAvatarType[] = [...FREE_AVATARS, ...Object.values(TEMPLATE_AVATARS)];

const hash = (text: string): number => [...text].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0);

function preferred(name: string): number {
  const key = name.trim().toLowerCase();
  const own = TEMPLATE_AVATARS[key];
  return own ? AVATARS.indexOf(own) : hash(key) % FREE_AVATARS.length;
}

/**
 * Un personaje distinto por bot. Sale del nombre; si otro bot anterior ya lo tiene, toma el
 * siguiente libre. Los nuevos van al final de la lista, así que sumar uno no cambia a los demás.
 * Con más bots que personajes, se repiten.
 */
export function avatarOf(projects: readonly Pick<Project, "name" | "bot">[], name: string): BotAvatarType {
  const taken = new Set<number>();
  for (const bot of projects.filter((p) => p.bot)) {
    if (taken.size === AVATARS.length) taken.clear();
    let i = preferred(bot.name);
    while (taken.has(i)) i = (i + 1) % AVATARS.length;
    if (bot.name === name) return AVATARS[i];
    taken.add(i);
  }
  return AVATARS[preferred(name)];
}
