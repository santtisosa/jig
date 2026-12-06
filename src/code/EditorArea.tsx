import { AtSign, ChevronRight, FileDiff, FilePen, History, LocateFixed, MousePointerClick, X } from "lucide-react";
import { useState } from "react";

import type { Project } from "../api";
import { useGit } from "../gitStore";
import { FileIcon } from "../lib/fileIcons";
import { basename, relative } from "../lib/paths";
import { tabsOf, useJig, type OpenTab } from "../store";
import { EmptyState, IconButton, Kbd } from "../ui/primitives";
import { DiffView } from "./DiffView";
import { ReviewBar } from "./ReviewBar";
import { useDrafts } from "./drafts";
import { FileEditor } from "./FileEditor";
import { mentionInClaude } from "./mention";
import { Timeline } from "./Timeline";

function Tab({ project, tab, isActive }: { project: Project; tab: OpenTab; isActive: boolean }) {
  const isDirty = useDrafts((s) => tab.path in s.drafts);
  const focusTab = useJig((s) => s.focusTab);
  const closeTab = useJig((s) => s.closeTab);
  const name = basename(tab.path);
  return (
    <div
      role="presentation"
      className={`editor-tab ${isActive ? "is-active" : ""} ${isDirty ? "is-dirty" : ""}`}
      title={relative(tab.path, project.path)}
      onMouseDown={(e) => {
        // Clic del medio cierra, como en cualquier editor.
        if (e.button === 1) closeTab(project.name, tab.path);
      }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        className="editor-tab-main"
        onClick={() => focusTab(project.name, tab.path)}
      >
        <FileIcon name={name} size={14} />
        <span className="truncate">{name}</span>
        {tab.mode === "diff" && <span className="tab-mode">{tab.revLabel ?? "diff"}</span>}
      </button>
      <button
        type="button"
        className="editor-tab-close"
        aria-label={isDirty ? `Cerrar ${name} (los cambios sin guardar se conservan)` : `Cerrar ${name}`}
        onClick={() => closeTab(project.name, tab.path)}
      >
        <span className="dirty-dot" aria-hidden />
        <X size={13} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

function Breadcrumb({ project, path }: { project: Project; path: string }) {
  const parts = relative(path, project.path).split("/");
  return (
    <nav className="breadcrumb truncate" aria-label="Ruta del archivo">
      {parts.map((part, i) => (
        <span key={`${i}-${part}`} className={i === parts.length - 1 ? "crumb is-last" : "crumb"}>
          {i > 0 && <ChevronRight size={11} strokeWidth={2} aria-hidden />}
          {part}
        </span>
      ))}
    </nav>
  );
}

export function EditorArea({ project }: { project: Project }) {
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const { tabs, active } = useJig((s) => tabsOf(s, project.name));
  const openTab = useJig((s) => s.openTab);
  const setCodeView = useJig((s) => s.setCodeView);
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
      <div className="editor-tabs" role="tablist" aria-label="Archivos abiertos">
        {tabs.map((t) => (
          <Tab key={t.path} project={project} tab={t} isActive={t.path === current.path} />
        ))}
      </div>
      <div className="editor-toolbar">
        <Breadcrumb project={project} path={current.path} />
        <div className="segmented" role="group" aria-label="Modo">
          <button
            type="button"
            className={current.mode === "diff" ? "is-on" : ""}
            aria-pressed={current.mode === "diff"}
            disabled={!hasChange && current.mode !== "diff"}
            title={hasChange ? "Ver qué cambió respecto del último commit" : "Este archivo no tiene cambios"}
            onClick={() => openTab(project.name, { path: current.path, mode: "diff" })}
          >
            <FileDiff size={13} strokeWidth={1.75} aria-hidden />
            Cambios
          </button>
          <button
            type="button"
            className={current.mode === "edit" ? "is-on" : ""}
            aria-pressed={current.mode === "edit"}
            onClick={() => openTab(project.name, { path: current.path, mode: "edit" })}
          >
            <FilePen size={13} strokeWidth={1.75} aria-hidden />
            Editar
          </button>
        </div>
        <span className="timeline-anchor">
          <IconButton
            icon={History}
            label="Historial del archivo"
            size={14}
            isActive={isTimelineOpen}
            onClick={() => setIsTimelineOpen(!isTimelineOpen)}
          />
          {isTimelineOpen && (
            <Timeline project={project} path={current.path} onClose={() => setIsTimelineOpen(false)} />
          )}
        </span>
        <IconButton
          icon={AtSign}
          label="Mencionar en Claude (seleccioná líneas para citarlas)"
          shortcut="⌘I"
          size={14}
          onClick={() => mentionInClaude(current.path)}
        />
        <IconButton
          icon={LocateFixed}
          label="Mostrar en el árbol"
          size={14}
          onClick={() => setCodeView("files")}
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
