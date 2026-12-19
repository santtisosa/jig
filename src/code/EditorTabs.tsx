import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

import type { Project } from "../api";
import { FileIcon } from "../lib/fileIcons";
import { basename, folderHint, relative } from "../lib/paths";
import { useJig, type OpenTab } from "../store";
import { Popover } from "../ui/Popover";
import { useDrafts } from "./drafts";

interface TabProps {
  project: Project;
  tab: OpenTab;
  hint: string | null;
  isActive: boolean;
}

function Tab({ project, tab, hint, isActive }: TabProps) {
  const isDirty = useDrafts((s) => tab.path in s.drafts);
  const focusTab = useJig((s) => s.focusTab);
  const closeTab = useJig((s) => s.closeTab);
  const name = basename(tab.path);
  return (
    <div
      role="presentation"
      className={`editor-tab ${isActive ? "is-active" : ""} ${isDirty ? "is-dirty" : ""}`}
      title={relative(tab.path, project.path)}
      data-tab={tab.path}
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
        {hint && <span className="tab-hint truncate">{hint}</span>}
        {tab.revLabel && <span className="tab-mode mono">{tab.revLabel}</span>}
      </button>
      <span className="dirty-dot" aria-hidden />
      <button
        type="button"
        className="editor-tab-close"
        aria-label={isDirty ? `Cerrar ${name} (los cambios sin guardar se conservan)` : `Cerrar ${name}`}
        onClick={() => closeTab(project.name, tab.path)}
      >
        <X size={13} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

/** Pestañas que no se ven enteras en la tira: cambian al abrir, cerrar, deslizar o achicar el panel. */
function useHiddenTabs(strip: React.RefObject<HTMLDivElement | null>, tabs: OpenTab[], active: string): string[] {
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    el.querySelector(`[data-tab="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // threshold 0.98: un píxel fraccionario no cuenta como pestaña cortada.
    const observer = new IntersectionObserver(
      (entries) =>
        setHidden((prev) => {
          const changed = new Map(entries.map((e) => [(e.target as HTMLElement).dataset.tab ?? "", e.intersectionRatio < 0.98]));
          // La activa nunca va en +N: aunque no entre entera, es la que estás viendo.
          return tabs.map((t) => t.path).filter((p) => p !== active && (changed.get(p) ?? prev.includes(p)));
        }),
      { root: el, threshold: 0.98 },
    );
    for (const tab of el.querySelectorAll("[data-tab]")) observer.observe(tab);
    return () => observer.disconnect();
  }, [strip, tabs, active]);
  return hidden;
}

export function EditorTabs({ project, tabs, active }: { project: Project; tabs: OpenTab[]; active: string }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const hidden = useHiddenTabs(stripRef, tabs, active);
  const focusTab = useJig((s) => s.focusTab);
  const paths = tabs.map((t) => t.path);
  return (
    <>
      <div ref={stripRef} className="editor-tabs" role="tablist" aria-label="Archivos abiertos">
        {tabs.map((t) => (
          <Tab key={t.path} project={project} tab={t} hint={folderHint(t.path, paths)} isActive={t.path === active} />
        ))}
      </div>
      {hidden.length > 0 && (
        <Popover
          label="Pestañas que no entran"
          width={260}
          align="right"
          trigger={({ isOpen, toggle }) => (
            <button
              type="button"
              className="tabs-more tabular"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              aria-label={`${hidden.length} pestañas más`}
              onClick={toggle}
            >
              +{hidden.length}
            </button>
          )}
        >
          {(close) => (
            <div className="bot-menu" role="menu">
              {hidden.map((path) => (
                <button
                  key={path}
                  type="button"
                  role="menuitem"
                  className="bot-menu-item has-icon"
                  title={relative(path, project.path)}
                  onClick={() => {
                    focusTab(project.name, path);
                    close();
                  }}
                >
                  <FileIcon name={basename(path)} size={14} />
                  <span className="truncate">{basename(path)}</span>
                  <span className="tab-hint truncate">{folderHint(path, paths)}</span>
                </button>
              ))}
            </div>
          )}
        </Popover>
      )}
    </>
  );
}
