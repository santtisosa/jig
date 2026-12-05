import { useEffect, useRef, useState } from "react";
import { CaseSensitive, Search, TextSearch } from "lucide-react";

import { errorText, searchText, type FileMatches, type Project } from "../api";
import { FileIcon } from "../lib/fileIcons";
import { basename, dirname } from "../lib/paths";
import { useJig } from "../store";
import { EmptyState } from "../ui/primitives";

/** Espera entre teclas antes de buscar: una búsqueda por palabra, no por letra. */
const DEBOUNCE_MS = 250;

function MatchLine({ text, column, length }: { text: string; column: number; length: number }) {
  return (
    <span className="match-text mono">
      {text.slice(0, column).trimStart()}
      <mark className="hl">{text.slice(column, column + length)}</mark>
      {text.slice(column + length)}
    </span>
  );
}

function FileGroup({ project, file, queryLength }: { project: Project; file: FileMatches; queryLength: number }) {
  const openTab = useJig((s) => s.openTab);
  const [isOpen, setIsOpen] = useState(true);
  return (
    <section className="search-file">
      <button type="button" className="row search-file-head" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <FileIcon name={file.rel} />
        <span className="file-name">{basename(file.rel)}</span>
        <span className="file-dir truncate">{dirname(file.rel)}</span>
        <span className="repo-count tabular">{file.matches.length}</span>
      </button>
      {isOpen &&
        file.matches.map((m) => (
          <button
            key={m.line}
            type="button"
            className="row search-match"
            onClick={() => openTab(project.name, { path: file.path, mode: "edit", line: m.line })}
            title={`Línea ${m.line}`}
          >
            <span className="match-line tabular">{m.line}</span>
            <MatchLine text={m.text} column={m.column} length={queryLength} />
          </button>
        ))}
    </section>
  );
}

/** Buscar texto en todo el proyecto (⌘⇧F). */
export function SearchView({ project }: { project: Project }) {
  const [query, setQuery] = useState("");
  const [isCaseSensitive, setIsCaseSensitive] = useState(false);
  const [result, setResult] = useState<{ files: FileMatches[]; isTruncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchSeq = useJig((s) => s.searchSeq);

  // ⌘⇧F otra vez con la vista abierta: foco y texto seleccionado.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [searchSeq]);

  useEffect(() => {
    if (!query.trim()) {
      setResult(null);
      return;
    }
    let isCurrent = true;
    setIsSearching(true);
    const timer = setTimeout(() => {
      searchText(project.path, query, isCaseSensitive)
        .then((r) => {
          if (!isCurrent) return;
          setResult({ files: r.files, isTruncated: r.is_truncated });
          setError(null);
        })
        .catch((e: unknown) => isCurrent && setError(errorText(e)))
        .finally(() => isCurrent && setIsSearching(false));
    }, DEBOUNCE_MS);
    // Una respuesta vieja nunca pisa a la nueva.
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [query, isCaseSensitive, project.path]);

  const total = result?.files.reduce((n, f) => n + f.matches.length, 0) ?? 0;
  return (
    <div className="file-tree">
      <div className="tree-toolbar">
        <label className="filter-box">
          <Search size={13} strokeWidth={1.75} aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar en el proyecto"
            aria-label="Buscar en el proyecto"
            spellCheck={false}
          />
        </label>
        <button
          type="button"
          className={`icon-btn ${isCaseSensitive ? "is-active" : ""}`}
          aria-pressed={isCaseSensitive}
          aria-label="Distinguir mayúsculas"
          title="Distinguir mayúsculas"
          onClick={() => setIsCaseSensitive(!isCaseSensitive)}
        >
          <CaseSensitive size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {result && (
        <p className="search-summary" aria-live="polite">
          {total === 0
            ? "Sin resultados"
            : `${total}${result.isTruncated ? "+" : ""} ${total === 1 ? "resultado" : "resultados"} en ${result.files.length} ${result.files.length === 1 ? "archivo" : "archivos"}`}
          {isSearching && " · buscando…"}
        </p>
      )}
      <div className="tree-scroll">
        {error && <p className="tree-note is-error">{error}</p>}
        {!query.trim() && (
          <EmptyState icon={TextSearch} title="Buscá en todo el proyecto">
            Respeta tu .gitignore. Clic en un resultado abre el archivo en esa línea.
          </EmptyState>
        )}
        {result?.files.map((f) => (
          <FileGroup key={f.path} project={project} file={f} queryLength={query.length} />
        ))}
      </div>
    </div>
  );
}
