import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

import { acknowledge, handleBridgeMsg, reconcileAgents, syncDockBadge, useAgent } from "./agent";
import { nextNeedy } from "./agentState";
import { claudeBridgeStart, errorText, type Project } from "./api";
import { startBots } from "./bots/start";
import { goToChange } from "./code/DiffNav";
import { startFileDrop } from "./terminal/fileDrop";
import { startHerdrPrune } from "./terminal/herdr";
import { sendKeyToTerminal, trackTerminalFocus } from "./terminal/keyFallback";
import { handlePeerMsg, startPeers } from "./peers";
import { startPortsWatcher, useTunnels } from "./ports";
import { startAutomations } from "./harness/AutomationsCard";
import { startHarnessWatch } from "./harness/store";
import { followActiveProject, reconcileActiveGit, useGit } from "./gitStore";
import { startPrWatcher } from "./github";
import { startHerdrStatus } from "./herdrStatus";
import { togglePaletteActions } from "./palette/actionsBridge";
import { orderedProjects } from "./sidebar/Sidebar";
import { clamp, DEFAULT_FONT_SIZE, LIMITS, shownTerminal, tabsOf, useJig } from "./store";
import { toast } from "./ui/toast";

/** Mismo nombre que `menu::MENU_EVENT` en Rust. */
const MENU_EVENT = "jig://menu";

/** ⌘+ y ⌘- cambian el tamaño de letra; ⌘0 lo restablece. `=`: el + sin Shift en teclados US. */
const ZOOM_KEYS: Record<string, number | undefined> = { "+": 1, "=": 1, "-": -1, "0": 0 };

/** El proyecto que estás mirando. */
function activeProjectOf(): Project | undefined {
  const { config, activeProject } = useJig.getState();
  return config?.projects.find((p) => p.name === activeProject);
}

/**
 * Atajos globales. Se escuchan en captura para ganarle a xterm y a Monaco:
 * ⌘K dentro de la terminal tiene que abrir la búsqueda, no llegar a Claude.
 */
export function useGlobalHotkeys(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const s = useJig.getState();
      const projects = s.config ? orderedProjects(s.config) : [];
      const go = (index: number) => {
        const target = projects[(index + projects.length) % projects.length];
        if (target) s.activate(target.name);
      };
      const handled = () => {
        e.preventDefault();
        e.stopPropagation();
      };

      if (e.key === "Escape" && s.route !== "workspace" && !s.isPaletteOpen) {
        // No robar el Esc a un control de formulario ni a una hoja abierta (logs), ni al detalle de una
        // tarea del Harness: Esc vuelve de a un paso (primero cierra el detalle, después la vista).
        const isFormControl = e.target instanceof Element && e.target.closest("input, select, textarea");
        const hasSheet = document.querySelector(".sheet-backdrop, .popover, .run-detail") !== null;
        if (!isFormControl && !hasSheet) {
          s.closeSettings();
          return handled();
        }
      }
      if (e.ctrlKey && e.key === "Tab") {
        const current = projects.findIndex((p) => p.name === s.activeProject);
        go(current + (e.shiftKey ? -1 : 1));
        return handled();
      }
      // F7 / ⇧F7 recorre los cambios del diff abierto (como VS Code), con el foco donde esté.
      if (e.key === "F7" && !e.metaKey && !e.altKey && !e.ctrlKey && s.route === "workspace" && s.activeProject && s.layout.isCodeOpen) {
        const { tabs, active } = tabsOf(s, s.activeProject);
        const tab = tabs.find((t) => t.path === active);
        if (tab?.mode === "diff") {
          goToChange(s.activeProject, tab, e.shiftKey ? -1 : 1);
          return handled();
        }
      }
      // Nadie tiene el foco (clic en un botón, paleta cerrada, vuelta de otra vista): a la terminal.
      // No con Actividad/Configuración de un bot encima: taparían la terminal que recibe la tecla.
      const isTerminalInView = s.route === "workspace" && (!s.activeProject || shownTerminal(s) !== null);
      if (sendKeyToTerminal(e, !s.isPaletteOpen && isTerminalInView)) return;
      if (!e.metaKey || e.altKey || e.ctrlKey) return;

      const key = e.key.toLowerCase();
      if (key === "k" && !e.shiftKey) {
        // Con la paleta abierta, ⌘K abre las acciones del ítem elegido (Raycast); si no tiene, la cierra.
        if (s.isPaletteOpen) {
          if (!togglePaletteActions()) s.closePalette();
        } else s.openPalette("all");
        return handled();
      }
      if (key === "f" && e.shiftKey) {
        s.openSearch();
        return handled();
      }
      if (key === "l" && !e.shiftKey) {
        s.setComposerOpen(!s.isComposerOpen);
        return handled();
      }
      if (key === "d" && !e.shiftKey) {
        // ⌘D = split de terminal; en el editor queda para Monaco (siguiente coincidencia).
        const isInEditor = document.activeElement?.closest(".monaco-editor") != null;
        if (isInEditor || s.route !== "workspace" || !s.activeProject) return;
        // Mantener ⌘D apretado no abre un shell por cada repetición.
        if (!e.repeat) s.openSplit(s.activeProject);
        return handled();
      }
      if (key === "p" && !e.shiftKey) {
        s.openPalette("files");
        return handled();
      }
      // Vistas: ⌘⇧A agentes, ⌘⇧H harness, ⌘⇧U uso de Claude (otra vez = volver).
      const views: Record<string, "agents" | "harness" | "claude"> = { a: "agents", h: "harness", u: "claude" };
      if (e.shiftKey && views[key]) {
        s.openView(s.route === views[key] ? "workspace" : views[key]);
        return handled();
      }
      if (key === "b" && e.shiftKey) {
        s.openPalette("tasks");
        return handled();
      }
      if (key === "b") {
        s.setLayout({ isSidebarOpen: !s.layout.isSidebarOpen });
        return handled();
      }
      if (key === "j" && e.shiftKey) {
        // El que estás mirando no cuenta; desde otra vista, sí.
        const shown = shownTerminal(s);
        const next = nextNeedy(projects.map((p) => p.name), shown);
        if (next) s.activate(next);
        else toast.ok(shown ? "Ningún otro agente te necesita" : "Ningún agente te necesita");
        return handled();
      }
      if (key === "j") {
        s.setLayout({ isCodeOpen: !s.layout.isCodeOpen });
        return handled();
      }
      if (key === "w" && !e.shiftKey) {
        // ⌘W cierra el split con foco o la pestaña del editor (la ventana no: ver menu.rs).
        // La pestaña, solo con el panel de código visible y el foco fuera de la terminal.
        const project = s.activeProject;
        const active = project ? tabsOf(s, project).active : null;
        const isInTerminal = document.activeElement?.closest(".xterm") != null;
        // En un split, cierra ese split; el panel de Claude no se cierra (ver `closeSplit`).
        const pane = document.activeElement?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
        if (project && pane && isInTerminal && !e.repeat && s.route === "workspace") s.closeSplit(project, pane);
        if (project && active && s.route === "workspace" && s.layout.isCodeOpen && !isInTerminal) {
          s.closeTab(project, active);
        }
        return handled();
      }
      const zoom = ZOOM_KEYS[e.key];
      if (zoom !== undefined) {
        // Letra del editor si el foco está ahí; si no, la de la terminal.
        const pref = document.activeElement?.closest(".monaco-editor") ? "editorFontSize" : "terminalFontSize";
        const size = zoom === 0 ? DEFAULT_FONT_SIZE : clamp(s.prefs[pref] + zoom, LIMITS.fontSize);
        if (s.route === "workspace") s.setPrefs({ [pref]: size });
        return handled();
      }
      if (key === ",") {
        s.openSettings();
        return handled();
      }
      if (/^[1-9]$/.test(e.key)) {
        go(Number(e.key) - 1);
        return handled();
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  useEffect(trackTerminalFocus, []);
  useEffect(startFileDrop, []);
  useEffect(syncDockBadge, []);
  useEffect(startPortsWatcher, []);
  // Al volver a la ventana se reconcilia con la realidad: git y si Claude sigue vivo.
  useEffect(() => followActiveProject(activeProjectOf), []);
  // De los que no estás mirando, al terminar cada turno: su contador también tiene que ser real.
  useEffect(
    () =>
      useAgent.subscribe(({ lastTurnEnd }, prev) => {
        if (lastTurnEnd === prev.lastTurnEnd) return;
        const ended = useJig.getState().config?.projects.filter((p) => lastTurnEnd[p.name] !== prev.lastTurnEnd[p.name]);
        for (const project of ended ?? []) useGit.getState().refresh(project);
      }),
    [],
  );
  useEffect(
    () =>
      reconcileActiveGit(
        activeProjectOf,
        (listener) => useJig.subscribe((s, prev) => s.activeProject !== prev.activeProject && listener()),
      ),
    [],
  );
  useEffect(() => {
    window.addEventListener("focus", reconcileAgents);
    return () => window.removeEventListener("focus", reconcileAgents);
  }, []);
  // Si la ventana se recargó, los links públicos siguen vivos en Rust: se recuperan.
  useEffect(() => void useTunnels.getState().sync(), []);
  useEffect(startHarnessWatch, []);
  useEffect(startAutomations, []);
  // Hooks + statusLine de Claude: estado exacto, contexto y costo por proyecto.
  useEffect(() => {
    claudeBridgeStart((msg) => {
      handleBridgeMsg(msg);
      // Después del estado: un aviso de Claude puede dejar libre a un destino con pedidos en cola.
      handlePeerMsg(msg);
    }).catch((e: unknown) => console.warn("[bridge]", errorText(e)));
  }, []);
  // Los Claude que no mandan avisos: su estado lo lee herdr.
  useEffect(startHerdrStatus, []);
  // Roster de jig-send (quiénes pueden recibir pedidos) al día con la config.
  useEffect(startPeers, []);
  // Bots siempre prendidos, listos para recibir pedidos.
  useEffect(startBots, []);
  // Terminales que quedaron vivas en herdr y ya no se muestran: se cierran.
  useEffect(startHerdrPrune, []);
  useEffect(
    () =>
      startPrWatcher(() =>
        (useJig.getState().config?.projects ?? []).map((p) => ({
          name: p.name,
          repos: useGit.getState().byProject[p.name]?.repos ?? undefined,
        })),
      ),
    [],
  );

  useEffect(() => {
    const unlisten = listen<string>(MENU_EVENT, (event) => {
      if (event.payload === "settings") useJig.getState().openSettings();
    });
    return () => void unlisten.then((stop) => stop()).catch(() => undefined);
  }, []);

  // Mirar un proyecto (o volver a la ventana sobre él) apaga su aviso de "terminó".
  useEffect(() => {
    const clear = () => {
      const shown = shownTerminal(useJig.getState());
      if (shown && document.hasFocus()) acknowledge(shown);
    };
    const unsubscribe = useJig.subscribe((s, prev) => {
      if (shownTerminal(s) !== shownTerminal(prev)) clear();
    });
    window.addEventListener("focus", clear);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", clear);
    };
  }, []);
}
