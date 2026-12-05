import type { ITheme } from "@xterm/xterm";

/** JetBrains Mono empaquetada (@fontsource-variable) — ver styles/base.css. */
export const TERMINAL_FONT = "'JetBrains Mono Variable', ui-monospace, Menlo, monospace";

/**
 * Paleta Jig para la terminal. Hex calculados desde los tokens OKLCH
 * (styles/tokens.css): fondo = --surface-0, texto = --text-1, cursor = acento.
 */
export const terminalTheme: ITheme = {
  background: "#0C0C0F",
  foreground: "#F2F1F4",
  cursor: "#B4A1FC",
  cursorAccent: "#0C0C0F",
  selectionBackground: "#36285C",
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
