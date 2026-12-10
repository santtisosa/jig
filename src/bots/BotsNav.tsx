import { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Bot, ChevronRight, Plus } from "lucide-react";

import type { Project } from "../api";
import { useAgent } from "../agent";
import { ProjectRow } from "../sidebar/ProjectRow";
import { useJig } from "../store";
import { BotMenu } from "./BotMenu";

/** Clave de «Bots» en collapsedGroups; no choca con un grupo real con ese nombre. */
const BOTS_GROUP = "__bots__";

/** «Bots» en la nav de vistas: abre la página, cuenta los que trabajan o te necesitan y se despliega. */
export function BotsNav({ bots, indexOf }: { bots: Project[]; indexOf: (p: Project) => number }) {
  const isActive = useJig((s) => s.route === "bots");
  const openView = useJig((s) => s.openView);
  const setCreatingBot = useJig((s) => s.setCreatingBot);
  const isCollapsed = useJig((s) => s.collapsedGroups.includes(BOTS_GROUP));
  const toggleGroup = useJig((s) => s.toggleGroup);
  const statuses = useAgent((s) => s.status);
  const reasons = useAgent((s) => s.reason);
  const working = bots.filter((b) => statuses[b.name] === "working").length;
  // Te necesitan = un diálogo o un permiso. Un turno terminado (attention sin motivo) no:
  // un bot termina pedidos en segundo plano todo el tiempo.
  const needsYou = bots.filter(
    (b) => statuses[b.name] === "waiting" || (statuses[b.name] === "attention" && reasons[b.name]),
  ).length;

  return (
    <section className="bots-nav" aria-label="Bots">
      <div className={`view-nav-item bots-nav-head ${isActive ? "is-active" : ""}`}>
        <button
          type="button"
          className="bots-nav-toggle"
          onClick={() => toggleGroup(BOTS_GROUP)}
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? "Mostrar bots" : "Ocultar bots"}
        >
          <ChevronRight size={13} strokeWidth={2} className={`chevron ${isCollapsed ? "" : "is-open"}`} aria-hidden />
        </button>
        <button
          type="button"
          className="bots-nav-open"
          onClick={() => {
            setCreatingBot(false);
            openView("bots");
          }}
          aria-current={isActive ? "page" : undefined}
        >
          <Bot size={15} strokeWidth={1.75} aria-hidden />
          <span>Bots</span>
        </button>
        {needsYou > 0 && (
          <span className="view-nav-badge is-attention tabular" title="Te necesitan">
            {needsYou}
          </span>
        )}
        {working > 0 && (
          <span className="view-nav-badge tabular" title="Trabajando">
            {working}
          </span>
        )}
        <button type="button" className="bots-nav-add" onClick={() => setCreatingBot(true)} aria-label="Nuevo bot">
          <Plus size={14} strokeWidth={2} aria-hidden />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {!isCollapsed && (
          <motion.ul
            className="project-list bots-nav-list"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
          >
            {bots.map((bot) => (
              <BotRow key={bot.name} bot={bot} index={indexOf(bot)} />
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </section>
  );
}

/** Fila de bot: la de siempre + menú ⋯ (también con clic derecho). */
function BotRow({ bot, index }: { bot: Project; index: number }) {
  const menuRef = useRef<HTMLButtonElement>(null);
  return (
    <ProjectRow
      project={bot}
      index={index}
      onContextMenu={(e) => {
        e.preventDefault();
        menuRef.current?.click();
      }}
    >
      <BotMenu ref={menuRef} bot={bot} />
    </ProjectRow>
  );
}
