import { useEffect, useRef } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { terminalTheme, TERMINAL_FONT } from "./theme";

interface TerminalPaneProps {
  cwd: string;
  /** Comando que se escribe en el shell al arrancar (ej. "claude"). */
  startup?: string;
}

/** Activa WebGL; si el contexto se pierde, vuelve al renderer DOM. */
function loadWebgl(term: Terminal) {
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch (e) {
    console.warn("[terminal] WebGL no disponible, uso DOM renderer", e);
  }
}

export function TerminalPane({ cwd, startup }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      macOptionIsMeta: true,
      allowProposedApi: true,
      theme: terminalTheme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    loadWebgl(term);
    fit.fit();

    let ptyId: number | null = null;
    let disposed = false;

    const onData = new Channel<ArrayBuffer>();
    onData.onmessage = (chunk) => term.write(new Uint8Array(chunk));

    invoke<number>("pty_spawn", { cwd, cols: term.cols, rows: term.rows, startup, onData })
      .then((id) => {
        // StrictMode desmonta antes de que llegue el id: matamos la PTY huérfana.
        if (disposed) {
          invoke("pty_kill", { id }).catch(console.error);
          return;
        }
        ptyId = id;
      })
      .catch((e) => term.writeln(`\r\n\x1b[31m[jig] no se pudo abrir la terminal: ${e}\x1b[0m`));

    const input = term.onData((data) => {
      if (ptyId !== null) invoke("pty_write", { id: ptyId, data }).catch(console.error);
    });
    const resize = term.onResize(({ cols, rows }) => {
      if (ptyId !== null) invoke("pty_resize", { id: ptyId, cols, rows }).catch(console.error);
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (ptyId !== null) invoke("pty_kill", { id: ptyId }).catch(console.error);
      term.dispose();
    };
  }, [cwd, startup]);

  return <div ref={hostRef} style={{ width: "100%", height: "100%" }} />;
}
