import { useRef } from "react";
import { RefreshCw } from "lucide-react";

import type { Project } from "../api";
import { useGit } from "../gitStore";
import { totals } from "../lib/gitStatus";
import { clamp, LIMITS, useJig } from "../store";
import { IconButton, Splitter } from "../ui/primitives";
import { ChangesView } from "./ChangesView";
import { EditorArea } from "./EditorArea";
import { FileTree } from "./FileTree";
import { SearchView } from "./SearchView";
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
    </div>
  );
}

/** Panel derecho: lista (Cambios / Archivos) arriba y editor con pestañas abajo. */
export function CodePanel({ project, width }: { project: Project; width: number }) {
  const view = useJig((s) => s.codeView);
  const listRatio = useJig((s) => s.layout.listRatio);
  const setLayout = useJig((s) => s.setLayout);
  const refresh = useGit((s) => s.refresh);
  const panelRef = useRef<HTMLElement>(null);
  const dragStart = useRef(listRatio);

  return (
    <aside ref={panelRef} className="code-panel" style={{ width }} aria-label="Código">
      <header className="code-header">
        <ViewSwitch project={project} />
        <IconButton icon={RefreshCw} label="Actualizar cambios" size={14} onClick={() => refresh(project)} />
      </header>
      <div className="code-list" style={{ flexBasis: `${listRatio * 100}%` }}>
        {view === "changes" && <ChangesView project={project} />}
        {view === "files" && <FileTree project={project} />}
        {view === "search" && <SearchView project={project} />}
      </div>
      <Splitter
        orientation="horizontal"
        label="Alto de la lista"
        onDragStart={() => (dragStart.current = listRatio)}
        onDrag={(delta) => {
          const height = panelRef.current?.clientHeight ?? 1;
          setLayout({ listRatio: clamp(dragStart.current + delta / height, LIMITS.listRatio) });
        }}
      />
      <EditorArea project={project} />
    </aside>
  );
}
