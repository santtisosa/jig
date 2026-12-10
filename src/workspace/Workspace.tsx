import { useRef } from "react";

import type { Config, Project } from "../api";
import { BotHeader, BotPanel } from "../bots/BotView";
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
  const botTab = useJig((s) => s.botTab[active.name] ?? "work");
  // Un bot no es un repo: sin panel de código, con su cabecera, pestañas y caja de pedidos.
  const isBot = active.bot === true;

  return (
    <section className="workspace">
      {isBot ? <BotHeader bot={active} /> : <ProjectHeader project={active} groupColor={groupColor} />}
      <div className="workspace-body">
        {/* La terminal nunca se desmonta: Actividad y Configuración se apoyan encima. */}
        <TerminalStack projects={config.projects} />
        {isBot && botTab !== "work" && <BotPanel bot={active} tab={botTab} />}
        {!isBot && isCodeOpen && (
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
