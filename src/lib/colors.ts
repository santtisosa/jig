/** Colores de proyecto/grupo (los nombres vienen de Warp) → OKLCH armonizado con la UI. */
export const PROJECT_COLORS: Record<string, string> = {
  red: "oklch(0.68 0.19 25)",
  orange: "oklch(0.74 0.16 55)",
  yellow: "oklch(0.83 0.14 88)",
  green: "oklch(0.76 0.15 150)",
  cyan: "oklch(0.78 0.11 200)",
  blue: "oklch(0.7 0.14 250)",
  magenta: "oklch(0.7 0.17 320)",
  violet: "oklch(0.66 0.19 293)",
  white: "oklch(0.9 0.005 290)",
};

export const COLOR_NAMES = Object.keys(PROJECT_COLORS);

const FALLBACK = "oklch(0.6 0.012 290)";

/** Acepta un nombre conocido o un color CSS literal (#hex, oklch(...)). */
export function colorOf(name?: string | null): string {
  if (!name) return FALLBACK;
  return PROJECT_COLORS[name] ?? (CSS.supports("color", name) ? name : FALLBACK);
}

export const COLOR_LABEL: Record<string, string> = {
  red: "Rojo",
  orange: "Naranja",
  yellow: "Amarillo",
  green: "Verde",
  cyan: "Cian",
  blue: "Azul",
  magenta: "Magenta",
  violet: "Violeta",
  white: "Blanco",
};
