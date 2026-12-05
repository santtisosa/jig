import { useEffect, useRef } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { terminalTheme, TERMINAL_FONT } from "./theme";

interface TerminalPaneProps {
  cwd: string;
  /** Comando de arranque (ej. "claude"); al terminar queda un shell. */
  startup?: string;
  /** Solo el pane visible usa WebGL y se re-mide (los webviews limitan contextos WebGL). */
  isVisible: boolean;
}

const EXIT_MESSAGE = "\r\n\x1b[38;2;165;124;245m[jig] proceso terminado — Enter para relanzar\x1b[0m\r\n";

export function TerminalPane({ cwd, startup, isVisible }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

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
    if (host.clientWidth > 0) fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    let ptyId: number | null = null;
    let hasExited = false;
    let disposed = false;

    const spawn = () => {
      hasExited = false;
      const onData = new Channel<ArrayBuffer>();
      onData.onmessage = (chunk) => {
        if (chunk.byteLength > 0) return term.write(new Uint8Array(chunk));
        // Chunk vacío = la PTY terminó (ver `pump_output` en pty.rs).
        ptyId = null;
        hasExited = true;
        term.write(EXIT_MESSAGE);
      };
      invoke<number>("pty_spawn", { cwd, cols: term.cols, rows: term.rows, startup, onData })
        .then((id) => {
          // StrictMode desmonta antes de que llegue el id: matamos la PTY huérfana.
          if (disposed) {
            invoke("pty_kill", { id }).catch(console.error);
            return;
          }
          ptyId = id;
          // Un fit que pasó mientras esperábamos el id se perdió (ptyId era null).
          invoke("pty_resize", { id, cols: term.cols, rows: term.rows }).catch(console.error);
        })
        .catch((e) => term.writeln(`\r\n\x1b[31m[jig] no se pudo abrir la terminal: ${e}\x1b[0m`));
    };
    spawn();

    const input = term.onData((data) => {
      if (hasExited && data === "\r") return spawn();
      if (ptyId !== null) invoke("pty_write", { id: ptyId, data }).catch(console.error);
    });
    const resize = term.onResize(({ cols, rows }) => {
      if (ptyId !== null) invoke("pty_resize", { id: ptyId, cols, rows }).catch(console.error);
    });
    // Oculto mide 0×0: no re-medir ahí o la PTY recibe un tamaño basura.
    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (ptyId !== null) invoke("pty_kill", { id: ptyId }).catch(console.error);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [cwd, startup]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || !isVisible) return;
    fitRef.current?.fit();
    term.focus();
    let webgl: WebglAddon | null = null;
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl?.dispose());
      term.loadAddon(webgl);
    } catch (e) {
      console.warn("[terminal] WebGL no disponible, uso DOM renderer", e);
    }
    return () => webgl?.dispose();
  }, [isVisible]);

  return <div ref={hostRef} className="terminal-host" />;
}
