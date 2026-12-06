import { useEffect, useMemo, useRef, useState } from "react";
import { Cloud, GitBranch, GitBranchPlus } from "lucide-react";

import { errorText, gitBranches, gitSwitch, type BranchInfo, type Project } from "../api";
import { useGit } from "../gitStore";
import { fuzzyRank } from "../lib/fuzzy";
import { Highlight } from "../ui/primitives";
import { toast } from "../ui/toast";
import "./branch-picker.css";

interface BranchPickerProps {
  project: Project;
  repoRoot: string;
  onClose: () => void;
}

type Option = { kind: "branch"; branch: BranchInfo; indices: number[] } | { kind: "create"; name: string };

/** Ramas locales y remotas recientes, con búsqueda; Enter cambia, o crea si no existe. */
export function BranchPicker({ project, repoRoot, onClose }: BranchPickerProps) {
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [isBusy, setIsBusy] = useState(false);
  const refresh = useGit((s) => s.refresh);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    gitBranches(repoRoot)
      .then(setBranches)
      .catch((e: unknown) => {
        toast.error("No pude listar las ramas", errorText(e));
        onClose();
      });
  }, [repoRoot, onClose]);

  // Clic afuera cierra.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      // El botón que abre el popover lo maneja él mismo (si no, cierra y reabre).
      if (target.closest?.(".branch-anchor, .timeline-anchor")) return;
      if (rootRef.current && !rootRef.current.contains(target)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const options = useMemo<Option[]>(() => {
    if (!branches) return [];
    // Una remota que ya tiene su local no se repite.
    const locals = new Set(branches.filter((b) => !b.is_remote).map((b) => b.name));
    const visible = branches.filter((b) => !b.is_remote || !locals.has(b.name.replace(/^[^/]+\//, "")));
    const q = query.trim();
    const ranked: Option[] = q
      ? fuzzyRank(visible, q, (b) => b.name, 40).map(({ item, match }) => ({ kind: "branch", branch: item, indices: match.indices }))
      : visible.slice(0, 40).map((b) => ({ kind: "branch", branch: b, indices: [] }));
    const name = q.replace(/\s+/g, "-");
    const exists = branches.some((b) => b.name === name || (b.is_remote && b.name.replace(/^[^/]+\//, "") === name));
    return q && !exists ? [...ranked, { kind: "create", name }] : ranked;
  }, [branches, query]);

  useEffect(() => setSelected(0), [query]);

  const choose = (option: Option | undefined) => {
    if (!option || isBusy) return;
    if (option.kind === "branch" && option.branch.is_current) return onClose();
    const name = option.kind === "create" ? option.name : option.branch.name;
    setIsBusy(true);
    gitSwitch(repoRoot, name, option.kind === "create")
      .then(() => {
        toast.ok(option.kind === "create" ? `Rama ${name} creada` : `Ahora en ${name.replace(/^origin\//, "")}`);
        onClose();
      })
      .catch((e: unknown) => toast.error(`No pude cambiar a ${name}`, errorText(e)))
      .finally(() => {
        setIsBusy(false);
        refresh(project);
      });
  };

  return (
    <div ref={rootRef} className="branch-picker" role="dialog" aria-label="Cambiar de rama">
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Buscar rama o escribir una nueva"
        aria-label="Buscar rama"
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelected((i) => Math.min(options.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelected((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            choose(options[selected]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <div className="branch-list" role="listbox">
        {!branches && <p className="branch-empty">Leyendo ramas…</p>}
        {branches && options.length === 0 && <p className="branch-empty">Sin ramas</p>}
        {options.map((option, i) => (
          <div
            key={option.kind === "create" ? "__create" : option.branch.name}
            role="option"
            aria-selected={i === selected}
            className={`branch-item ${i === selected ? "is-selected" : ""}`}
            onMouseMove={() => i !== selected && setSelected(i)}
            onClick={() => choose(option)}
          >
            {option.kind === "create" ? (
              <>
                <GitBranchPlus size={14} strokeWidth={1.75} aria-hidden />
                <span className="branch-name">
                  Crear rama <strong className="mono">{option.name}</strong> desde acá
                </span>
              </>
            ) : (
              <>
                {option.branch.is_remote ? (
                  <Cloud size={14} strokeWidth={1.75} aria-hidden />
                ) : (
                  <GitBranch size={14} strokeWidth={1.75} aria-hidden />
                )}
                <span className="branch-name mono truncate">
                  <Highlight text={option.branch.name} indices={option.indices} />
                </span>
                {option.branch.is_current && <span className="branch-current">actual</span>}
                <span className="branch-date">{option.branch.relative_date}</span>
              </>
            )}
          </div>
        ))}
      </div>
      {isBusy && <div className="branch-busy">Cambiando…</div>}
    </div>
  );
}
