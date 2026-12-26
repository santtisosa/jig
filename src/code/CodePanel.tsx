import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Crosshair, RefreshCw } from "lucide-react";

import { useAgent } from "../agent";

import type { Project } from "../api";
import { useGit, workRepos } from "../gitStore";
import { totals } from "../lib/gitStatus";
import { isInside } from "../lib/paths";
import { clamp, LIMITS, tabsOf, useJig } from "../store";
import { IconButton, Splitter } from "../ui/primitives";
import { ChangesView } from "./ChangesView";
import { TurnView } from "./TurnView";
import { EditorArea } from "./EditorArea";
import { FileTree } from "./FileTree";
import { SearchView } from "./SearchView";
import { ProjectView } from "./project/ProjectView";
import { portsOf, usePorts } from "../ports";
import "./code.css";

function ViewSwitch({ project }: { project: Project }) {
  const view = useJig((s) => s.codeView);
  const setView = useJig((s) => s.setCodeView);
  const count = useGit((s) => totals(workRepos(s.byProject[project.name])).files);
  return (
    <div className="segmented is-large" role="tablist" aria-label="Vista">
      <button
        type="button"
        role="tab"
        aria-selected={view === "changes"}
        className={view === "changes" ? "is-on" : ""}
        onClick={() => setView("changes")}
      >
        Cambios
        {count > 0 && <span className="seg-count tabular">{count}</span>}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "files"}
        className={view === "files" ? "is-on" : ""}
        onClick={() => setView("files")}
      >
        Archivos
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "search"}
        className={view === "search" ? "is-on" : ""}
        onClick={() => setView("search")}
        title="Buscar en el proyecto  ⌘⇧F"
      >
        Buscar
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "project"}
        className={view === "project" ? "is-on" : ""}
        onClick={() => setView("project")}
        title="Servidores, CI, issues, deploys y dependencias"
      >
        Proyecto
        <ProjectAlert project={project} />
      </button>
    </div>
  );
}

/** Punto en la pestaña Proyecto cuando hay un dev server corriendo. */
function ProjectAlert({ project }: { project: Project }) {
  const all = usePorts((s) => s.all);
  if (portsOf(all, project.path).length === 0) return null;
  return (
    <span className="seg-live" aria-label="Hay un servidor local corriendo" />
  );
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/**
 * Seguir al agente: cada archivo que Claude edita (en el proyecto o en un repo seguido) se abre
 * en el editor mostrando el diff, sin robar el foco de la terminal.
 */
function useFollowAgent(project: Project): void {
  const isOn = useJig((s) => s.prefs.followAgent);
  const activity = useAgent((s) => s.activity[project.name]);
  const followed = useGit((s) => s.byProject[project.name]?.followed?.repos);
  const openTab = useJig((s) => s.openTab);
  /** Lo último que editó y todavía no se abrió: en un repo nuevo hay que esperar a que se habilite. */
  const pending = useRef<{ project: string; path: string } | null>(null);
  useEffect(() => {
    if (!isOn || !activity || !EDIT_TOOLS.has(activity.tool) || !activity.target) return;
    pending.current = { project: project.name, path: activity.target };
  }, [isOn, activity, project.name]);
  useEffect(() => {
    const edit = pending.current;
    if (!isOn || edit?.project !== project.name) return;
    // Afuera, solo donde ya se sabe que trabaja: el resto no se puede abrir.
    if (![project.path, ...(followed ?? []).map((r) => r.root)].some((root) => isInside(edit.path, root))) return;
    pending.current = null;
    openTab(project.name, { path: edit.path, mode: "diff" });
  }, [isOn, activity, followed, project.name, project.path, openTab]);
}

/** Cambios: lo sin commitear, o solo lo que hizo Claude en el último turno. */
function ChangesPanel({ project }: { project: Project }) {
  const [scope, setScope] = useState<"uncommitted" | "turn">("uncommitted");
  return (
    <div className="changes-panel">
      <div className="segmented changes-scope" role="radiogroup" aria-label="Qué cambios">
        <button type="button" role="radio" aria-checked={scope === "uncommitted"} className={scope === "uncommitted" ? "is-on" : ""} onClick={() => setScope("uncommitted")}>
          Sin commitear
        </button>
        <button type="button" role="radio" aria-checked={scope === "turn"} className={scope === "turn" ? "is-on" : ""} onClick={() => setScope("turn")} title="Lo que cambió desde antes de tu último mensaje a Claude">
          Último turno
        </button>
      </div>
      {scope === "uncommitted" ? <ChangesView project={project} /> : <TurnView project={project} />}
    </div>
  );
}

/** Panel derecho: lista (Cambios / Archivos) arriba y editor con pestañas abajo. */
export function CodePanel({
  project,
  width,
}: {
  project: Project;
  width: number;
}) {
  const view = useJig((s) => s.codeView);
  const isFollowing = useJig((s) => s.prefs.followAgent);
  const setPrefs = useJig((s) => s.setPrefs);
  useFollowAgent(project);
  const listRatio = useJig((s) => s.layout.listRatio);
  // Sin archivo abierto no hay botón para desplegarla: la lista se muestra siempre.
  const isListHidden = useJig((s) => s.layout.isListCollapsed && tabsOf(s, project.name).active !== null);
  const setLayout = useJig((s) => s.setLayout);
  const refresh = useGit((s) => s.refresh);
  const panelRef = useRef<HTMLElement>(null);
  const dragStart = useRef(listRatio);

  return (
    <aside
      ref={panelRef}
      className="code-panel"
      style={{ width }}
      aria-label="Código"
    >
      <header className="code-header">
        <ViewSwitch project={project} />
        <IconButton
          icon={Crosshair}
          label={isFollowing ? "Dejar de seguir al agente" : "Seguir al agente: abrir cada archivo que Claude edita"}
          size={14}
          isActive={isFollowing}
          onClick={() => setPrefs({ followAgent: !isFollowing })}
        />
        <IconButton
          icon={RefreshCw}
          label="Actualizar cambios"
          size={14}
          onClick={() => refresh(project)}
        />
      </header>
      {view === "project" ? (
        // El tablero usa todo el alto: no hay editor abajo.
        <ProjectView project={project} />
      ) : (
        <>
          {!isListHidden && (
            <>
              <div
                className="code-list"
                style={{ "--list-h": `${listRatio * 100}%` } as CSSProperties}
              >
                {view === "changes" && <ChangesPanel project={project} />}
                {view === "files" && <FileTree project={project} />}
                {view === "search" && <SearchView project={project} />}
              </div>
              <Splitter
                orientation="horizontal"
                label="Alto de la lista"
                onDragStart={() => (dragStart.current = listRatio)}
                onDrag={(delta) => {
                  const height = panelRef.current?.clientHeight ?? 1;
                  setLayout({
                    listRatio: clamp(
                      dragStart.current + delta / height,
                      LIMITS.listRatio,
                    ),
                  });
                }}
              />
            </>
          )}
          <EditorArea project={project} />
        </>
      )}
    </aside>
  );
}
