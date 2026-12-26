import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { openLink } from "../lib/openLink";
import { Terminal } from "@xterm/xterm";
import { Base64, ClipboardAddon, type IClipboardProvider } from "@xterm/addon-clipboard";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import {
  bindAgentPty,
  handleBridgeMsg,
  reconcileAgent,
  reportActivity,
  reportInput,
  reportScreen,
  resetAgent,
  snapshotBeforeTurn,
  unbindAgentPty,
} from "../agent";
import { bridgeReplay } from "../api";
import { useJig, type Prefs } from "../store";
import { toast } from "../ui/toast";
import { fileLinkProvider } from "./fileLinks";
import { createFlow } from "./flow";
import { DROP_EVENT } from "./fileDrop";
import { claudeForeground, isShellProcess, mentionText, registerMainTerminal, sanitizeForPaste } from "./registry";
import { ACCENT_HUE } from "../appearance";
import { TERMINAL_FONTS, terminalTheme } from "./theme";
import { TerminalSearch } from "./TerminalSearch";
import { macEditSequence } from "./macKeys";
import { selectedText } from "./copyText";
import { keepMouseForSelection } from "./mouseOverride";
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
  /**
   * Identidad estable (`Atlas/main`, `Atlas/split:…`): con herdr instalado, el proceso vive
   * en herdr y sobrevive a cerrar Jig; al reabrir, la terminal se vuelve a adjuntar a él.
   */
  terminalKey?: string;
  /** Terminales en pantalla. Al cerrarse una, esta crece y baja al final (ver `paneClosedAt`). */
  paneCount?: number;
}

/**
 * Cierres de panel en curso por key: reiniciar Claude desmonta y monta la terminal en el mismo
 * render, y el `pty_spawn` nuevo tiene que esperar a que el panel viejo de herdr ya no esté
 * (si no, se adjuntaría a él justo antes de que se cierre).
 */
const closingPanes = new Map<string, Promise<unknown>>();

/** Lo que devuelve `pty_spawn`: `agentId` es el `JIG_PTY` de los hooks (estable en herdr). */
interface SpawnedPty {
  id: number;
  agentId: number;
}

/** Lo que Claude Code entiende como salto de línea (ver `/terminal-setup`). */
const SHIFT_ENTER = "\x1b\r";
/** El shell borra la pantalla y vuelve a dibujar su prompt. */
const CTRL_L = "\x0c";
/** Cuánto esperar después de una ráfaga de salida antes de leer la pantalla. */
const SCREEN_CHECK_MS = 250;
/** Filas del fondo de la pantalla donde viven los diálogos de Claude. */
const SCREEN_TAIL_ROWS = 24;
/** Arrastrando un divisor el tamaño cambia en cada cuadro: a la PTY (y a Claude, que redibuja todo) le llega el final. */
const RESIZE_DEBOUNCE_MS = 50;
/** Un cambio de tamaño dentro de este rato es por el split que se cerró. */
const CLOSE_RESIZE_MS = 500;
/** Contexto WebGL perdido (suspensión, reinicio de la GPU): se recrea, con tope para no entrar en bucle. */
const WEBGL_RETRY_MS = 500;
const MAX_WEBGL_RETRIES = 3;
/** Un contexto que duró esto ya no cuenta como pérdida seguida: el tope vuelve a cero. */
const WEBGL_STABLE_MS = 10_000;
/**
 * DECCKM (teclas de cursor de aplicación). herdr no le avisa a la terminal de afuera cuando
 * el programa del panel lo pide, y reenvía las flechas tal cual: htop, nano y cualquier menú
 * de ncurses recibían `ESC [ A` esperando `ESC O A` y las flechas no hacían nada. Con el modo
 * siempre prendido xterm manda `ESC O A`, que también entienden zsh, bash y Claude Code.
 * ponytail: prendido fijo en herdr; sacarlo cuando `herdr agent attach` traduzca las flechas.
 */
const APP_CURSOR_KEYS = "\x1b[?1h";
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
    // En herdr (y vim, htop…) el mouse va a la app: ⌥ + arrastre selecciona igual.
    macOptionClickForcesSelection: true,
  };
}

/** xterm mide la celda con la fuente: hay que esperar a que cargue antes de medir. */
function loadFont(prefs: Prefs): Promise<unknown> {
  const font = TERMINAL_FONTS[prefs.terminalFont] ?? TERMINAL_FONTS.jetbrains;
  return document.fonts.load(`${prefs.terminalFontSize}px '${font.loadName}'`).catch(() => undefined);
}

const writeOnlyClipboard: IClipboardProvider = {
  readText: () => Promise.resolve(""),
  writeText: (_selection, text) =>
    invoke<void>("clipboard_write", { text }).catch((err: unknown) => console.error("OSC 52:", err)),
};

export function TerminalPane({
  cwd,
  startup,
  isVisible,
  agentProject,
  shouldAutoFocus = false,
  onExit,
  shouldFocusOnOpen = false,
  terminalKey,
  paneCount = 1,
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
  // Se cerró un split: Claude reescribe a lo ancho solo lo último, y lo que escribió angosto queda
  // así en la historia. Parado ahí, parece que la terminal quedó por la mitad.
  const paneClosedAt = useRef(-Infinity);
  const lastPaneCount = useRef(paneCount);
  useEffect(() => {
    if (paneCount < lastPaneCount.current) paneClosedAt.current = performance.now();
    lastPaneCount.current = paneCount;
  }, [paneCount]);
  // Sube con cada Terminal nueva: el efecto de WebGL/foco se vuelve a aplicar.
  const [instance, setInstance] = useState(0);
  // Sube al perder el contexto WebGL: el efecto de abajo vuelve a crear el addon.
  const [glRetry, setGlRetry] = useState(0);
  // Pérdidas seguidas (en una ref: resetearla no tiene que volver a crear el addon).
  const glLosses = useRef(0);
  const [isSearching, setIsSearching] = useState(false);
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      ...formatOptions(prefsRef.current),
      allowProposedApi: true,
      scrollback: 10_000,
      // Con el mouse reporting de Claude Code activo, ⌥+arrastrar fuerza la selección nativa (Mac).
      macOptionClickForcesSelection: true,
      // Hipervínculos OSC 8 (los links que dibuja Claude Code). Sin esto xterm usa `confirm()`
      // del navegador, que en la ventana de Tauri pide permiso y no abre nada.
      linkHandler: { activate: (_event, uri) => openLink(uri) },
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    // OSC 52: Claude Code copia su selección con esta secuencia; sin el addon xterm la ignora.
    // Solo escritura: leer el portapapeles queda cerrado para los programas de la terminal.
    term.loadAddon(new ClipboardAddon(new Base64(), writeOnlyClipboard));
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
      // ⌘⇧K limpia la pantalla (⌘K es la paleta).
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "k") {
        if (e.type === "keydown" && !e.repeat) void clearScreen();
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
    /** Solo con un shell libre: borrarle la pantalla a Claude o a vim los deja a medio dibujar. */
    const clearScreen = async () => {
      const id = ptyId;
      if (id === null) return;
      const name = await invoke<string | null>("pty_foreground", { id }).catch(() => null);
      if (ptyId !== id) return;
      if (!isShellProcess(name)) {
        toast.error("No limpié la terminal: hay un programa corriendo. En Claude o Codex, usá /clear.");
        return;
      }
      // Fuera de herdr el historial es de xterm; en herdr la pantalla la dibuja él.
      if (agentPtyId === id) term.clear();
      invoke("pty_write", { id, data: CTRL_L }).catch(console.error);
    };
    const pathsText = (paths: string[]) => sanitizeForPaste(paths.map((p) => mentionText(p)).join(""));
    // Archivos soltados desde Finder: igual que pegarlos (ver fileDrop.ts).
    const onDrop = (e: Event) => {
      term.paste(pathsText((e as CustomEvent<string[]>).detail));
      term.focus();
    };
    host.addEventListener(DROP_EVENT, onDrop);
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
          paths.length > 0 ? pathsText(paths) : text,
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
    // ⌘C: el texto como se ve, no como lo guarda xterm (ver copyText.ts). Captura = antes que él.
    const onCopy = (e: ClipboardEvent) => {
      // Movida con la historia de herdr puede haber quedado fuera de la vista: se copia igual.
      const scrolled = mouse.selection();
      const hasText = scrolled !== null || term.hasSelection();
      if (!e.clipboardData || !hasText || !term.element?.contains(e.target as Node)) return;
      e.clipboardData.setData("text/plain", selectedText(term, Boolean(agentRef.current), scrolled));
      e.preventDefault();
      e.stopPropagation();
    };
    host.addEventListener("copy", onCopy, true);
    // herdr pide el mouse: sin esto, arrastrar no selecciona texto.
    const mouse = keepMouseForSelection(term, (data) => {
      if (ptyId !== null) invoke("pty_write", { id: ptyId, data }).catch(console.error);
    });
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
    // Id con el que llegan los hooks y jig-send de esta terminal (en herdr, distinto de ptyId).
    let agentPtyId: number | null = null;
    let hasExited = false;
    let disposed = false;
    let unregister = () => {};

    const spawn = () => {
      hasExited = false;
      // Como en Warp: el cursor arranca en la última línea, así el input de Claude
      // (y el prompt del shell) queda abajo y la conversación crece hacia arriba.
      // `?1l`: un relanzamiento fuera de herdr no hereda el modo de cursor (ver APP_CURSOR_KEYS).
      term.write("\x1b[?1l" + "\r\n".repeat(Math.max(0, term.rows - 1)));
      const onData = new Channel<ArrayBuffer>();
      // Si xterm se atrasa con una salida enorme, se frena la PTY (ver flow.ts).
      const flow = createFlow((isPaused) => {
        if (ptyId !== null) invoke("pty_flow", { id: ptyId, isPaused }).catch(console.error);
      });
      onData.onmessage = (chunk) => {
        if (chunk.byteLength > 0) {
          const bytes = chunk.byteLength;
          flow.received(bytes);
          term.write(new Uint8Array(chunk), () => {
            flow.written(bytes);
            scheduleScreenCheck();
          });
          if (agentRef.current) reportActivity(agentRef.current);
          return;
        }
        // Chunk vacío = la PTY terminó (ver `pump_output` en pty.rs): se libera la
        // sesión en el backend y nadie más le puede escribir.
        const dead = ptyId;
        if (dead !== null) {
          if (agentPtyId !== null) unbindAgentPty(agentPtyId);
          invoke("pty_kill", { id: dead }).catch(console.error);
        }
        agentPtyId = null;
        unregister();
        unregister = () => {};
        if (agentRef.current) resetAgent(agentRef.current);
        ptyId = null;
        hasExited = true;
        if (onExitRef.current) return onExitRef.current();
        term.write(EXIT_MESSAGE);
      };
      const closing = (terminalKey && closingPanes.get(terminalKey)) || Promise.resolve();
      closing
        .then(() =>
          invoke<SpawnedPty>("pty_spawn", {
            cwd,
            cols: term.cols,
            rows: term.rows,
            startup,
            bridge: useJig.getState().prefs.claudeBridge,
            herdr: useJig.getState().prefs.useHerdr,
            key: terminalKey,
            onData,
          }),
        )
        .then(({ id, agentId }) => {
          // StrictMode desmonta antes de que llegue el id: matamos la PTY huérfana. Solo el
          // attach: el montaje que siguió ya puede estar adjunto al mismo panel de herdr.
          if (disposed) {
            invoke("pty_kill", { id, keepPane: true }).catch(console.error);
            return;
          }
          ptyId = id;
          agentPtyId = agentId;
          // `agentId !== id` = la terminal vive en herdr (ver SpawnedPty).
          if (agentId !== id) term.write(APP_CURSOR_KEYS);
          // Un fit que pasó mientras esperábamos el id se perdió (ptyId era null).
          invoke("pty_resize", { id, cols: term.cols, rows: term.rows }).catch(console.error);
          if (agentRef.current) {
            bindAgentPty(agentId, agentRef.current);
            // En herdr el agente pudo seguir solo con Jig cerrado: su último estado ya está escrito.
            if (agentId !== id) {
              bridgeReplay(agentId)
                .then((msgs) => msgs.forEach((msg) => handleBridgeMsg(msg, true)))
                // Lo escrito puede ser de un Claude que ya no corre: manda el proceso real.
                .then(() => {
                  if (agentRef.current) return reconcileAgent(agentRef.current, () => claudeForeground(cwd));
                })
                .catch(console.error);
            }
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
        .catch((e) => {
          // Sin esto la terminal quedaba muerta: con `hasExited`, Enter vuelve a intentar.
          hasExited = true;
          term.writeln(`\r\n\x1b[31mNo se pudo abrir la terminal: ${e}\x1b[0m`);
          term.write(EXIT_MESSAGE);
        });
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
        // Enter en la terminal de Claude = empieza un turno: checkpoint antes.
        // (Shift+Enter manda ESC+CR: es un salto de línea, no un turno.)
        if (data.includes("\r") && data !== SHIFT_ENTER) snapshotBeforeTurn(agentRef.current);
        reportInput(agentRef.current, data);
      }
      if (ptyId !== null) invoke("pty_write", { id: ptyId, data }).catch(console.error);
    });
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const resize = term.onResize(({ cols, rows }) => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (ptyId === null) return;
        const resized = invoke("pty_resize", { id: ptyId, cols, rows }).catch(console.error);
        // Si al cerrarse esta no cambió de tamaño, uno de más tarde no tiene nada que ver.
        if (performance.now() - paneClosedAt.current > CLOSE_RESIZE_MS) return;
        paneClosedAt.current = -Infinity;
        void resized.then(() => !disposed && mouse.scrollToEnd());
      }, RESIZE_DEBOUNCE_MS);
    });
    // Oculto mide 0×0: no re-medir ahí o la PTY recibe un tamaño basura. Un re-medido por cuadro.
    let fitFrame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        if (!disposed && host.clientWidth > 0 && host.clientHeight > 0 && term.element) fit.fit();
      });
    });
    observer.observe(host);

    return () => {
      disposed = true;
      clearTimeout(screenTimer);
      clearTimeout(resizeTimer);
      cancelAnimationFrame(fitFrame);
      unregister();
      fileLinks.dispose();
      host.removeEventListener("paste", onPaste, true);
      host.removeEventListener("copy", onCopy, true);
      host.removeEventListener(DROP_EVENT, onDrop);
      mouse.dispose();
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (ptyId !== null) {
        if (agentPtyId !== null) unbindAgentPty(agentPtyId);
        const kill = invoke("pty_kill", { id: ptyId }).catch(console.error);
        if (terminalKey) {
          closingPanes.set(terminalKey, kill);
          void kill.then(() => closingPanes.get(terminalKey) === kill && closingPanes.delete(terminalKey));
        }
      }
      if (agentRef.current) resetAgent(agentRef.current);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [cwd, startup, terminalKey]);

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
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const stableTimer = setTimeout(() => {
      glLosses.current = 0;
    }, WEBGL_STABLE_MS);
    try {
      webgl = new WebglAddon();
      // Sin esto el pane quedaría para siempre en el renderer DOM, mucho más lento al desplazar.
      webgl.onContextLoss(() => {
        webgl?.dispose();
        webgl = null;
        clearTimeout(stableTimer);
        glLosses.current += 1;
        if (glLosses.current > MAX_WEBGL_RETRIES) {
          console.warn("[terminal] WebGL se perdió de nuevo, sigo con el renderer DOM");
          return;
        }
        retryTimer = setTimeout(() => setGlRetry((n) => n + 1), WEBGL_RETRY_MS);
      });
      term.loadAddon(webgl);
    } catch (e) {
      console.warn("[terminal] WebGL no disponible, uso el renderer DOM", e);
    }
    return () => {
      clearTimeout(retryTimer);
      clearTimeout(stableTimer);
      webgl?.dispose();
    };
  }, [isVisible, instance, shouldAutoFocus, glRetry]);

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
