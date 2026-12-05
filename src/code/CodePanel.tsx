import { useState } from "react";

import type { Project } from "../api";
import { useJig } from "../store";
import { ChangesList } from "./ChangesList";
import { DiffView } from "./DiffView";
import { FileEditor } from "./FileEditor";
import { FileTree } from "./FileTree";

function relative(path: string, root: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/** Panel derecho: Cambios / Archivos arriba, diff o editor abajo. */
export function CodePanel({ project }: { project: Project }) {
  const view = useJig((s) => s.view);
  const setView = useJig((s) => s.setView);
  const file = useJig((s) => s.openFiles[project.name]);
  const openFile = useJig((s) => s.openFile);
  const [isDirty, setIsDirty] = useState(false);

  return (
    <section className="code">
      <header className="code-tabs">
        <button className={view === "changes" ? "on" : ""} onClick={() => setView("changes")}>
          CAMBIOS
        </button>
        <button className={view === "files" ? "on" : ""} onClick={() => setView("files")}>
          ARCHIVOS
        </button>
      </header>
      <div className="code-list">
        {view === "changes" ? <ChangesList project={project} /> : <FileTree project={project} />}
      </div>
      {file ? (
        <div className="code-editor">
          <header className="editor-header">
            <span className="editor-path">
              {isDirty && file.mode === "edit" ? "● " : ""}
              {relative(file.path, project.path)}
            </span>
            <button
              onClick={() =>
                openFile(project.name, { ...file, mode: file.mode === "diff" ? "edit" : "diff" })
              }
            >
              {file.mode === "diff" ? "editar" : "ver diff"}
            </button>
            <button onClick={() => openFile(project.name, null)}>×</button>
          </header>
          {file.mode === "diff" ? (
            <DiffView key={file.path} path={file.path} />
          ) : (
            // key: un archivo nuevo = editor nuevo; si no, el estado del anterior
            // (buffer, borrador) se mezclaría con el del nuevo.
            <FileEditor key={file.path} path={file.path} onDirtyChange={setIsDirty} />
          )}
        </div>
      ) : (
        <p className="muted code-empty">elegí un archivo</p>
      )}
    </section>
  );
}
