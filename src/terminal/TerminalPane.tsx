import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { reportActivity, reportInput, resetAgent } from "../agent";
import { useJig } from "../store";
import { terminalTheme, TERMINAL_FONT } from "./theme";

interface TerminalPaneProps {
  cwd: string;
  /** Comando de arranque (ej. "claude"); al terminar queda un shell. */
  startup?: string;
  /** Solo el pane visible usa WebGL y se re-mide (los webviews limitan contextos WebGL). */
  isVisible: boolean;
  /** Si está, la salida de esta terminal alimenta el estado del agente de ese proyecto. */
  agentProject?: string;
  /** Solo la terminal principal toma el foco al mostrarse (si no, gana la última montada). */
  shouldAutoFocus?: boolean;
}

const EXIT_MESSAGE =
  "\r\n\x1b[38;2;180;161;252m●\x1b[0m \x1b[2mEl proceso terminó. Apretá Enter para relanzarlo.\x1b[0m\r\n";

export function TerminalPane({ cwd, startup, isVisible, agentProject, shouldAutoFocus = false }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const fontSize = useJig((s) => s.prefs.terminalFontSize);
  const initialFontSize = useRef(fontSize);
  // Por ref: renombrar el proyecto no debe reiniciar la PTY (claude seguiría vivo).
  const agentRef = useRef(agentProject);
  agentRef.current = agentProject;
  // Sube con cada Terminal nueva: el efecto de WebGL/foco se vuelve a aplicar.
  const [instance, setInstance] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      fontFamily: TERMINAL_FONT,
      fontSize: initialFontSize.current,
      lineHeight: 1.25,
      cursorBlink: true,
      cursorStyle: "bar",
      macOptionIsMeta: true,
      allowProposedApi: true,
      scrollback: 10_000,
      theme: terminalTheme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    termRef.current = term;
    fitRef.current = fit;

    let ptyId: number | null = null;
    let hasExited = false;
    let disposed = false;

    const spawn = () => {
      hasExited = false;
      const onData = new Channel<ArrayBuffer>();
      onData.onmessage = (chunk) => {
        if (chunk.byteLength > 0) {
          term.write(new Uint8Array(chunk));
          if (agentRef.current) reportActivity(agentRef.current);
          return;
        }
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
        .catch((e) => term.writeln(`\r\n\x1b[31mNo se pudo abrir la terminal: ${e}\x1b[0m`));
    };

    // xterm mide el ancho de la celda al abrir: con la fuente sin cargar mediría mal.
    void document.fonts.load(`${initialFontSize.current}px 'JetBrains Mono Variable'`).finally(() => {
      if (disposed) return;
      term.open(host);
      if (host.clientWidth > 0) fit.fit();
      spawn();
      setInstance((n) => n + 1);
    });

    const input = term.onData((data) => {
      if (hasExited && data === "\r") return spawn();
      if (agentRef.current) reportInput(agentRef.current);
      if (ptyId !== null) invoke("pty_write", { id: ptyId, data }).catch(console.error);
    });
    const resize = term.onResize(({ cols, rows }) => {
      if (ptyId !== null) invoke("pty_resize", { id: ptyId, cols, rows }).catch(console.error);
    });
    // Oculto mide 0×0: no re-medir ahí o la PTY recibe un tamaño basura.
    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0 && term.element) fit.fit();
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (ptyId !== null) invoke("pty_kill", { id: ptyId }).catch(console.error);
      if (agentRef.current) resetAgent(agentRef.current);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [cwd, startup]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    if (term.element && isVisible) fitRef.current?.fit();
  }, [fontSize, isVisible]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || !term.element || !isVisible) return;
    fitRef.current?.fit();
    if (shouldAutoFocus) term.focus();
    let webgl: WebglAddon | null = null;
    {
      try {
        webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl?.dispose());
        term.loadAddon(webgl);
      } catch (e) {
        console.warn("[terminal] WebGL no disponible, uso el renderer DOM", e);
      }
    }
    return () => webgl?.dispose();
  }, [isVisible, instance, shouldAutoFocus]);

  return <div ref={hostRef} className="terminal-host" />;
}
