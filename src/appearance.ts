import { useEffect } from "react";

import { useJig, type Prefs } from "./store";

export type Accent = "violet" | "indigo" | "blue" | "green" | "orange" | "pink";
export type SidebarDensity = "detailed" | "compact";
export type SidebarGlass = "glass" | "subtle" | "solid";

/** Tono OKLCH de cada acento (el resto de los tokens se calcula a partir de este). */
export const ACCENT_HUE: Record<Accent, number> = {
  violet: 293,
  indigo: 268,
  blue: 240,
  green: 185,
  orange: 48,
  pink: 350,
};

export const ACCENT_LABEL: Record<Accent, string> = {
  violet: "Violeta",
  indigo: "Índigo",
  blue: "Azul",
  green: "Turquesa",
  orange: "Naranja",
  pink: "Rosa",
};

/** Aplica las preferencias visuales al documento (variables CSS y data-*). */
export function applyAppearance(prefs: Pick<Prefs, "accent" | "sidebarDensity" | "sidebarGlass" | "reduceMotion">): void {
  const root = document.documentElement;
  root.style.setProperty("--accent-h", String(ACCENT_HUE[prefs.accent] ?? ACCENT_HUE.violet));
  root.dataset.density = prefs.sidebarDensity;
  root.dataset.glass = prefs.sidebarGlass;
  root.dataset.motion = prefs.reduceMotion ? "reduced" : "full";
}

export function useAppearance(): void {
  const accent = useJig((s) => s.prefs.accent);
  const sidebarDensity = useJig((s) => s.prefs.sidebarDensity);
  const sidebarGlass = useJig((s) => s.prefs.sidebarGlass);
  const reduceMotion = useJig((s) => s.prefs.reduceMotion);
  useEffect(() => {
    applyAppearance({ accent, sidebarDensity, sidebarGlass, reduceMotion });
  }, [accent, sidebarDensity, sidebarGlass, reduceMotion]);
}
