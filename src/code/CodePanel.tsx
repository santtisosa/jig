import { useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import type { Project } from "../api";
import { useGit } from "../gitStore";
import { totals } from "../lib/gitStatus";
import { clamp, LIMITS, useJig } from "../store";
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
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const count = repos ? totals(repos).files : 0;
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
  const listRatio = useJig((s) => s.layout.listRatio);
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
          <div
            className="code-list"
            style={{ flexBasis: `${listRatio * 100}%` }}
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
          <EditorArea project={project} />
        </>
      )}
    </aside>
  );
}
