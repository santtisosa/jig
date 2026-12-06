import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import type { Project, RepoChanges } from "../../api";
import { useGit } from "../../gitStore";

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

/** Repo elegido del proyecto (feedlot tiene varios): por defecto el que tiene cambios. */
export function useRepoChoice(project: Project): {
  repos: RepoChanges[];
  repo: RepoChanges | undefined;
  choose: (root: string) => void;
} {
  const repos = useGit((s) => s.byProject[project.name]?.repos) ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const repo = repos.find((r) => r.root === chosen) ?? repos.find((r) => r.files.length > 0) ?? repos[0];
  return { repos, repo, choose: setChosen };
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
