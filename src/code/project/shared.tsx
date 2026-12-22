import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { errorText, type Project, type RepoChanges } from "../../api";
import { useGit } from "../../gitStore";
import { relativeTime } from "../../lib/time";

/** Tope de texto que se le pega a Claude (un log entero ahoga el contexto). */
export const MAX_PROMPT_CHARS = 20_000;

export function clip(text: string, max = MAX_PROMPT_CHARS): string {
  return text.length <= max ? text : `…\n${text.slice(text.length - max)}`;
}

interface SectionProps {
  title: string;
  /** Cantidad o estado corto al lado del título. */
  badge?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  isInitiallyOpen?: boolean;
}

/** Sección plegable de la pestaña Proyecto. */
export function Section({ title, badge, actions, children, isInitiallyOpen = true }: SectionProps) {
  const [isOpen, setIsOpen] = useState(isInitiallyOpen);
  return (
    <section className="pv-section">
      <header className="pv-head">
        <button type="button" className="pv-toggle" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          <ChevronRight size={13} strokeWidth={2} className={isOpen ? "is-open" : ""} aria-hidden />
          <h3>{title}</h3>
          {badge}
        </button>
        <div className="pv-actions">{actions}</div>
      </header>
      {isOpen && <div className="pv-body">{children}</div>}
    </section>
  );
}

export function Note({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "error" }) {
  return <p className={`pv-note tone-${tone}`}>{children}</p>;
}

const NO_REPOS: RepoChanges[] = [];

/** Repo elegido del proyecto (billing tiene varios): por defecto el que tiene cambios. */
export function useRepoChoice(project: Project): {
  repos: RepoChanges[];
  repo: RepoChanges | undefined;
  choose: (root: string) => void;
  /** git todavía no respondió para este proyecto. */
  isLoading: boolean;
  error: string | null;
} {
  const entry = useGit((s) => s.byProject[project.name]);
  const repos = entry?.repos ?? NO_REPOS;
  const [chosen, setChosen] = useState<string | null>(null);
  const repo = repos.find((r) => r.root === chosen) ?? repos.find((r) => r.files.length > 0) ?? repos[0];
  return { repos, repo, choose: setChosen, isLoading: !entry?.repos && !entry?.error, error: entry?.error ?? null };
}

/** Qué mostrar cuando no hay repo: cargando, error de git o "no es un repo". */
export function RepoState({ isLoading, error, hasRepo }: { isLoading: boolean; error: string | null; hasRepo: boolean }) {
  if (hasRepo) return null;
  if (isLoading) return <Note>Leyendo el repo…</Note>;
  if (error) return <Note tone="error">{error}</Note>;
  return <Note>Este proyecto no es un repo de git.</Note>;
}

/**
 * Pide datos atados a una clave (repo, rama, filtro). Una respuesta que llega
 * después de que la clave cambió se descarta: no pisa a la nueva.
 */
export function useKeyedLoad<T>(key: string | null, fetcher: (() => Promise<T>) | null) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null; loadedAt: number }>({
    key: null,
    data: null,
    error: null,
    loadedAt: 0,
  });
  const seq = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const load = useCallback(() => {
    const run = fetcherRef.current;
    if (!key || !run) return;
    const mine = ++seq.current;
    run()
      .then((data) => mine === seq.current && setState({ key, data, error: null, loadedAt: Date.now() }))
      .catch((e: unknown) => {
        if (mine !== seq.current) return;
        const error = errorText(e);
        // Lo viejo se conserva solo si es de esta misma clave: el CI de otra rama no es el de esta.
        setState((s) => (s.key === key ? { ...s, error } : { key, data: null, error, loadedAt: 0 }));
      });
  }, [key]);
  useEffect(() => {
    load();
  }, [load]);
  // Datos de otra clave (otro repo o rama) no se muestran mientras llega lo nuevo.
  const isCurrent = state.key === key;
  // `loadedAt`: cuándo llegó `data`. Si después hubo un error, `data` es de esa hora.
  return {
    data: isCurrent ? state.data : null,
    error: isCurrent ? state.error : null,
    loadedAt: isCurrent && state.data !== null ? state.loadedAt : 0,
    reload: load,
  };
}

/** Selector del tablero de Proyecto: lo que tiene que verse para que valga la pena consultar. */
export const PROJECT_VIEW = ".project-view";

/** Error de una sección, en la sección: si hay datos viejos a la vista, dice de cuándo son. */
export function LoadError({ error, loadedAt }: { error: string | null; loadedAt: number }) {
  if (!error) return null;
  return (
    <Note tone="error">
      {loadedAt > 0 && `No pude actualizar (datos de ${relativeTime(loadedAt)}): `}
      {error}
    </Note>
  );
}

interface RepoTabsProps {
  repos: RepoChanges[];
  current: string | undefined;
  onChoose: (root: string) => void;
}

export function RepoTabs({ repos, current, onChoose }: RepoTabsProps) {
  if (repos.length < 2) return null;
  return (
    <div className="checkpoint-repos" role="radiogroup" aria-label="Repo">
      {repos.map((r) => (
        <button
          key={r.root}
          type="button"
          role="radio"
          aria-checked={r.root === current}
          className={`checkpoint-repo ${r.root === current ? "is-on" : ""}`}
          onClick={() => onChoose(r.root)}
        >
          {r.root.slice(r.root.lastIndexOf("/") + 1)}
        </button>
      ))}
    </div>
  );
}
