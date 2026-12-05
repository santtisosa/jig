import { useEffect, useRef, useState } from "react";
import type { SearchAddon } from "@xterm/addon-search";
import { ChevronDown, ChevronUp, X } from "lucide-react";

/** Resaltado de coincidencias con los colores del tema (requiere allowProposedApi). */
const DECORATIONS = {
  matchBackground: "#36285C",
  matchBorder: "#00000000",
  matchOverviewRuler: "#B4A1FC",
  activeMatchBackground: "#7C49E3",
  activeMatchBorder: "#00000000",
  activeMatchColorOverviewRuler: "#B4A1FC",
};

interface TerminalSearchProps {
  search: SearchAddon;
  onClose: () => void;
  /** Sube con cada ⌘F: vuelve a enfocar y seleccionar el texto. */
  focusSeq: number;
}

/** Barra de búsqueda flotante sobre la terminal (⌘F). Enter = siguiente, ⇧Enter = anterior. */
export function TerminalSearch({ search, onClose, focusSeq }: TerminalSearchProps) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  useEffect(() => {
    const sub = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResult({ index: resultIndex, count: resultCount }),
    );
    return () => {
      sub.dispose();
      search.clearDecorations();
    };
  }, [search]);

  /** `isIncremental`: al tipear se refina la coincidencia actual en vez de saltar a la próxima. */
  const find = (direction: "next" | "previous", text = query, isIncremental = false) => {
    if (!text) {
      search.clearDecorations();
      setResult(null);
      return;
    }
    const options = { caseSensitive: false, decorations: DECORATIONS, incremental: isIncremental };
    if (direction === "next") search.findNext(text, options);
    else search.findPrevious(text, options);
  };

  return (
    <div className="term-search" role="search">
      <input
        ref={inputRef}
        value={query}
        placeholder="Buscar en la terminal"
        aria-label="Buscar en la terminal"
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          find("next", e.target.value, true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") find(e.shiftKey ? "previous" : "next");
          if (e.key === "Escape") onClose();
        }}
      />
      <span className="term-search-count tabular" aria-live="polite">
        {query && result ? (result.count === 0 ? "Sin resultados" : `${result.index + 1} de ${result.count}`) : ""}
      </span>
      <button type="button" className="icon-btn" aria-label="Anterior" onClick={() => find("previous")}>
        <ChevronUp size={14} strokeWidth={2} aria-hidden />
      </button>
      <button type="button" className="icon-btn" aria-label="Siguiente" onClick={() => find("next")}>
        <ChevronDown size={14} strokeWidth={2} aria-hidden />
      </button>
      <button type="button" className="icon-btn" aria-label="Cerrar búsqueda" onClick={onClose}>
        <X size={14} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}
