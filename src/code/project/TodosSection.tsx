import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import { errorText, searchText, type FileMatches, type Project } from "../../api";
import { useJig } from "../../store";
import { Note, Section } from "./shared";

/** Marca del flujo SDD: lógica de negocio que escribe la persona, no el agente. */
const MARKER = "TODO(human)";

/** Los TODO(human) del proyecto: lo que te toca escribir a vos. Clic = abrir en esa línea. */
export function TodosSection({ project }: { project: Project }) {
  const openTab = useJig((s) => s.openTab);
  const setCodeView = useJig((s) => s.setCodeView);
  const [files, setFiles] = useState<FileMatches[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    searchText(project.path, MARKER, true)
      .then((r) => {
        setFiles(r.files);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [project.path]);

  useEffect(() => {
    setFiles(null);
    load();
  }, [load]);

  const total = files?.reduce((n, f) => n + f.matches.length, 0) ?? 0;
  const open = (path: string, line: number) => {
    openTab(project.name, { path, mode: "edit", line });
    setCodeView("files");
  };

  return (
    <Section
      key={files ? "listo" : "cargando"}
      title="Te toca a vos"
      badge={total > 0 ? <span className="pv-badge is-warn tabular">{total}</span> : null}
      isInitiallyOpen={total > 0}
      actions={
        <button type="button" className="icon-btn" aria-label="Buscar de nuevo" title="Buscar de nuevo" onClick={load}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
        </button>
      }
    >
      {error && <Note tone="error">{error}</Note>}
      {!files && !error && <Note>Buscando {MARKER}…</Note>}
      {files?.length === 0 && <Note>No hay {MARKER} pendientes en este proyecto.</Note>}
      {files?.map((f) =>
        f.matches.map((m) => (
          <button key={`${f.path}:${m.line}`} type="button" className="todo-row" onClick={() => open(f.path, m.line)} title={`${f.rel}:${m.line}`}>
            <span className="todo-text truncate">{m.text.trim().replace(/^.*?TODO\(human\):?\s*/, "") || m.text.trim()}</span>
            <span className="pv-sub mono truncate">
              {f.rel}:{m.line}
            </span>
          </button>
        )),
      )}
    </Section>
  );
}
