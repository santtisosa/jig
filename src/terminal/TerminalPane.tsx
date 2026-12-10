import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { openLink } from "../lib/openLink";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import {
  bindAgentPty,
  reportActivity,
  reportInput,
  reportScreen,
  resetAgent,
  snapshotBeforeTurn,
  unbindAgentPty,
} from "../agent";
import { useJig, type Prefs } from "../store";
import { fileLinkProvider } from "./fileLinks";
import { mentionText, registerMainTerminal, sanitizeForPaste } from "./registry";
import { ACCENT_HUE } from "../appearance";
import { TERMINAL_FONTS, terminalTheme } from "./theme";
import { TerminalSearch } from "./TerminalSearch";
import { macEditSequence } from "./macKeys";
import { detectWaiting } from "./waitingPrompt";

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
  /** Si está, al terminar el proceso se llama en vez de ofrecer relanzarlo (splits). */
  onExit?: () => void;
  /** Toma el foco una vez, al abrirse (un split recién creado). */
  shouldFocusOnOpen?: boolean;
}

/** Lo que Claude Code entiende como salto de línea (ver `/terminal-setup`). */
const SHIFT_ENTER = "\x1b\r";
/** Cuánto esperar después de una ráfaga de salida antes de leer la pantalla. */
const SCREEN_CHECK_MS = 250;
/** Filas del fondo de la pantalla donde viven los diálogos de Claude. */
const SCREEN_TAIL_ROWS = 24;
const EXIT_MESSAGE =
  "\r\n\x1b[38;2;180;161;252m●\x1b[0m \x1b[2mEl proceso terminó. Apretá Enter para relanzarlo.\x1b[0m\r\n";

/** Opciones de xterm que salen de Ajustes → Apariencia (se aplican en vivo). */
function formatOptions(prefs: Prefs) {
  return {
    fontFamily: TERMINAL_FONTS[prefs.terminalFont]?.family ?? TERMINAL_FONTS.jetbrains.family,
    fontSize: prefs.terminalFontSize,
    lineHeight: prefs.terminalLineHeight,
    cursorStyle: prefs.cursorStyle,
    cursorInactiveStyle: "outline" as const,
    cursorBlink: prefs.cursorBlink,
    theme: terminalTheme(prefs.terminalTheme, ACCENT_HUE[prefs.accent] ?? ACCENT_HUE.violet),
    // Con teclados en español (Option+2 = @), Option tiene que escribir caracteres.
    macOptionIsMeta: prefs.optionIsMeta,
  };
}

/** xterm mide la celda con la fuente: hay que esperar a que cargue antes de medir. */
function loadFont(prefs: Prefs): Promise<unknown> {
  const font = TERMINAL_FONTS[prefs.terminalFont] ?? TERMINAL_FONTS.jetbrains;
  return document.fonts.load(`${prefs.terminalFontSize}px '${font.loadName}'`).catch(() => undefined);
}

export function TerminalPane({
  cwd,
  startup,
  isVisible,
  agentProject,
  shouldAutoFocus = false,
  onExit,
  shouldFocusOnOpen = false,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const prefs = useJig((s) => s.prefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // Por ref: renombrar el proyecto no debe reiniciar la PTY (claude seguiría vivo).
  const agentRef = useRef(agentProject);
  agentRef.current = agentProject;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  // Sube con cada Terminal nueva: el efecto de WebGL/foco se vuelve a aplicar.
  const [instance, setInstance] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      ...formatOptions(prefsRef.current),
      allowProposedApi: true,
      scrollback: 10_000,
      // Hipervínculos OSC 8 (los links que dibuja Claude Code). Sin esto xterm usa `confirm()`
      // del navegador, que en la ventana de Tauri pide permiso y no abre nada.
      linkHandler: { activate: (_event, uri) => openLink(uri) },
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    // Links (ej. el PR que abre Claude): clic abre el navegador.
    term.loadAddon(new WebLinksAddon((_event, uri) => openLink(uri)));
    const fileLinks = term.registerLinkProvider(fileLinkProvider(term, cwd));
    // ⌘F busca en la terminal en vez de llegar al shell.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.metaKey && e.key.toLowerCase() === "f") {
        setIsSearching(true);
        setSearchFocusSeq((n) => n + 1);
        return false;
      }
      // ⌘← ⌘→ ⌘⌫ ⌥← ⌥→ ⌥⌫: edición de línea como en iTerm/Warp (ver macKeys.ts).
      const edit = macEditSequence(e);
      if (edit !== null) {
        if (e.type === "keydown") term.input(edit, true);
        return false;
      }
      // Shift+Enter = salto de línea en Claude Code: manda ESC+CR (lo mismo que su /terminal-setup).
      if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.type === "keydown") term.input(SHIFT_ENTER, true);
        return false;
      }
      return true;
    });
    // ⌘V de archivos copiados en Finder: pega sus rutas (xterm solo pega texto y el
    // WebView no expone la ruta, así que la lee el backend). Captura = antes que xterm.
    const onPaste = (e: ClipboardEvent) => {
      const data = e.clipboardData;
      const text = data?.getData("text/plain") ?? "";
      // Sin "Files" y con texto = pegado normal: que lo maneje xterm.
      if (!data?.types.includes("Files") && text) return;
      e.preventDefault();
      e.stopPropagation();
      invoke<string[]>("clipboard_file_paths")
        .then((paths) =>
          paths.length > 0 ? sanitizeForPaste(paths.map((p) => mentionText(p)).join("")) : text,
        )
        .catch((err) => {
          console.error(err);
          return text;
        })
        .then((toPaste) => {
          // Pegar aunque esté vacío, como hace xterm: Claude Code toma el pegado vacío
          // (imagen en el portapapeles) como señal para leer la imagen él mismo.
          if (!disposed) term.paste(toPaste);
        });
    };
    host.addEventListener("paste", onPaste, true);
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    // Después de cada ráfaga de salida (ya dibujada), mirar si Claude dejó un diálogo esperándote.
    let screenTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleScreenCheck = () => {
      if (!agentRef.current) return;
      clearTimeout(screenTimer);
      screenTimer = setTimeout(() => {
        const project = agentRef.current;
        if (!project) return;
        const buf = term.buffer.active;
        const bottom = buf.baseY + term.rows;
        const lines: string[] = [];
        for (let y = Math.max(0, bottom - SCREEN_TAIL_ROWS); y < bottom; y++) {
          lines.push(buf.getLine(y)?.translateToString(true) ?? "");
        }
        reportScreen(project, detectWaiting(lines));
      }, SCREEN_CHECK_MS);
    };

    let ptyId: number | null = null;
    let hasExited = false;
    let disposed = false;
    let unregister = () => {};

    const spawn = () => {
      hasExited = false;
      // Como en Warp: el cursor arranca en la última línea, así el input de Claude
      // (y el prompt del shell) queda abajo y la conversación crece hacia arriba.
      term.write("\r\n".repeat(Math.max(0, term.rows - 1)));
      const onData = new Channel<ArrayBuffer>();
      onData.onmessage = (chunk) => {
        if (chunk.byteLength > 0) {
          term.write(new Uint8Array(chunk), scheduleScreenCheck);
          if (agentRef.current) reportActivity(agentRef.current);
          return;
        }
        // Chunk vacío = la PTY terminó (ver `pump_output` en pty.rs): se libera la
        // sesión en el backend y nadie más le puede escribir.
        const dead = ptyId;
        if (dead !== null) {
          unbindAgentPty(dead);
          invoke("pty_kill", { id: dead }).catch(console.error);
        }
        unregister();
        unregister = () => {};
        if (agentRef.current) resetAgent(agentRef.current);
        ptyId = null;
        hasExited = true;
        if (onExitRef.current) return onExitRef.current();
        term.write(EXIT_MESSAGE);
      };
      invoke<number>("pty_spawn", {
        cwd,
        cols: term.cols,
        rows: term.rows,
        startup,
        bridge: useJig.getState().prefs.claudeBridge,
        onData,
      })
        .then((id) => {
          // StrictMode desmonta antes de que llegue el id: matamos la PTY huérfana.
          if (disposed) {
            invoke("pty_kill", { id }).catch(console.error);
            return;
          }
          ptyId = id;
          // Un fit que pasó mientras esperábamos el id se perdió (ptyId era null).
          invoke("pty_resize", { id, cols: term.cols, rows: term.rows }).catch(console.error);
          if (agentRef.current) {
            bindAgentPty(id, agentRef.current);
            unregister();
            // Por carpeta, no por nombre: renombrar el proyecto no la desconecta.
            unregister = registerMainTerminal(
              cwd,
              (text) => void invoke("pty_write", { id, data: text }).catch(console.error),
              () => term.focus(),
              () => invoke<string | null>("pty_foreground", { id }).catch(() => null),
            );
          }
        })
        .catch((e) => term.writeln(`\r\n\x1b[31mNo se pudo abrir la terminal: ${e}\x1b[0m`));
    };

    void loadFont(prefsRef.current).finally(() => {
      if (disposed) return;
      term.open(host);
      if (host.clientWidth > 0) fit.fit();
      if (shouldFocusOnOpen) term.focus();
      spawn();
      setInstance((n) => n + 1);
    });

    const input = term.onData((data) => {
      if (hasExited && data === "\r") return spawn();
      if (agentRef.current) {
        reportInput(agentRef.current);
        // Enter en la terminal de Claude = empieza un turno: checkpoint antes.
        // (Shift+Enter manda ESC+CR: es un salto de línea, no un turno.)
        if (data.includes("\r") && data !== SHIFT_ENTER) snapshotBeforeTurn(agentRef.current);
      }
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
      clearTimeout(screenTimer);
      unregister();
      fileLinks.dispose();
      host.removeEventListener("paste", onPaste, true);
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (ptyId !== null) {
        unbindAgentPty(ptyId);
        invoke("pty_kill", { id: ptyId }).catch(console.error);
      }
      if (agentRef.current) resetAgent(agentRef.current);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [cwd, startup]);

  // Formato en vivo: fuente, tamaño, interlineado, cursor y colores.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    let isCurrent = true;
    void loadFont(prefs).then(() => {
      if (!isCurrent || termRef.current !== term) return;
      Object.assign(term.options, formatOptions(prefs));
      if (term.element && isVisible) fitRef.current?.fit();
    });
    return () => {
      isCurrent = false;
    };
  }, [prefs, isVisible, instance]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || !term.element || !isVisible) return;
    fitRef.current?.fit();
    if (shouldAutoFocus) term.focus();
    let webgl: WebglAddon | null = null;
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl?.dispose());
      term.loadAddon(webgl);
    } catch (e) {
      console.warn("[terminal] WebGL no disponible, uso el renderer DOM", e);
    }
    return () => webgl?.dispose();
  }, [isVisible, instance, shouldAutoFocus]);

  return (
    <div className="terminal-frame">
      <div ref={hostRef} className="terminal-host" />
      {isSearching && searchRef.current && (
        <TerminalSearch
          search={searchRef.current}
          focusSeq={searchFocusSeq}
          onClose={() => {
            setIsSearching(false);
            termRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
