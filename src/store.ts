import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { agentOf, type AgentKind } from "./agentKind";
import type { Config } from "./api";
import type { Accent, SidebarDensity, SidebarGlass } from "./appearance";
import type { CursorStyle, TerminalFontId, TerminalThemeId } from "./terminal/theme";
import {
  insertBeside,
  leaf,
  leafIds,
  MAIN_PANE,
  MAX_SPLITS,
  moveLeaf,
  removeLeaf,
  setRatio,
  type Side,
  type SplitNode,
} from "./terminal/splitLayout";

export type CodeView = "changes" | "files" | "search" | "project";
export type OpenMode = "diff" | "edit";
/** Vistas de pantalla completa (además de los proyectos). */
export type Route = "workspace" | "settings" | "claude" | "agents" | "harness" | "bots";
/** Pestaña de la vista de un bot. */
export type BotTab = "work" | "activity" | "config";
export type PaletteMode = "all" | "files" | "tasks" | "memory" | "worktree" | "drafts";
export type SettingsSection = "profile" | "projects" | "bots" | "claude" | "appearance" | "shortcuts" | "about";

export interface OpenTab {
  path: string;
  mode: OpenMode;
  /** Línea a mostrar al abrir (resultado de búsqueda); se consume una vez. */
  line?: number;
  /** Con `mode: "diff"`: comparar contra este commit en vez de HEAD (línea de tiempo). */
  rev?: string;
  revLabel?: string;
  /** Con `mode: "diff"`: solo lo que está en stage, o solo lo que no. Sin esto, HEAD contra el disco. */
  side?: DiffSide;
}

export type DiffSide = "staged" | "unstaged";

export interface ProjectTabs {
  tabs: OpenTab[];
  active: string | null;
}

/** Terminal extra lanzada a mano (tarea detectada): se puede cerrar. */
export interface TaskPane {
  id: string;
  label: string;
  command: string;
  cwd: string;
}

export interface Layout {
  sidebarWidth: number;
  codeWidth: number;
  /** Fracción del panel de código que ocupa la lista (Cambios/Archivos). */
  listRatio: number;
  /** Lista plegada: el editor usa todo el alto. Solo vale con un archivo abierto. */
  isListCollapsed: boolean;
  isSidebarOpen: boolean;
  isCodeOpen: boolean;
}

export interface Prefs {
  terminalFontSize: number;
  terminalFont: TerminalFontId;
  terminalTheme: TerminalThemeId;
  terminalLineHeight: number;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  editorFontSize: number;
  diffSideBySide: boolean;
  notifyWhenDone: boolean;
  /** Lanzar claude con los hooks y el statusLine de Jig (estado exacto, contexto, costo). */
  claudeBridge: boolean;
  /** Las terminales viven en herdr (si está instalado) y sobreviven a cerrar Jig. */
  useHerdr: boolean;
  accent: Accent;
  sidebarDensity: SidebarDensity;
  sidebarGlass: SidebarGlass;
  reduceMotion: boolean;
  /** Option como tecla Meta en la terminal (atajos tipo Emacs). Apagado deja escribir @ # [ ] con Option. */
  optionIsMeta: boolean;
  /** Abrir en el editor cada archivo que Claude edita (modo "seguir al agente"). */
  followAgent: boolean;
  /** App con la que se abren los links (`Dia`, `Google Chrome`…). Vacío = el navegador predeterminado de macOS. */
  browser: string;
}


/** Letra de la terminal y del editor hasta que la cambies (⌘0 vuelve acá). */
export const DEFAULT_FONT_SIZE = 13;

export const LIMITS = {
  sidebarWidth: [200, 360],
  codeWidth: [360, 1100],
  listRatio: [0.18, 0.75],
  fontSize: [10, 20],
  lineHeight: [1, 1.6],
} as const;

export const clamp = (value: number, [min, max]: readonly [number, number]) =>
  Math.min(max, Math.max(min, value));

const EMPTY_TABS: ProjectTabs = { tabs: [], active: null };

/** Sesión guardada por versiones viejas → v2. Exportada para testearla. */
export function migrateSession(persisted: unknown, version: number): unknown {
  const old = (persisted ?? {}) as Record<string, unknown>;
  if (version >= 2) return old;
  // v1 guardaba un solo archivo abierto por proyecto en `openFiles` y la vista en `view`.
  const openFiles = (old.openFiles ?? {}) as Record<string, OpenTab>;
  const tabs = Object.fromEntries(
    Object.entries(openFiles).map(([project, tab]) => [project, { tabs: [tab], active: tab.path }]),
  );
  return {
    activeProject: old.activeProject ?? null,
    collapsedGroups: old.collapsedGroups ?? [],
    codeView: old.view === "files" ? "files" : "changes",
    tabs,
  };
}

interface JigState {
  config: Config | null;
  configError: string | null;
  activeProject: string | null;
  /** Pestañas ya activadas: sus terminales están vivas (arranque perezoso). */
  started: string[];
  /** Sube para relanzar las terminales de un proyecto (clave del componente). */
  restarts: Record<string, number>;
  /** Comando de arranque elegido para la terminal de Claude (retomar una conversación). */
  sessionStartup: Record<string, string>;
  setSessionStartup: (project: string, startup: string) => void;
  /** Por carpeta: la conversación que dejó cada agente al cambiar al otro, para retomarla al volver. */
  conversations: Record<string, Partial<Record<AgentKind, string>>>;
  setConversation: (path: string, agent: AgentKind, id: string) => void;
  mainRestarts: Record<string, number>;
  taskPanes: Record<string, TaskPane[]>;
  /** Pestaña de terminal extra elegida por proyecto (`cfg:<i>` o el id de la tarea). */
  activeExtra: Record<string, string>;
  runTask: (project: string, task: Omit<TaskPane, "id">) => void;
  closeTask: (project: string, id: string) => void;
  setActiveExtra: (project: string, id: string) => void;
  /**
   * Terminales split por proyecto (hoja `main` = Claude). Se guarda: con herdr cada split
   * sigue vivo al cerrar Jig y al reabrir se vuelve a adjuntar (sin herdr, abre un shell nuevo).
   */
  splits: Record<string, SplitNode>;
  /** Último panel split con foco: ahí parte ⌘D. */
  focusedSplit: Record<string, string>;
  openSplit: (project: string) => void;
  closeSplit: (project: string, id: string) => void;
  moveSplit: (project: string, id: string, targetId: string, side: Side) => void;
  setSplitRatio: (project: string, path: string, ratio: number) => void;
  setFocusedSplit: (project: string, id: string) => void;
  collapsedGroups: string[];
  codeView: CodeView;
  tabs: Record<string, ProjectTabs>;
  expandedDirs: Record<string, string[]>;
  layout: Layout;
  prefs: Prefs;
  route: Route;
  settingsSection: SettingsSection;
  isPaletteOpen: boolean;
  isComposerOpen: boolean;
  setComposerOpen: (isOpen: boolean) => void;
  /** Última selección en el editor (`ruta:10-20`), para citarla desde el compositor. */
  editorSelection: { projectPath: string; reference: string } | null;
  setEditorSelection: (selection: { projectPath: string; reference: string } | null) => void;
  /** Sube con cada ⌘⇧F para enfocar el buscador aunque ya esté abierto. */
  searchSeq: number;
  openSearch: () => void;
  paletteMode: PaletteMode;
  /** Último lote del watcher; `fsSeq` sube en cada lote para disparar efectos. */
  fsSeq: number;
  fsChanged: string[];

  setConfig: (config: Config | null, error: string | null) => void;
  activate: (project: string) => void;
  /** Arranca la terminal de `project` sin cambiar de vista (pedido de otro agente). */
  startInBackground: (project: string) => void;
  /** Pestaña abierta en la vista de cada bot (default: work). */
  botTab: Record<string, BotTab>;
  /** Abre el bot en una pestaña (ej. ⋯ › Editar → config). */
  openBot: (name: string, tab: BotTab) => void;
  /** Sube al guardar un bot: rol, plugins y resumen se vuelven a leer. */
  botsVersion: number;
  bumpBots: () => void;
  /** Página Bots mostrando la galería de «Nuevo bot». */
  isCreatingBot: boolean;
  setCreatingBot: (isCreating: boolean) => void;
  /** Relanza solo el Claude del proyecto (en un bot: conversación nueva). */
  restartClaude: (project: string) => void;
  restartProject: (project: string) => void;
  /** Relanza la terminal de Claude de cada proyecto abierto (ej. al cambiar de cuenta). `all`: las de Codex también. */
  restartAllClaude: (scope?: "claude" | "all") => void;
  toggleGroup: (group: string) => void;
  setCodeView: (view: CodeView) => void;
  openTab: (project: string, tab: OpenTab) => void;
  closeTab: (project: string, path: string) => void;
  focusTab: (project: string, path: string) => void;
  /** El editor ya saltó a la línea pedida: volver a la pestaña no salta (ni roba el foco) de nuevo. */
  clearTabLine: (path: string) => void;
  toggleDir: (project: string, dir: string, isOpen?: boolean) => void;
  setLayout: (patch: Partial<Layout>) => void;
  setPrefs: (patch: Partial<Prefs>) => void;
  openSettings: (section?: SettingsSection) => void;
  /** Agentes, Harness, Claude: las terminales siguen vivas detrás. */
  openView: (route: Route) => void;
  closeSettings: () => void;
  openPalette: (mode: PaletteMode) => void;
  closePalette: () => void;
  pushFsChanges: (paths: string[]) => void;
}

/** Pausa antes de guardar la sesión: los cambios seguidos (watcher, arrastres) se escriben una vez. */
const SAVE_DEBOUNCE_MS = 300;

/**
 * localStorage con escritura diferida: cada `set` del store llamaba a JSON.stringify y a
 * una escritura síncrona. Se guarda el último valor y se serializa una vez; al cerrar
 * la ventana se escribe lo pendiente.
 */
const pendingFlushes = new Set<() => void>();

/** Escribe ya lo que esté esperando la pausa (lo que no puede perderse si Jig se cierra). */
export function flushSaves(): void {
  pendingFlushes.forEach((flush) => flush());
}

export function debouncedStorage<S>(): PersistStorage<S> {
  const pending = new Map<string, StorageValue<S>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    for (const [name, value] of pending) {
      try {
        localStorage.setItem(name, JSON.stringify(value));
      } catch (e) {
        console.warn("[store] no pude guardar la sesión:", e);
      }
    }
    pending.clear();
  };
  pendingFlushes.add(flush);
  if (typeof window !== "undefined") window.addEventListener("pagehide", flush);
  return {
    getItem: (name) => {
      const saved = pending.get(name);
      if (saved) return saved;
      const text = localStorage.getItem(name);
      return text ? (JSON.parse(text) as StorageValue<S>) : null;
    },
    setItem: (name, value) => {
      pending.set(name, value);
      clearTimeout(timer);
      timer = setTimeout(flush, SAVE_DEBOUNCE_MS);
    },
    removeItem: (name) => {
      pending.delete(name);
      localStorage.removeItem(name);
    },
  };
}

export const useJig = create<JigState>()(
  persist(
    (set) => ({
      config: null,
      configError: null,
      activeProject: null,
      started: [],
      restarts: {},
      sessionStartup: {},
      taskPanes: {},
      activeExtra: {},
      runTask: (project, task) =>
        set((s) => {
          // Volver a correr la misma tarea la reemplaza (id nuevo = PTY nueva).
          const others = (s.taskPanes[project] ?? []).filter((t) => t.command !== task.command || t.cwd !== task.cwd);
          const id = `task:${Date.now()}`;
          return {
            taskPanes: { ...s.taskPanes, [project]: [...others, { ...task, id }] },
            activeExtra: { ...s.activeExtra, [project]: id },
          };
        }),
      closeTask: (project, id) =>
        set((s) => ({ taskPanes: { ...s.taskPanes, [project]: (s.taskPanes[project] ?? []).filter((t) => t.id !== id) } })),
      setActiveExtra: (project, id) => set((s) => ({ activeExtra: { ...s.activeExtra, [project]: id } })),
      splits: {},
      focusedSplit: {},
      openSplit: (project) =>
        set((s) => {
          const tree = s.splits[project] ?? leaf(MAIN_PANE);
          const ids = leafIds(tree);
          if (ids.length > MAX_SPLITS) return {};
          const focused = s.focusedSplit[project];
          const target = focused && ids.includes(focused) ? focused : MAIN_PANE;
          const id = `split:${Date.now()}`;
          return {
            splits: { ...s.splits, [project]: insertBeside(tree, target, id, "right") },
            focusedSplit: { ...s.focusedSplit, [project]: id },
          };
        }),
      closeSplit: (project, id) =>
        set((s) => {
          const tree = s.splits[project];
          if (!tree || id === MAIN_PANE) return {};
          return { splits: { ...s.splits, [project]: removeLeaf(tree, id) ?? leaf(MAIN_PANE) } };
        }),
      moveSplit: (project, id, targetId, side) =>
        set((s) => {
          const tree = s.splits[project];
          return tree ? { splits: { ...s.splits, [project]: moveLeaf(tree, id, targetId, side) } } : {};
        }),
      setSplitRatio: (project, path, ratio) =>
        set((s) => {
          const tree = s.splits[project];
          return tree ? { splits: { ...s.splits, [project]: setRatio(tree, path, ratio) } } : {};
        }),
      setFocusedSplit: (project, id) =>
        set((s) => (s.focusedSplit[project] === id ? s : { focusedSplit: { ...s.focusedSplit, [project]: id } })),
      setSessionStartup: (project, startup) =>
        set((s) => ({
          sessionStartup: { ...s.sessionStartup, [project]: startup },
          // Solo la terminal de Claude se relanza (las extra, ej. factory, siguen).
          mainRestarts: { ...s.mainRestarts, [project]: (s.mainRestarts[project] ?? 0) + 1 },
        })),
      conversations: {},
      setConversation: (path, agent, id) =>
        set((s) => ({ conversations: { ...s.conversations, [path]: { ...s.conversations[path], [agent]: id } } })),
      mainRestarts: {},
      restartAllClaude: (scope = "claude") =>
        set((s) => {
          const isCodex = (name: string) => agentOf(s.config?.projects.find((p) => p.name === name)) === "codex";
          const names = s.started.filter((name) => scope === "all" || !isCodex(name));
          return {
            mainRestarts: {
              ...s.mainRestarts,
              ...Object.fromEntries(names.map((p) => [p, (s.mainRestarts[p] ?? 0) + 1])),
            },
          };
        }),
      collapsedGroups: [],
      codeView: "changes",
      tabs: {},
      expandedDirs: {},
      layout: {
        sidebarWidth: 248,
        codeWidth: 560,
        listRatio: 0.42,
        isListCollapsed: false,
        isSidebarOpen: true,
        isCodeOpen: true,
      },
      prefs: {
        terminalFontSize: DEFAULT_FONT_SIZE,
        terminalFont: "jetbrains",
        terminalTheme: "jig",
        terminalLineHeight: 1.25,
        cursorStyle: "bar",
        cursorBlink: true,
        editorFontSize: DEFAULT_FONT_SIZE,
        diffSideBySide: false,
        notifyWhenDone: true,
        claudeBridge: true,
        useHerdr: true,
        accent: "violet",
        sidebarDensity: "detailed",
        sidebarGlass: "glass",
        reduceMotion: false,
        optionIsMeta: true,
        followAgent: false,
        browser: "",
      },
      route: "workspace",
      settingsSection: "profile",
      isPaletteOpen: false,
      isComposerOpen: false,
      setComposerOpen: (isComposerOpen) => set({ isComposerOpen }),
      editorSelection: null,
      setEditorSelection: (editorSelection) => set({ editorSelection }),
      searchSeq: 0,
      openSearch: () =>
        set((s) => ({
          codeView: "search",
          route: "workspace",
          layout: { ...s.layout, isCodeOpen: true, isListCollapsed: false },
          searchSeq: s.searchSeq + 1,
        })),
      paletteMode: "all",
      fsSeq: 0,
      fsChanged: [],

      setConfig: (config, configError) => set({ config, configError }),
      activate: (project) =>
        set((s) => ({
          activeProject: project,
          route: "workspace",
          isCreatingBot: false,
          started: s.started.includes(project) ? s.started : [...s.started, project],
        })),
      startInBackground: (project) =>
        set((s) => (s.started.includes(project) ? s : { started: [...s.started, project] })),
      botTab: {},
      openBot: (name, tab) =>
        set((s) => ({
          activeProject: name,
          route: "workspace",
          started: s.started.includes(name) ? s.started : [...s.started, name],
          botTab: { ...s.botTab, [name]: tab },
        })),
      botsVersion: 0,
      bumpBots: () => set((s) => ({ botsVersion: s.botsVersion + 1 })),
      isCreatingBot: false,
      setCreatingBot: (isCreating) => set(isCreating ? { isCreatingBot: true, route: "bots" } : { isCreatingBot: false }),
      restartClaude: (project) =>
        set((s) => ({ mainRestarts: { ...s.mainRestarts, [project]: (s.mainRestarts[project] ?? 0) + 1 } })),
      // Relanzar no vuelve a correr las tareas abiertas (podían ser deploys o migraciones).
      restartProject: (project) =>
        set((s) => ({
          restarts: { ...s.restarts, [project]: (s.restarts[project] ?? 0) + 1 },
          taskPanes: { ...s.taskPanes, [project]: [] },
        })),
      toggleGroup: (group) =>
        set((s) => ({
          collapsedGroups: s.collapsedGroups.includes(group)
            ? s.collapsedGroups.filter((g) => g !== group)
            : [...s.collapsedGroups, group],
        })),
      // Elegir una sección (pestaña, "Mostrar en el árbol") es pedir ver la lista.
      setCodeView: (codeView) =>
        set((s) => ({ codeView, layout: { ...s.layout, isListCollapsed: false } })),
      openTab: (project, tab) =>
        set((s) => {
          const current = s.tabs[project] ?? EMPTY_TABS;
          const exists = current.tabs.some((t) => t.path === tab.path);
          const tabs = exists
            ? current.tabs.map((t) => (t.path === tab.path ? tab : t))
            : [...current.tabs, tab];
          return { tabs: { ...s.tabs, [project]: { tabs, active: tab.path } } };
        }),
      closeTab: (project, path) =>
        set((s) => {
          const current = s.tabs[project] ?? EMPTY_TABS;
          const index = current.tabs.findIndex((t) => t.path === path);
          const tabs = current.tabs.filter((t) => t.path !== path);
          // Al cerrar la activa, se enfoca la vecina (como en VS Code).
          const neighbor = tabs[Math.min(index, tabs.length - 1)]?.path ?? null;
          const active = current.active === path ? neighbor : current.active;
          return { tabs: { ...s.tabs, [project]: { tabs, active } } };
        }),
      focusTab: (project, path) =>
        set((s) => ({
          tabs: { ...s.tabs, [project]: { ...(s.tabs[project] ?? EMPTY_TABS), active: path } },
        })),
      clearTabLine: (path) =>
        set((s) => ({
          tabs: Object.fromEntries(
            Object.entries(s.tabs).map(([project, t]) => [
              project,
              t.tabs.some((tab) => tab.path === path && tab.line)
                ? { ...t, tabs: t.tabs.map((tab) => (tab.path === path ? { ...tab, line: undefined } : tab)) }
                : t,
            ]),
          ),
        })),
      toggleDir: (project, dir, isOpen) =>
        set((s) => {
          const current = s.expandedDirs[project] ?? [];
          const shouldOpen = isOpen ?? !current.includes(dir);
          const next = shouldOpen
            ? current.includes(dir)
              ? current
              : [...current, dir]
            : current.filter((d) => d !== dir);
          return { expandedDirs: { ...s.expandedDirs, [project]: next } };
        }),
      setLayout: (patch) => set((s) => ({ layout: { ...s.layout, ...patch } })),
      setPrefs: (patch) => set((s) => ({ prefs: { ...s.prefs, ...patch } })),
      openSettings: (section) =>
        set((s) => ({ route: "settings", settingsSection: section ?? s.settingsSection })),
      closeSettings: () => set({ route: "workspace" }),
      // Salir a otra vista cierra la galería de «Nuevo bot»: volver a Bots muestra las tarjetas.
      openView: (route) => set({ route, isCreatingBot: false }),
      openPalette: (paletteMode) => set({ isPaletteOpen: true, paletteMode }),
      closePalette: () => set({ isPaletteOpen: false }),
      pushFsChanges: (paths) => set((s) => ({ fsSeq: s.fsSeq + 1, fsChanged: paths })),
    }),
    {
      name: "jig-session",
      version: 2,
      storage: debouncedStorage(),
      // Sesión (criterio 6): pestaña activa, vista, archivos abiertos, carpetas y layout.
      partialize: (s) => ({
        activeProject: s.activeProject,
        codeView: s.codeView,
        tabs: s.tabs,
        expandedDirs: s.expandedDirs,
        collapsedGroups: s.collapsedGroups,
        layout: s.layout,
        prefs: s.prefs,
        splits: s.splits,
        focusedSplit: s.focusedSplit,
        conversations: s.conversations,
      }),
      migrate: migrateSession,
      // Lo guardado se mezcla con los defaults: un campo nuevo nunca queda `undefined`.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<JigState>;
        return {
          ...current,
          ...saved,
          layout: { ...current.layout, ...saved.layout },
          prefs: { ...current.prefs, ...saved.prefs },
        };
      },
    },
  ),
);

/**
 * Proyecto cuya terminal está a la vista. `null` en Agentes, Harness o Ajustes, y también con
 * Actividad o Configuración de un bot encima: tapan su terminal.
 */
export function shownTerminal(s: Pick<JigState, "route" | "activeProject" | "botTab">): string | null {
  if (s.route !== "workspace" || !s.activeProject) return null;
  return (s.botTab[s.activeProject] ?? "work") === "work" ? s.activeProject : null;
}

/** Las terminales abiertas de todos los proyectos, como texto comparable. */
export function splitPanes(splits: JigState["splits"]): string {
  return Object.entries(splits)
    .map(([project, tree]) => `${project}:${leafIds(tree).join(",")}`)
    .join("|");
}

// Abrir o cerrar un split se guarda al momento: ⌘Q no siempre dispara `pagehide`, y un split
// sin guardar es una terminal que herdr cierra al reabrir (startHerdrPrune) con lo que tuviera
// corriendo. Arrastrar un divisor cambia `splits` en cada cuadro y sigue con la pausa normal.
// En un microtask: `persist` deja el valor pendiente después de avisar a los suscriptores.
useJig.subscribe((s, prev) => {
  if (s.splits !== prev.splits && splitPanes(s.splits) !== splitPanes(prev.splits)) queueMicrotask(flushSaves);
});

export function tabsOf(state: Pick<JigState, "tabs">, project: string): ProjectTabs {
  return state.tabs[project] ?? EMPTY_TABS;
}

/** `true` si alguna ruta cambiada cae en `dir` (incluye su `.git/HEAD` e `index`). */
export function touches(paths: readonly string[], dir: string): boolean {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  return paths.some((p) => p === dir || p.startsWith(prefix));
}
