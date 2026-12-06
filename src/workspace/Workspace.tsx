import { useRef } from "react";

import type { Config, Project } from "../api";
import { CodePanel } from "../code/CodePanel";
import { clamp, LIMITS, useJig } from "../store";
import { TerminalStack } from "../terminal/TerminalStack";
import { Splitter } from "../ui/primitives";
import { ProjectHeader } from "./ProjectHeader";
import "./workspace.css";

interface WorkspaceProps {
  config: Config;
  active: Project;
}

/** Panel principal: encabezado del proyecto, terminales y panel de código. */
export function Workspace({ config, active }: WorkspaceProps) {
  const isCodeOpen = useJig((s) => s.layout.isCodeOpen);
  const codeWidth = useJig((s) => s.layout.codeWidth);
  const setLayout = useJig((s) => s.setLayout);
  const dragStart = useRef(codeWidth);
  const groupColor = config.groups.find((g) => g.name === active.group)?.color;

  return (
    <section className="workspace">
      <ProjectHeader project={active} groupColor={groupColor} />
      <div className="workspace-body">
        <TerminalStack projects={config.projects} />
        {isCodeOpen && (
          <>
            <Splitter
              orientation="vertical"
              label="Ancho del panel de código"
              onDragStart={() => (dragStart.current = codeWidth)}
              onDrag={(delta) => setLayout({ codeWidth: clamp(dragStart.current - delta, LIMITS.codeWidth) })}
            />
            <CodePanel key={active.name} project={active} width={codeWidth} />
          </>
        )}
      </div>
    </section>
  );
}
