import { AtSign, ChevronsDown, ChevronsUp, History, LocateFixed, MoreHorizontal, MousePointerClick } from "lucide-react";
import { useState } from "react";

import type { Project } from "../api";
import { useGit } from "../gitStore";
import { tabsOf, useJig } from "../store";
import { Popover } from "../ui/Popover";
import { EmptyState, IconButton, Kbd } from "../ui/primitives";
import { DiffView } from "./DiffView";
import { ReviewBar } from "./ReviewBar";
import { EditorTabs } from "./EditorTabs";
import { FileEditor } from "./FileEditor";
import { mentionInClaude } from "./mention";
import { Timeline } from "./Timeline";

/** Lo que se usa de a ratos con el archivo abierto. La ruta completa está en el tooltip de la pestaña. */
function FileActions({ path, onHistory }: { path: string; onHistory: () => void }) {
  const setCodeView = useJig((s) => s.setCodeView);
  const actions = [
    { label: "Historial del archivo", icon: History, run: onHistory },
    { label: "Mencionar en Claude", icon: AtSign, shortcut: "⌘I", run: () => mentionInClaude(path) },
    { label: "Mostrar en el árbol", icon: LocateFixed, run: () => setCodeView("files") },
  ];
  return (
    <Popover
      label="Acciones del archivo"
      width={230}
      align="right"
      trigger={({ isOpen, toggle }) => (
        <IconButton icon={MoreHorizontal} label="Más acciones del archivo" size={14} isActive={isOpen} onClick={toggle} />
      )}
    >
      {(close) => (
        <div className="bot-menu" role="menu">
          {actions.map(({ label, icon: Icon, shortcut, run }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className="bot-menu-item has-icon"
              onClick={() => {
                close();
                run();
              }}
            >
              <Icon size={14} strokeWidth={1.75} aria-hidden />
              <span>{label}</span>
              {shortcut && <Kbd>{shortcut}</Kbd>}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

export function EditorArea({ project }: { project: Project }) {
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const { tabs, active } = useJig((s) => tabsOf(s, project.name));
  const openTab = useJig((s) => s.openTab);
  const isListCollapsed = useJig((s) => s.layout.isListCollapsed);
  const setLayout = useJig((s) => s.setLayout);
  const hasChange = useGit((s) =>
    (s.byProject[project.name]?.repos ?? []).some((r) => r.files.some((f) => f.path === active)),
  );
  const current = tabs.find((t) => t.path === active) ?? null;

  if (!current) {
    return (
      <div className="editor-area is-empty">
        <EmptyState icon={MousePointerClick} title="Ningún archivo abierto">
          Elegí uno en Cambios o Archivos, o buscalo con <Kbd>⌘P</Kbd>.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="editor-area">
      <div className="editor-bar">
        <EditorTabs project={project} tabs={tabs} active={current.path} />
        <div className="segmented" role="group" aria-label="Modo">
          <button
            type="button"
            className={current.mode === "diff" ? "is-on" : ""}
            aria-pressed={current.mode === "diff"}
            disabled={!hasChange && current.mode !== "diff"}
            title={hasChange ? "Ver qué cambió respecto del último commit" : "Este archivo no tiene cambios"}
            onClick={() => openTab(project.name, { path: current.path, mode: "diff" })}
          >
            Diff
          </button>
          <button
            type="button"
            className={current.mode === "edit" ? "is-on" : ""}
            aria-pressed={current.mode === "edit"}
            onClick={() => openTab(project.name, { path: current.path, mode: "edit" })}
          >
            Editar
          </button>
        </div>
        <span className="timeline-anchor">
          <FileActions path={current.path} onHistory={() => setIsTimelineOpen(true)} />
          {isTimelineOpen && (
            <Timeline project={project} path={current.path} onClose={() => setIsTimelineOpen(false)} />
          )}
        </span>
        <IconButton
          icon={isListCollapsed ? ChevronsDown : ChevronsUp}
          label={isListCollapsed ? "Mostrar la lista" : "Plegar la lista"}
          size={14}
          onClick={() => setLayout({ isListCollapsed: !isListCollapsed })}
        />
      </div>
      <div className="editor-body">
        {current.mode === "diff" ? (
          <DiffView key={`${current.path}@${current.rev ?? "HEAD"}`} path={current.path} rev={current.rev} />
        ) : (
          // key: archivo nuevo = editor nuevo; el estado del anterior no se mezcla.
          <FileEditor key={current.path} path={current.path} line={current.line} />
        )}
      </div>
      <ReviewBar project={project} />
    </div>
  );
}
