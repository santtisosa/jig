import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ChevronsDownUp, FilePlus, FolderX, Search, X } from "lucide-react";

import { errorText, listDir, listFiles, type DirEntry, type Project } from "../api";
import { useGit } from "../gitStore";
import { FileIcon, FolderIcon } from "../lib/fileIcons";
import { fuzzyRank } from "../lib/fuzzy";
import { buildStatusIndex, type StatusIndex } from "../lib/gitStatus";
import { dirname, isInside } from "../lib/paths";
import { tabsOf, touches, useJig } from "../store";
import { EmptyState, Highlight, IconButton, StatusLetter } from "../ui/primitives";
import { FileMenu, type FileMenuMode, type FileMenuState } from "./FileMenu";
import { useFsChange } from "./useFsChange";

const INDENT = 12;
const BASE_PAD = 8;
/** Con el teclado, el menú sale debajo de la fila, corrido hasta el nombre. */
const MENU_INDENT = 24;

interface TreeContext {
  project: Project;
  index: StatusIndex;
  repoRoots: Set<string>;
  expanded: Set<string>;
  activePath: string | null;
}

function DirChildren({ ctx, path, depth }: { ctx: TreeContext; path: string; depth: number }) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    listDir(path)
      .then((e) => {
        setEntries(e);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [path]);

  useEffect(load, [load]);
  // Se relista solo si cambió algo directamente adentro (crear, borrar, renombrar).
  useFsChange((paths) => {
    if (paths.some((p) => dirname(p) === path)) load();
  });

  const pad = BASE_PAD + depth * INDENT;
  if (error) return <p className="tree-note is-error" style={{ paddingLeft: pad + 20 }}>{error}</p>;
  if (!entries) return null;
  if (entries.length === 0) {
    return depth > 0 ? (
      <p className="tree-note" style={{ paddingLeft: pad + 20 }}>Carpeta vacía</p>
    ) : (
      <EmptyState icon={FolderX} title="La carpeta está vacía" />
    );
  }
  const guide = { "--guide-x": `${pad - INDENT + 6}px` } as React.CSSProperties;
  return (
    <div className={depth > 0 ? "tree-children has-guide" : "tree-children"} style={guide}>
      {entries.map((entry) => (
        <TreeNode key={entry.path} ctx={ctx} entry={entry} depth={depth} />
      ))}
    </div>
  );
}

function TreeNode({ ctx, entry, depth }: { ctx: TreeContext; entry: DirEntry; depth: number }) {
  const toggleDir = useJig((s) => s.toggleDir);
  const openTab = useJig((s) => s.openTab);
  const isOpen = entry.is_dir && ctx.expanded.has(entry.path);
  const isSelected = ctx.activePath === entry.path;
  const fileKind = ctx.index.files.get(entry.path);
  const dirInfo = entry.is_dir ? ctx.index.dirs.get(entry.path) : undefined;
  const kind = fileKind ?? dirInfo?.kind;

  const onClick = () =>
    entry.is_dir
      ? toggleDir(ctx.project.name, entry.path)
      : openTab(ctx.project.name, { path: entry.path, mode: fileKind ? "diff" : "edit" });

  return (
    <>
      <button
        type="button"
        className={`row tree-row ${isSelected ? "is-selected" : ""}`}
        style={{ paddingLeft: BASE_PAD + depth * INDENT }}
        onClick={onClick}
        onDoubleClick={() => !entry.is_dir && openTab(ctx.project.name, { path: entry.path, mode: "edit" })}
        data-path={entry.path}
        aria-expanded={entry.is_dir ? isOpen : undefined}
        title={entry.path}
      >
        <span className="tree-twisty" aria-hidden>
          {entry.is_dir && (
            <ChevronRight size={13} strokeWidth={2} className={`chevron ${isOpen ? "is-open" : ""}`} />
          )}
        </span>
        {entry.is_dir ? (
          <FolderIcon name={entry.name} isOpen={isOpen} isRepo={ctx.repoRoots.has(entry.path)} />
        ) : (
          <FileIcon name={entry.name} />
        )}
        <span className={`tree-name truncate ${kind ? `st-${kind}` : ""}`}>{entry.name}</span>
        {fileKind && <StatusLetter kind={fileKind} />}
        {dirInfo && (
          <span className={`dir-dot st-${dirInfo.kind}`} title={`${dirInfo.count} cambios adentro`} aria-label={`${dirInfo.count} cambios adentro`} />
        )}
      </button>
      {isOpen && <DirChildren ctx={ctx} path={entry.path} depth={depth + 1} />}
    </>
  );
}

function FilterResults({ project, query }: { project: Project; query: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openTab = useJig((s) => s.openTab);
  const load = useCallback(() => {
    listFiles(project.path)
      .then((list) => {
        setFiles(list);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [project.path]);
  useEffect(load, [load]);
  // Con el filtro abierto, un archivo creado o borrado (por Claude, por git) entra o sale de la lista.
  useFsChange((paths) => {
    if (touches(paths, project.path)) load();
  });
  const ranked = useMemo(() => (files ? fuzzyRank(files, query, (f) => f, 80) : []), [files, query]);

  if (error) return <p className="tree-note is-error">{error}</p>;
  if (!files) return null;
  if (ranked.length === 0) {
    return (
      <EmptyState icon={Search} title="Nada coincide">
        Probá con otra parte del nombre o de la ruta.
      </EmptyState>
    );
  }
  return (
    <div>
      {ranked.map(({ item, match }) => {
        const nameStart = item.lastIndexOf("/") + 1;
        return (
          <button
            key={item}
            type="button"
            className="row tree-row"
            style={{ paddingLeft: BASE_PAD + 6 }}
            onClick={() => openTab(project.name, { path: `${project.path}/${item}`, mode: "edit" })}
            data-path={`${project.path}/${item}`}
            title={item}
          >
            <FileIcon name={item} />
            <span className="tree-name truncate">
              <Highlight text={item.slice(nameStart)} indices={match.indices} offset={nameStart} />
            </span>
            <span className="file-dir truncate">{item.slice(0, Math.max(0, nameStart - 1))}</span>
          </button>
        );
      })}
    </div>
  );
}

function ProjectRoot({ ctx }: { ctx: TreeContext }) {
  const [isMissing, setIsMissing] = useState(false);
  useEffect(() => {
    listDir(ctx.project.path).then(
      () => setIsMissing(false),
      () => setIsMissing(true),
    );
  }, [ctx.project.path]);
  if (isMissing) {
    return (
      <EmptyState icon={FolderX} title="No encuentro la carpeta" tone="error">
        {ctx.project.path} no existe o Jig no tiene permiso para leerla. Revisala en Ajustes → Proyectos.
      </EmptyState>
    );
  }
  return <DirChildren ctx={ctx} path={ctx.project.path} depth={0} />;
}

export function FileTree({ project }: { project: Project }) {
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const expandedList = useJig((s) => s.expandedDirs[project.name]);
  const activePath = useJig((s) => tabsOf(s, project.name).active);
  const toggleDir = useJig((s) => s.toggleDir);
  const [query, setQuery] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<FileMenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  /** Abre el menú sobre la fila del evento; fuera de una fila, sobre la raíz del proyecto. */
  const openMenu = (target: EventTarget, mode: FileMenuMode, at: { x: number; y: number }) => {
    const row = (target as Element).closest<HTMLElement>("[data-path]");
    setMenu({
      ...at,
      mode,
      path: row?.dataset.path ?? project.path,
      // Solo las carpetas se expanden.
      isDir: !row || row.hasAttribute("aria-expanded"),
    });
  };
  // Para quien recorre el árbol con Tab. No se anuncian: en WebKit un clic no enfoca la fila, y
  // enfocarla a mano le sacaría a la terminal lo que escribas después (ver keyFallback.ts).
  const onTreeKey = (e: React.KeyboardEvent) => {
    const mode = e.key === "F2" ? "rename" : e.key === "Backspace" && e.metaKey ? "trash" : null;
    const row = (e.target as Element).closest("[data-path]");
    if (!mode || !row) return;
    e.preventDefault();
    const box = row.getBoundingClientRect();
    openMenu(row, mode, { x: box.left + MENU_INDENT, y: box.bottom });
  };

  const ctx = useMemo<TreeContext>(
    () => ({
      project,
      index: buildStatusIndex(repos ?? [], project.path),
      repoRoots: new Set((repos ?? []).map((r) => r.root)),
      expanded: new Set(expandedList ?? []),
      activePath,
    }),
    [project, repos, expandedList, activePath],
  );

  // Revelar el archivo activo: abrir sus carpetas y traerlo a la vista.
  useEffect(() => {
    if (!activePath || !isInside(activePath, project.path)) return;
    for (let dir = dirname(activePath); dir.length > project.path.length; dir = dirname(dir)) {
      toggleDir(project.name, dir, true);
    }
    const timer = setTimeout(() => {
      const row = scrollRef.current?.querySelector(`[data-path="${CSS.escape(activePath)}"]`);
      row?.scrollIntoView({ block: "nearest" });
    }, 80);
    return () => clearTimeout(timer);
  }, [activePath, project.name, project.path, toggleDir]);

  return (
    <div className="file-tree">
      <div className="tree-toolbar">
        <label className="filter-box">
          <Search size={13} strokeWidth={1.75} aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Filtrar archivos"
            aria-label="Filtrar archivos"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="filter-clear" aria-label="Limpiar filtro" onClick={() => setQuery("")}>
              <X size={12} strokeWidth={2} aria-hidden />
            </button>
          )}
        </label>
        <IconButton
          icon={FilePlus}
          label="Nuevo archivo"
          size={14}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.bottom + 4, path: project.path, isDir: true, mode: "new-file" });
          }}
        />
        <IconButton
          icon={ChevronsDownUp}
          label="Contraer todas las carpetas"
          size={14}
          onClick={() => useJig.setState((s) => ({ expandedDirs: { ...s.expandedDirs, [project.name]: [] } }))}
        />
      </div>
      <div
        ref={scrollRef}
        className="tree-scroll"
        onKeyDown={onTreeKey}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.target, "menu", { x: e.clientX, y: e.clientY });
        }}
      >
        {query.trim() ? <FilterResults project={project} query={query} /> : <ProjectRoot ctx={ctx} />}
      </div>
      {/* key: otro clic derecho con el menú abierto arranca uno nuevo. */}
      {menu && <FileMenu key={`${menu.path}:${menu.x}:${menu.y}`} project={project} menu={menu} onClose={closeMenu} />}
    </div>
  );
}
