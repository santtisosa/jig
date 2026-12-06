import { oklchToHex } from "../lib/oklch";
import type { ITheme } from "@xterm/xterm";

export type TerminalThemeId = "jig" | "graphite" | "midnight" | "contrast";
export type TerminalFontId = "jetbrains" | "geist" | "sf" | "menlo";
export type CursorStyle = "bar" | "block" | "underline";

/** Fuentes: las dos primeras vienen empaquetadas con Jig; las otras son de macOS. */
export const TERMINAL_FONTS: Record<TerminalFontId, { label: string; family: string; loadName: string }> = {
  jetbrains: {
    label: "JetBrains Mono",
    family: "'JetBrains Mono Variable', ui-monospace, Menlo, monospace",
    loadName: "JetBrains Mono Variable",
  },
  geist: {
    label: "Geist Mono",
    family: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
    loadName: "Geist Mono Variable",
  },
  sf: { label: "SF Mono", family: "'SF Mono', ui-monospace, Menlo, monospace", loadName: "SF Mono" },
  menlo: { label: "Menlo", family: "Menlo, monospace", loadName: "Menlo" },
};

/** Fondo de las terminales = --surface-0 (styles/tokens.css) para fundirse con la UI. */
export const SURFACE_0 = "#0C0C0F";

const ANSI_JIG = {
  black: "#212126",
  red: "#F75D59",
  green: "#5BCC80",
  yellow: "#EDC14D",
  blue: "#53A3F2",
  magenta: "#C885E5",
  cyan: "#4ECCD3",
  white: "#B7B6BD",
  brightBlack: "#5D5D64",
  brightRed: "#FF847C",
  brightGreen: "#7EE59D",
  brightYellow: "#FDDB7C",
  brightBlue: "#7DC0FF",
  brightMagenta: "#DDA4F7",
  brightCyan: "#85E3E8",
  brightWhite: "#F2F1F4",
};

/**
 * Paletas de la terminal. Los 16 colores ANSI se comparten (calculados desde
 * OKLCH con luminosidades parejas): cambiar de tema no rompe la salida de Claude.
 */
export const TERMINAL_THEMES: Record<TerminalThemeId, { label: string; theme: ITheme }> = {
  jig: {
    label: "Jig",
    theme: {
      background: SURFACE_0,
      foreground: "#F2F1F4",
      cursor: "#B4A1FC",
      cursorAccent: SURFACE_0,
      selectionBackground: "#36285C",
      ...ANSI_JIG,
    },
  },
  graphite: {
    label: "Grafito",
    theme: {
      background: "#111111",
      foreground: "#E8E8E8",
      cursor: "#E8E8E8",
      cursorAccent: "#111111",
      selectionBackground: "#3A3A3A",
      ...ANSI_JIG,
    },
  },
  midnight: {
    label: "Medianoche",
    theme: {
      background: "#0B1020",
      foreground: "#E6EAF5",
      cursor: "#7DC0FF",
      cursorAccent: "#0B1020",
      selectionBackground: "#22335C",
      ...ANSI_JIG,
      black: "#1B2236",
    },
  },
  contrast: {
    label: "Alto contraste",
    theme: {
      background: "#000000",
      foreground: "#FFFFFF",
      cursor: "#FFFFFF",
      cursorAccent: "#000000",
      selectionBackground: "#4A3A8A",
      ...ANSI_JIG,
      white: "#E6E6E6",
      brightBlack: "#8A8A93",
    },
  },
};

/** Fondo del área que rodea a la terminal: igual al del tema, sin costuras. */
/**
 * Tema de xterm con el acento de Ajustes: en el tema Jig, cursor y selección
 * siguen al acento (los otros temas tienen su propia identidad).
 */
export function terminalTheme(id: TerminalThemeId, accentHue: number): ITheme {
  const base = TERMINAL_THEMES[id]?.theme ?? TERMINAL_THEMES.jig.theme;
  if (id !== "jig") return base;
  return { ...base, cursor: oklchToHex(0.78, 0.13, accentHue), selectionBackground: oklchToHex(0.33, 0.09, accentHue) };
}

/** Colores de los resultados de ⌘F en la terminal, con el acento. */
export function searchDecorations(accentHue: number) {
  const soft = oklchToHex(0.33, 0.09, accentHue);
  const strong = oklchToHex(0.55, 0.2, accentHue);
  const ruler = oklchToHex(0.78, 0.13, accentHue);
  return {
    matchBackground: soft,
    matchBorder: "#00000000",
    matchOverviewRuler: ruler,
    activeMatchBackground: strong,
    activeMatchBorder: "#00000000",
    activeMatchColorOverviewRuler: ruler,
  };
}

export function terminalBackground(id: TerminalThemeId): string {
  return TERMINAL_THEMES[id]?.theme.background ?? SURFACE_0;
}
