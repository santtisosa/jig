import { Check, ChevronDown, ChevronUp } from "lucide-react";

import type { Project, RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { useJig, type OpenTab } from "../store";
import { IconButton } from "../ui/primitives";
import type { monaco } from "./monaco";
import { isViewed, neighbor, reviewItems, useViewed, type ReviewItem } from "./viewed";

type Step = 1 | -1;

/** El diff que está a la vista (hay uno solo): lo registra DiffView al montarse. */
let current: monaco.editor.IStandaloneDiffEditor | null = null;

export function setCurrentDiff(editor: monaco.editor.IStandaloneDiffEditor | null): void {
  current = editor;
}

/** Va al cambio siguiente o anterior dentro del archivo. `false` = no hay más en esa dirección. */
function moveInFile(step: Step): boolean {
  const changes = current?.getLineChanges();
  const editor = current?.getModifiedEditor();
  if (!editor || !changes) return false;
  const at = editor.getPosition()?.lineNumber ?? 1;
  // Un bloque borrado no tiene líneas propias: Monaco da la anterior, que puede ser la 0.
  const starts = changes.map((c) => Math.max(1, c.modifiedStartLineNumber));
  const target = step === 1 ? starts.find((line) => line > at) : starts.filter((line) => line < at).pop();
  if (target === undefined) return false;
  editor.setPosition({ lineNumber: target, column: 1 });
  editor.revealLineInCenter(target);
  return true;
}

const NO_REPOS: RepoChanges[] = [];

function open(project: string, item: ReviewItem): void {
  useJig.getState().openTab(project, { path: item.change.path, mode: "diff", side: item.side });
}

/** F7 / ⇧F7: el cambio siguiente o anterior; al llegar al borde del archivo, pasa al de al lado. */
export function goToChange(project: string, tab: OpenTab, step: Step): void {
  if (moveInFile(step)) return;
  const items = reviewItems(useGit.getState().byProject[project]?.repos ?? NO_REPOS);
  const next = neighbor(items, tab.path, tab.side, step);
  if (next) open(project, next);
}

interface DiffNavProps {
  project: Project;
  tab: OpenTab;
}

/** Barra de revisión del diff: moverse entre cambios y marcar el archivo como visto. */
export function DiffNav({ project, tab }: DiffNavProps) {
  const repos = useGit((s) => s.byProject[project.name]?.repos ?? NO_REPOS);
  const seen = useViewed((s) => s.seen);
  const toggle = useViewed((s) => s.toggle);
  const items = reviewItems(repos);
  const change = items.find((i) => i.change.path === tab.path)?.change;
  const isSeen = change ? isViewed(seen, change) : false;

  /** Marcarlo lleva al próximo que falta ver: revisar es una sola tecla por archivo. */
  const markSeen = () => {
    if (!change) return;
    toggle(change);
    if (isSeen) return;
    const next = items.find((i) => i.change.path !== change.path && !isViewed(seen, i.change));
    if (next) open(project.name, next);
  };

  return (
    <div className="diff-nav">
      <IconButton icon={ChevronUp} label="Cambio anterior" shortcut="⇧F7" size={14} onClick={() => goToChange(project.name, tab, -1)} />
      <IconButton icon={ChevronDown} label="Cambio siguiente" shortcut="F7" size={14} onClick={() => goToChange(project.name, tab, 1)} />
      {change && (
        <button
          type="button"
          className={`seen-btn ${isSeen ? "is-on" : ""}`}
          aria-pressed={isSeen}
          title={isSeen ? "Marcar como no visto" : "Marcar como visto y pasar al siguiente. Se desmarca si el archivo cambia."}
          onClick={markSeen}
        >
          <Check size={12} strokeWidth={2.5} aria-hidden />
          Visto
        </button>
      )}
    </div>
  );
}
