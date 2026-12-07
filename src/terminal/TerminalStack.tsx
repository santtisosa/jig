import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Play, SquareTerminal, X } from "lucide-react";

import type { Project } from "../api";
import { useJig } from "../store";
import { IconButton, Splitter } from "../ui/primitives";
import { ClaudeBar } from "./ClaudeBar";
import { Composer } from "./Composer";
import { TerminalPane } from "./TerminalPane";
import { terminalBackground } from "./theme";
import "./terminal.css";

const DEFAULT_COMMAND = "claude";
const EXTRA_RATIO: readonly [number, number] = [0.15, 0.75];

interface ProjectTerminalsProps {
  project: Project;
  isActive: boolean;
}

interface ExtraPane {
  id: string;
  label: string;
  command: string;
  cwd: string;
  isClosable: boolean;
}

/** Terminal principal (claude) + terminales extra (de la config o tareas) en un panel inferior. */
function ProjectTerminals({ project, isActive }: ProjectTerminalsProps) {
  // Cambiar de conversación cambia el comando: TerminalPane relanza la PTY sola.
  const sessionStartup = useJig((s) => s.sessionStartup[project.name]);
  const mainRestart = useJig((s) => s.mainRestarts[project.name] ?? 0);
  const tasks = useJig((s) => s.taskPanes[project.name]);
  const selectedId = useJig((s) => s.activeExtra[project.name]);
  const setActiveExtra = useJig((s) => s.setActiveExtra);
  const closeTask = useJig((s) => s.closeTask);
  const isComposerOpen = useJig((s) => s.isComposerOpen);
  const setComposerOpen = useJig((s) => s.setComposerOpen);
  const extras: ExtraPane[] = useMemo(
    () => [
      ...(project.extra_panes ?? []).map((command, i) => ({
        id: `cfg:${i}:${command}`,
        label: command,
        command,
        cwd: project.path,
        isClosable: false,
      })),
      ...(tasks ?? []).map((t) => ({ ...t, isClosable: true })),
    ],
    [project.extra_panes, project.path, tasks],
  );
  // Si la elegida ya no existe (se cerró o se quitó en Ajustes), la primera.
  const activeId = extras.some((e) => e.id === selectedId) ? selectedId : extras[0]?.id;
  const [isExtraOpen, setIsExtraOpen] = useState(true);
  const [extraRatio, setExtraRatio] = useState(0.34);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef(extraRatio);

  // Lanzar una tarea abre el panel aunque estuviera minimizado.
  useEffect(() => {
    if (selectedId?.startsWith("task:")) setIsExtraOpen(true);
  }, [selectedId]);

  return (
    <div ref={containerRef} className="project-terms" hidden={!isActive}>
      <div className="term-main">
        <TerminalPane
          key={mainRestart}
          cwd={project.path}
          startup={sessionStartup ?? project.command ?? DEFAULT_COMMAND}
          isVisible={isActive}
          agentProject={project.name}
          shouldAutoFocus
        />
        {isActive && isComposerOpen && <Composer project={project} onClose={() => setComposerOpen(false)} />}
      </div>
      <ClaudeBar project={project} />
      {extras.length > 0 && (
        <>
          {isExtraOpen && (
            <Splitter
              orientation="horizontal"
              label="Alto de las terminales extra"
              onDragStart={() => (dragStart.current = extraRatio)}
              onDrag={(delta) => {
                const height = containerRef.current?.clientHeight ?? 1;
                const next = dragStart.current - delta / height;
                setExtraRatio(Math.min(EXTRA_RATIO[1], Math.max(EXTRA_RATIO[0], next)));
              }}
            />
          )}
          <section
            className="term-extra"
            style={{ flexBasis: isExtraOpen ? `${extraRatio * 100}%` : undefined }}
            aria-label="Terminales extra"
          >
            <header className="term-extra-bar">
              <div className="term-tabs" role="tablist">
                {extras.map((pane) => (
                  <div key={pane.id} className={`term-tab ${pane.id === activeId ? "is-active" : ""}`} role="presentation">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={pane.id === activeId}
                      className="term-tab-main"
                      onClick={() => {
                        setActiveExtra(project.name, pane.id);
                        setIsExtraOpen(true);
                      }}
                      title={`${pane.command}${pane.cwd !== project.path ? `  (en ${pane.cwd})` : ""}`}
                    >
                      {pane.isClosable ? (
                        <Play size={12} strokeWidth={2} aria-hidden />
                      ) : (
                        <SquareTerminal size={13} strokeWidth={1.75} aria-hidden />
                      )}
                      <span className="mono truncate">{pane.label}</span>
                    </button>
                    {pane.isClosable && (
                      <button
                        type="button"
                        className="term-tab-close"
                        aria-label={`Cerrar ${pane.label} (corta el proceso)`}
                        title="Cerrar (corta el proceso)"
                        onClick={() => closeTask(project.name, pane.id)}
                      >
                        <X size={12} strokeWidth={2} aria-hidden />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <IconButton
                icon={isExtraOpen ? ChevronDown : ChevronUp}
                label={isExtraOpen ? "Minimizar" : "Mostrar"}
                onClick={() => setIsExtraOpen(!isExtraOpen)}
                size={14}
              />
            </header>
            {extras.map((pane) => (
              <div key={pane.id} className="term-extra-body" hidden={!isExtraOpen || pane.id !== activeId}>
                <TerminalPane
                  cwd={pane.cwd}
                  startup={pane.command}
                  isVisible={isActive && isExtraOpen && pane.id === activeId}
                />
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}

/**
 * Arranque perezoso: un proyecto levanta sus PTYs la primera vez que se activa
 * y después queda montado (oculto) para no perder el scrollback.
 */
export function TerminalStack({ projects }: { projects: Project[] }) {
  const activeProject = useJig((s) => s.activeProject);
  const started = useJig((s) => s.started);
  const restarts = useJig((s) => s.restarts);
  const theme = useJig((s) => s.prefs.terminalTheme);
  return (
    // El margen alrededor de la terminal toma el fondo del tema: sin costuras.
    <div className="terminals" style={{ background: terminalBackground(theme) }}>
      {projects
        .filter((p) => started.includes(p.name))
        .map((p) => (
          <ProjectTerminals
            // Clave por carpeta: renombrar no mata las terminales; cambiar la carpeta sí.
            key={`${p.path}:${restarts[p.name] ?? 0}`}
            project={p}
            isActive={p.name === activeProject}
          />
        ))}
    </div>
  );
}
