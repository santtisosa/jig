import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  BellRing,
  Columns2,
  CornerDownLeft,
  FilePen,
  FileSearch,
  FolderGit2,
  Keyboard,
  BookOpenText,
  GitFork,
  Play,
  PanelLeft,
  PanelRight,
  RotateCw,
  Save,
  Search,
  Settings,
  Sparkles,
  SquareSlash,
  User,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import {
  claudeCommands,
  claudeMemory,
  detectTasks,
  errorText,
  listFiles,
  type ClaudeCommand,
  type DetectedTask,
  type MemoryFile,
  type Project,
} from "../api";
import { useAgent } from "../agent";
import { agentOf } from "../agentKind";
import { isBlocked, nextNeedy, STATE_LABEL, useAgentState } from "../agentState";
import { needText } from "../lib/activity";
import { StateGlyph } from "../ui/StateGlyph";
import { useDrafts } from "../code/drafts";
import { saveAllDrafts } from "../code/saveAll";
import { BotIcon, botIconKey } from "../bots/icons";
import { sendToClaude } from "../terminal/registry";
import { createWorktreeAgent, isJigWorktree, removeWorktreeAgent } from "../workspace/worktrees";
import { colorOf } from "../lib/colors";
import { FileIcon } from "../lib/fileIcons";
import { fuzzyRank } from "../lib/fuzzy";
import { basename, dirname, isInside, relative } from "../lib/paths";
import { ActionPanel } from "./ActionPanel";
import { setPaletteActionsHandler } from "./actionsBridge";
import { loadFrecency, recordUse, searchBonus, topIds } from "./frecency";
import { fileActions, projectActions, type ItemAction } from "./itemActions";
import { orderedProjects } from "../sidebar/Sidebar";
import { useJig } from "../store";
import { Highlight, Kbd, LoadingBar } from "../ui/primitives";
import "./palette.css";

interface Item {
  id: string;
  section:
    | "Recientes"
    | "Proyectos"
    | "Archivos"
    | "Acciones"
    | "Comandos de Claude"
    | "Tareas"
    | "Sin guardar"
    | "Memoria y reglas"
    | "Worktree";
  label: string;
  /** Texto contra el que se busca; `label` es su final (nombre de archivo). */
  haystack: string;
  hint?: string;
  shortcut?: string;
  leading: ReactNode;
  /** Estado del agente, a la derecha: se elige a dónde ir sabiendo quién te espera. */
  trailing?: ReactNode;
  run: () => void;
  /** Qué hace ↵, para el pie («Abrir proyecto»). */
  primaryLabel?: string;
  /** Panel de acciones (⌘K); la primera también corre con ⌘↵. */
  actions?: ItemAction[];
}

const FILE_CACHE_MS = 15_000;
/** Cuántos usados hace poco se muestran arriba con la búsqueda vacía. */
const RECENT_LIMIT = 5;
/** Candidatos que se puntúan antes de sumar la frecency y recortar a `RESULT_LIMIT`. */
const RANK_POOL = 200;
const RESULT_LIMIT = 60;
/** Prefijo del id de una fila de «Recientes»: la misma acción, otra fila. */
const RECENT_PREFIX = "recent:";
const fileCache = new Map<string, { at: number; files: string[] }>();

interface FilesState {
  files: string[];
  error: string | null;
  isLoading: boolean;
}

function useProjectFiles(project: Project | undefined): FilesState {
  const [state, setState] = useState<FilesState>({ files: [], error: null, isLoading: true });
  useEffect(() => {
    if (!project) return setState({ files: [], error: null, isLoading: false });
    const cached = fileCache.get(project.path);
    const isFresh = !!cached && Date.now() - cached.at < FILE_CACHE_MS;
    // Con caché vieja se muestra igual (Raycast: datos al toque) y la barra avisa que se refresca.
    if (cached) setState({ files: cached.files, error: null, isLoading: !isFresh });
    else setState({ files: [], error: null, isLoading: true });
    if (isFresh) return;
    // ⌘1…⌘9 cambia de proyecto con la paleta abierta: lo que llegue tarde del anterior se descarta.
    let isCurrent = true;
    listFiles(project.path)
      .then((files) => {
        fileCache.set(project.path, { at: Date.now(), files });
        if (isCurrent) setState({ files, error: null, isLoading: false });
      })
      .catch((e: unknown) => {
        if (isCurrent) setState({ files: [], error: errorText(e), isLoading: false });
      });
    return () => {
      isCurrent = false;
    };
  }, [project]);
  return state;
}

/** Comandos/skills por proyecto: se leen del disco una vez por apertura de la paleta. */
/** `null` mientras se leen (para mostrar la barra de carga y no un «sin comandos» falso). */
function useClaudeCommands(project: Project | undefined, isEnabled: boolean): ClaudeCommand[] | null {
  const [commands, setCommands] = useState<ClaudeCommand[] | null>(null);
  useEffect(() => {
    if (!project || !isEnabled) return;
    // Los comandos y skills de Claude no existen en Codex.
    if (agentOf(project) === "codex") return setCommands([]);
    let isCurrent = true;
    setCommands(null);
    claudeCommands(project.path)
      .then((found) => isCurrent && setCommands(found))
      .catch((e: unknown) => {
        console.warn("[palette] comandos", errorText(e));
        if (isCurrent) setCommands([]);
      });
    return () => {
      isCurrent = false;
    };
  }, [project, isEnabled]);
  return commands;
}

function useMemoryFiles(project: Project | undefined, isEnabled: boolean): MemoryFile[] | null {
  const [files, setFiles] = useState<MemoryFile[] | null>(null);
  useEffect(() => {
    if (!project || !isEnabled) return;
    let isCurrent = true;
    setFiles(null);
    claudeMemory(project.path)
      .then((found) => isCurrent && setFiles(found))
      .catch((e: unknown) => {
        console.warn("[palette] memoria", errorText(e));
        if (isCurrent) setFiles([]);
      });
    return () => {
      isCurrent = false;
    };
  }, [project, isEnabled]);
  return files;
}

const GROUP_LABEL: Record<string, string> = {
  proyecto: "Proyecto",
  global: "Global",
  reglas: "Regla",
  memoria: "Memoria",
};

function useTasks(project: Project | undefined, isEnabled: boolean): DetectedTask[] | null {
  const [tasks, setTasks] = useState<DetectedTask[] | null>(null);
  useEffect(() => {
    if (!isEnabled) return;
    if (!project) return setTasks([]);
    let isCurrent = true;
    setTasks(null);
    detectTasks(project.path)
      .then((found) => isCurrent && setTasks(found))
      .catch((e: unknown) => {
        console.warn("[palette] tareas", errorText(e));
        if (isCurrent) setTasks([]);
      });
    return () => {
      isCurrent = false;
    };
  }, [project, isEnabled]);
  return tasks;
}

const iconNode = (Icon: LucideIcon) => <Icon size={15} strokeWidth={1.75} aria-hidden />;

function buildActions(active: Project | undefined): Item[] {
  const s = useJig.getState();
  const actions: Array<Omit<Item, "section" | "haystack" | "leading"> & { icon: LucideIcon }> = [
    { id: "a:agents", label: "Ver en qué está cada agente", shortcut: "⌘⇧A", icon: Activity, run: () => s.openView("agents") },
    { id: "a:harness", label: "Tareas: agentes en segundo plano", shortcut: "⌘⇧H", icon: Workflow, run: () => s.openView("harness") },
    { id: "a:claude", label: "Uso de Claude: tokens, costo y skills", shortcut: "⌘⇧U", icon: Sparkles, run: () => s.openView("claude") },
    { id: "a:settings", label: "Abrir ajustes", shortcut: "⌘,", icon: Settings, run: () => s.openSettings() },
    { id: "a:profile", label: "Ver perfil", icon: User, run: () => s.openSettings("profile") },
    { id: "a:projects", label: "Administrar proyectos", icon: FolderGit2, run: () => s.openSettings("projects") },
    { id: "a:shortcuts", label: "Ver atajos de teclado", icon: Keyboard, run: () => s.openSettings("shortcuts") },
    {
      id: "a:memory",
      label: "Memoria y reglas de Claude",
      icon: BookOpenText,
      run: () => setTimeout(() => useJig.getState().openPalette("memory"), 0),
    },
    { id: "a:tasks", label: "Correr una tarea…", shortcut: "⌘⇧B", icon: Play, run: () => setTimeout(() => useJig.getState().openPalette("tasks"), 0) },
    {
      id: "a:sidebar",
      label: s.layout.isSidebarOpen ? "Ocultar barra lateral" : "Mostrar barra lateral",
      shortcut: "⌘B",
      icon: PanelLeft,
      run: () => s.setLayout({ isSidebarOpen: !s.layout.isSidebarOpen }),
    },
    {
      id: "a:code",
      label: s.layout.isCodeOpen ? "Ocultar panel de código" : "Mostrar panel de código",
      shortcut: "⌘J",
      icon: PanelRight,
      run: () => s.setLayout({ isCodeOpen: !s.layout.isCodeOpen }),
    },
    {
      id: "a:diff-layout",
      label: s.prefs.diffSideBySide ? "Ver diffs en una columna" : "Ver diffs lado a lado",
      icon: Columns2,
      run: () => s.setPrefs({ diffSideBySide: !s.prefs.diffSideBySide }),
    },
  ];
  const unsaved = Object.keys(useDrafts.getState().drafts).length;
  if (unsaved > 0) {
    actions.push(
      { id: "a:save-all", label: "Guardar todo", hint: `${unsaved} sin guardar`, icon: Save, run: () => void saveAllDrafts() },
      {
        id: "a:drafts",
        label: "Ver archivos sin guardar…",
        icon: FilePen,
        run: () => setTimeout(() => useJig.getState().openPalette("drafts"), 0),
      },
    );
  }
  const needy = nextNeedy(s.config?.projects.map((p) => p.name) ?? [], active?.name ?? null);
  if (needy) {
    actions.unshift({
      id: "a:next-needy",
      label: "Ir al próximo agente que te necesita",
      hint: needy,
      shortcut: "⌘⇧J",
      icon: BellRing,
      run: () => s.activate(needy),
    });
  }
  if (active) {
    actions.push({
      id: "a:worktree",
      label: "Nuevo agente en worktree…",
      icon: GitFork,
      run: () => setTimeout(() => useJig.getState().openPalette("worktree"), 0),
    });
    if (isJigWorktree(active)) {
      actions.push({
        id: "a:worktree-remove",
        label: `Quitar el worktree ${active.name}`,
        icon: GitFork,
        run: () => void removeWorktreeAgent(active),
      });
    }
    actions.push({
      id: "a:restart",
      label: `Relanzar las terminales de ${active.name}`,
      icon: RotateCw,
      run: () => s.restartProject(active.name),
    });
  }
  return actions.map(({ icon, ...a }) => ({
    ...a,
    section: "Acciones",
    haystack: a.label,
    leading: iconNode(icon),
    primaryLabel: "Ejecutar",
  }));
}

/** Cambios sin guardar de todos los proyectos, lo último editado arriba. */
function buildDrafts(projects: Project[], active: Project | undefined): Item[] {
  const paths = Object.keys(useDrafts.getState().drafts).reverse();
  if (paths.length === 0) return [];
  const files = paths.map((path): Item => {
    // El proyecto más específico: uno puede estar dentro de otro.
    const owner = projects
      .filter((p) => isInside(path, p.path))
      .sort((a, b) => b.path.length - a.path.length)[0];
    const where = owner ? [owner.name, dirname(relative(path, owner.path))].filter(Boolean).join(" · ") : dirname(path);
    return {
      id: `d:${path}`,
      section: "Sin guardar",
      label: basename(path),
      haystack: path,
      hint: where,
      leading: <FileIcon name={path} />,
      run: () => {
        // Fuera de los proyectos (memoria de Claude): se abre en el que estás.
        const project = owner ?? active;
        if (!project) return;
        const s = useJig.getState();
        s.activate(project.name);
        s.openTab(project.name, { path, mode: "edit" });
        s.setLayout({ isCodeOpen: true });
      },
      primaryLabel: "Abrir archivo",
      actions: fileActions(path),
    };
  });
  return [
    ...files,
    {
      id: "a:save-all",
      section: "Acciones",
      label: "Guardar todo",
      haystack: "Guardar todo",
      leading: iconNode(Save),
      run: () => void saveAllDrafts(),
      primaryLabel: "Guardar",
    },
  ];
}

/** En vivo aunque la lista ya esté armada: cada fila mira su propio agente. */
function PaletteState({ name }: { name: string }) {
  const state = useAgentState(name);
  const reason = useAgent((s) => s.reason[name]);
  if (state === "idle" || state === "closed" || state === "offline") return null;
  return (
    <span className={`palette-state is-${state}`}>
      <span className="truncate">{isBlocked(state) ? needText(reason) : STATE_LABEL[state]}</span>
      <StateGlyph state={state} />
    </span>
  );
}

export function CommandPalette() {
  const isOpen = useJig((s) => s.isPaletteOpen);
  return isOpen ? <PaletteDialog /> : null;
}

function PaletteDialog() {
  const config = useJig((s) => s.config);
  const mode = useJig((s) => s.paletteMode);
  const activeName = useJig((s) => s.activeProject);
  const close = useJig((s) => s.closePalette);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  // Se lee una vez por apertura: el orden no salta mientras tipeás.
  const [frecency] = useState(loadFrecency);
  const active = config?.projects.find((p) => p.name === activeName);
  const { files, error, isLoading } = useProjectFiles(active);
  // "/" al principio = modo comandos de Claude (como el prompt de Claude Code).
  const isCommandMode = mode === "all" && query.startsWith("/");
  const commands = useClaudeCommands(active, isCommandMode);
  const tasks = useTasks(active, mode === "tasks");
  const memory = useMemoryFiles(active, mode === "memory");
  // Al cerrar, el foco vuelve a donde estaba (ej. la terminal de Claude).
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => previous?.focus?.();
  }, []);

  const items = useMemo<Item[]>(() => {
    if (!config) return [];
    const s = useJig.getState();
    const projectItems: Item[] = orderedProjects(config).map((p, i) => ({
      id: `p:${p.name}`,
      section: "Proyectos",
      label: p.name,
      haystack: p.name,
      hint: p.group,
      shortcut: i < 9 ? `⌘${i + 1}` : undefined,
      leading: p.bot ? (
        <BotIcon iconKey={botIconKey(p)} size={15} />
      ) : (
        <span
          className="palette-dot"
          style={{ background: colorOf(p.color ?? config.groups.find((g) => g.name === p.group)?.color) }}
        />
      ),
      trailing: <PaletteState name={p.name} />,
      run: () => s.activate(p.name),
      primaryLabel: p.bot ? "Abrir bot" : "Abrir proyecto",
      actions: projectActions(p),
    }));
    const fileItems: Item[] = active
      ? files.map((rel) => ({
          id: `f:${rel}`,
          section: "Archivos",
          label: rel.slice(rel.lastIndexOf("/") + 1),
          haystack: rel,
          hint: rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : undefined,
          leading: <FileIcon name={rel} />,
          run: () => {
            s.openTab(active.name, { path: `${active.path}/${rel}`, mode: "edit" });
            s.setLayout({ isCodeOpen: true });
          },
          primaryLabel: "Abrir archivo",
          actions: fileActions(`${active.path}/${rel}`),
        }))
      : [];
    if (mode === "worktree") {
      return [];
    }
    if (mode === "memory") {
      const missingClaudeMd = memory?.find((f) => f.label.startsWith("CLAUDE.md del proyecto") && !f.exists);
      const create: Item[] =
        missingClaudeMd && active && agentOf(active) === "claude"
          ? [
              {
                id: "m:init",
                section: "Memoria y reglas",
                label: "Crear CLAUDE.md del proyecto con /init",
                haystack: "crear claude.md init",
                hint: "Claude lo arma mirando el repo",
                leading: <SquareSlash size={15} strokeWidth={1.75} aria-hidden />,
                run: () => void sendToClaude(active.path, "/init"),
              },
            ]
          : [];
      const existing: Item[] = (memory ?? [])
        .filter((f) => f.exists)
        .map((f) => ({
          id: `m:${f.path}`,
          section: "Memoria y reglas",
          label: f.label,
          haystack: `${f.group} ${f.label}`,
          // ~4 bytes por token: cuánto contexto ocupa cada archivo cuando se carga.
          hint: `${GROUP_LABEL[f.group] ?? f.group} · ~${Math.max(1, Math.round(f.bytes / 4)).toLocaleString("es-UY")} tokens`,
          leading: <FileIcon name={f.path} />,
          run: () => {
            if (!active) return;
            s.openTab(active.name, { path: f.path, mode: "edit" });
            s.setLayout({ isCodeOpen: true });
          },
        }));
      return [...create, ...existing];
    }
    if (mode === "tasks") {
      return (tasks ?? []).map((t) => ({
        id: `t:${t.cwd}:${t.command}`,
        section: "Tareas" as const,
        label: t.label,
        haystack: t.label,
        hint: t.command,
        leading: <Play size={14} strokeWidth={2} aria-hidden />,
        run: () => {
          if (active) s.runTask(active.name, { label: t.label, command: t.command, cwd: t.cwd });
        },
      }));
    }
    if (mode === "drafts") return buildDrafts(config.projects, active);
    if (mode === "files") return fileItems;
    return [...projectItems, ...buildActions(active), ...fileItems];
  }, [config, mode, active, files, tasks, memory]);

  const commandItems = useMemo<Item[]>(
    () =>
      active && commands
        ? commands.map((c) => ({
            id: `c:${c.name}`,
            section: "Comandos de Claude" as const,
            label: `/${c.name}`,
            haystack: `/${c.name}`,
            hint: `${c.source} · ${c.description}`,
            leading: <SquareSlash size={15} strokeWidth={1.75} aria-hidden />,
            run: () => {
              // Se escribe en el input de Claude sin Enter: el usuario completa los argumentos.
              if (!sendToClaude(active.path, `/${c.name} `)) {
                useJig.getState().activate(active.name);
              }
            },
          }))
        : [],
    [commands, active],
  );

  const results = useMemo(() => {
    if (mode === "worktree") {
      const branch = query.trim().replace(/\s+/g, "-");
      if (!branch || !active) return [];
      const item: Item = {
        id: "w:create",
        section: "Worktree",
        label: `Crear agente en la rama ${branch}`,
        haystack: branch,
        hint: `worktree aparte de ${active.name}: otro Claude en paralelo`,
        leading: <GitFork size={15} strokeWidth={1.75} aria-hidden />,
        run: () => void createWorktreeAgent(active, branch),
      };
      return [{ item, indices: [] as number[] }];
    }
    if (isCommandMode) {
      const q = query.slice(1).trim();
      const ranked = q
        ? fuzzyRank(commandItems, q, (i) => i.haystack, 60).map(({ item, match }) => ({ item, indices: match.indices }))
        : commandItems.slice(0, 60).map((item) => ({ item, indices: [] as number[] }));
      return ranked;
    }
    const q = query.trim();
    const now = Date.now();
    if (!q) {
      // Sin búsqueda: lo usado hace poco arriba, después proyectos y acciones (o archivos en ⌘P).
      const base = mode === "all" ? items.filter((i) => i.section !== "Archivos") : items.slice(0, RESULT_LIMIT);
      const recentIds = mode === "all" ? topIds(frecency, items.map((i) => i.id), now, RECENT_LIMIT) : [];
      const recents = recentIds.flatMap((id) => {
        const item = items.find((i) => i.id === id);
        return item ? [{ ...item, id: `${RECENT_PREFIX}${id}`, section: "Recientes" as const }] : [];
      });
      return [...recents, ...base.filter((i) => !recentIds.includes(i.id))].map((item) => ({
        item,
        indices: [] as number[],
      }));
    }
    // Frecency como desempate (Raycast): suma poco, así un match claramente mejor sigue primero.
    const ranked = fuzzyRank(items, q, (i) => i.haystack, RANK_POOL)
      .map((r) => ({ ...r, total: r.match.score + searchBonus(frecency, r.item.id, now) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, RESULT_LIMIT);
    // Agrupar por sección (en el orden de su mejor resultado) para no repetir encabezados.
    const sections = [...new Set(ranked.map((r) => r.item.section))];
    return sections.flatMap((section) =>
      ranked.filter((r) => r.item.section === section).map(({ item, match }) => ({ item, indices: match.indices })),
    );
  }, [items, query, mode, isCommandMode, commandItems, active, frecency]);

  useEffect(() => setSelected(0), [query, mode]);
  // Cambiar de ítem cierra su panel de acciones.
  useEffect(() => setIsActionsOpen(false), [selected, query, mode]);
  const current = results[selected]?.item;
  const hasActions = (current?.actions?.length ?? 0) > 0;
  // ⌘K llega por hotkeys.ts (captura global): acá se decide si abre o cierra el panel.
  const actionsToggle = useRef<() => boolean>(() => false);
  actionsToggle.current = () => {
    if (isActionsOpen) {
      closeActions();
      return true;
    }
    if (!hasActions) return false;
    setIsActionsOpen(true);
    return true;
  };
  useEffect(() => {
    setPaletteActionsHandler(() => actionsToggle.current());
    return () => setPaletteActionsHandler(null);
  }, []);

  function closeActions() {
    setIsActionsOpen(false);
    inputRef.current?.focus();
  }

  /** ⌘↵: la acción secundaria (la primera del panel), como en Raycast. */
  const runSecondary = (index: number) => {
    const secondary = results[index]?.item.actions?.[0];
    if (!secondary) return;
    close();
    secondary.run();
  };
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const runAt = (index: number) => {
    const entry = results[index];
    if (!entry) return;
    recordUse(entry.item.id.startsWith(RECENT_PREFIX) ? entry.item.id.slice(RECENT_PREFIX.length) : entry.item.id);
    close();
    entry.item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.metaKey) runSecondary(selected);
      else runAt(selected);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      // aria-modal: el foco no se escapa detrás del fondo.
      e.preventDefault();
    }
  };

  // Barra de carga mientras llega lo que este modo muestra (aunque ya haya resultados en caché).
  const isBusy =
    (mode === "files" || (mode === "all" && !isCommandMode)) && !!active && isLoading
      ? true
      : isCommandMode
        ? !!active && commands === null
        : mode === "tasks"
          ? tasks === null
          : mode === "memory" && !!active && memory === null;

  let lastSection = "";
  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div
        className={isActionsOpen ? "palette has-actions" : "palette"}
        role="dialog"
        aria-modal="true"
        aria-label="Buscar"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="palette-input">
          {mode === "files" ? (
            <FileSearch size={16} strokeWidth={1.75} aria-hidden />
          ) : mode === "tasks" ? (
            <Play size={16} strokeWidth={1.75} aria-hidden />
          ) : mode === "worktree" ? (
            <GitFork size={16} strokeWidth={1.75} aria-hidden />
          ) : mode === "drafts" ? (
            <FilePen size={16} strokeWidth={1.75} aria-hidden />
          ) : mode === "memory" ? (
            <BookOpenText size={16} strokeWidth={1.75} aria-hidden />
          ) : (
            <Search size={16} strokeWidth={1.75} aria-hidden />
          )}
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "files"
                ? `Buscar archivo en ${active?.name ?? "el proyecto"}`
                : mode === "tasks"
                ? `Correr una tarea de ${active?.name ?? "el proyecto"}`
                : mode === "memory"
                ? "CLAUDE.md, reglas y memoria que Claude lee en este proyecto"
                : mode === "drafts"
                ? "Archivos con cambios sin guardar"
                : mode === "worktree"
                ? "Nombre de la rama nueva (ej. fix/login)"
                : "Buscar proyectos, archivos o acciones — / para comandos de Claude"
            }
            aria-label="Buscar"
            aria-controls="palette-results"
            aria-activedescendant={results[selected] ? `palette-${selected}` : undefined}
            spellCheck={false}
          />
          <Kbd>esc</Kbd>
        </div>
        <LoadingBar isLoading={isBusy} label="Buscando" />
        <div className="palette-results" id="palette-results" role="listbox" ref={listRef}>
          {results.length === 0 && (
            <p className="palette-empty">
              {error
                ? `No pude listar los archivos: ${error}`
                : mode === "worktree"
                  ? "Escribí el nombre de la rama: se crea un worktree aparte con su propio Claude."
                : mode === "drafts"
                  ? query.trim()
                    ? "Nada coincide con tu búsqueda."
                    : "No hay cambios sin guardar."
                : mode === "tasks"
                  ? tasks === null
                    ? "Buscando tareas…"
                    : "No encontré tareas (package.json, Makefile, Cargo, go, justfile)."
                : isLoading
                  ? "Buscando archivos…"
                  : !active
                    ? "Elegí un proyecto primero."
                    : isCommandMode
                      ? commands === null
                        ? "Leyendo comandos…"
                        : agentOf(active) === "codex"
                          ? "Son comandos de Claude, y este proyecto está con Codex."
                          : "Sin comandos que coincidan."
                      : query.trim()
                      ? "Nada coincide con tu búsqueda."
                      : "Este proyecto no tiene archivos para mostrar."}
            </p>
          )}
          {results.map(({ item, indices }, index) => {
            const header = item.section !== lastSection ? item.section : null;
            lastSection = item.section;
            const labelOffset = item.haystack.length - item.label.length;
            return (
              <div key={item.id}>
                {header && <div className="palette-section">{header}</div>}
                <div
                  id={`palette-${index}`}
                  role="option"
                  aria-selected={index === selected}
                  data-index={index}
                  className={`palette-item ${index === selected ? "is-selected" : ""}`}
                  onMouseMove={() => index !== selected && setSelected(index)}
                  onClick={() => runAt(index)}
                >
                  <span className="palette-leading">{item.leading}</span>
                  <span className="palette-label truncate">
                    <Highlight text={item.label} indices={indices} offset={labelOffset} />
                  </span>
                  {item.hint && <span className="palette-hint truncate">{item.hint}</span>}
                  {item.trailing}
                  {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
                  {index === selected && !item.shortcut && (
                    <CornerDownLeft size={13} strokeWidth={1.75} className="palette-enter" aria-hidden />
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <PaletteFooter item={current} hasActions={hasActions} />
        {isActionsOpen && current?.actions && (
          <ActionPanel
            title={current.label}
            actions={current.actions}
            onBack={closeActions}
            onDone={close}
          />
        )}
      </div>
    </div>
  );
}

/** Pie de la paleta (Raycast): qué hace ↵, la secundaria con ⌘↵ y las acciones con ⌘K. */
function PaletteFooter({ item, hasActions }: { item: Item | undefined; hasActions: boolean }) {
  if (!item) return <div className="palette-footer" />;
  const secondary = item.actions?.[0];
  return (
    <div className="palette-footer">
      <span className="palette-footer-hint truncate">{item.section === "Recientes" ? "Usado hace poco" : item.section}</span>
      <span className="palette-footer-keys">
        <span>
          {item.primaryLabel ?? "Abrir"} <Kbd>↵</Kbd>
        </span>
        {secondary && (
          <span>
            {secondary.label} <Kbd>⌘↵</Kbd>
          </span>
        )}
        {hasActions && (
          <span>
            Acciones <Kbd>⌘K</Kbd>
          </span>
        )}
      </span>
    </div>
  );
}
