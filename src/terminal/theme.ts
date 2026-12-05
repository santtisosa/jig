import type { ITheme } from "@xterm/xterm";

// ponytail: fuentes del sistema; empaquetar JetBrains Mono (@fontsource) cuando definamos el set final
export const TERMINAL_FONT = "'JetBrains Mono', Menlo, monospace";

/** Paleta Jig (brand board): negro, blanco y violeta como señal. */
export const terminalTheme: ITheme = {
  background: "#000000",
  foreground: "#EDEDED",
  cursor: "#8041E6",
  cursorAccent: "#000000",
  selectionBackground: "#2A1650",
  black: "#0A0A0B",
  red: "#F85149",
  green: "#3FB950",
  yellow: "#E3B341",
  blue: "#58A6FF",
  magenta: "#A57CF5",
  cyan: "#56D4DD",
  white: "#EDEDED",
  brightBlack: "#8A8A93",
  brightRed: "#FF7B72",
  brightGreen: "#56D364",
  brightYellow: "#F2CC60",
  brightBlue: "#79C0FF",
  brightMagenta: "#C4A8FA",
  brightCyan: "#76E3EA",
  brightWhite: "#FFFFFF",
};
