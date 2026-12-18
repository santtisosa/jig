import {
  Bot,
  Briefcase,
  Bug,
  Code,
  Hammer,
  Lightbulb,
  Megaphone,
  Paintbrush,
  PenLine,
  Rocket,
  ScanSearch,
  Shield,
  Telescope,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import type { Project } from "../api";

/** Íconos que se pueden elegir para un bot. La clave es lo que se guarda en `proyectos.toml`. */
export const BOT_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  bot: { icon: Bot, label: "Bot" },
  hammer: { icon: Hammer, label: "Martillo" },
  paintbrush: { icon: Paintbrush, label: "Pincel" },
  telescope: { icon: Telescope, label: "Telescopio" },
  "pen-line": { icon: PenLine, label: "Lapicera" },
  briefcase: { icon: Briefcase, label: "Maletín" },
  "scan-search": { icon: ScanSearch, label: "Lupa" },
  code: { icon: Code, label: "Código" },
  bug: { icon: Bug, label: "Bicho" },
  wrench: { icon: Wrench, label: "Llave" },
  shield: { icon: Shield, label: "Escudo" },
  rocket: { icon: Rocket, label: "Cohete" },
  megaphone: { icon: Megaphone, label: "Megáfono" },
  lightbulb: { icon: Lightbulb, label: "Idea" },
};

export const DEFAULT_BOT_ICON = "bot";

/** Ícono de cada plantilla; también lo toman los bots creados antes de que hubiera íconos. */
export const TEMPLATE_ICONS: Record<string, string> = {
  builder: "hammer",
  designer: "paintbrush",
  researcher: "telescope",
  content: "pen-line",
  officer: "briefcase",
  reviewer: "scan-search",
};

/** Clave del ícono del bot: la elegida, la de su plantilla por nombre, o el genérico. */
export function botIconKey(bot: Pick<Project, "name" | "icon">): string {
  if (bot.icon && bot.icon in BOT_ICONS) return bot.icon;
  return TEMPLATE_ICONS[bot.name.trim().toLowerCase()] ?? DEFAULT_BOT_ICON;
}

export function BotIcon({ iconKey, size = 14 }: { iconKey: string; size?: number }) {
  const Icon = (BOT_ICONS[iconKey] ?? BOT_ICONS[DEFAULT_BOT_ICON]).icon;
  return <Icon size={size} strokeWidth={1.75} aria-hidden />;
}
