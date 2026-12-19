import { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, Plus } from "lucide-react";

import type { Project } from "../api";
import { GroupAlarm } from "../sidebar/GroupAlarm";
import { ProjectRow } from "../sidebar/ProjectRow";
import { useJig } from "../store";
import { BotMenu } from "./BotMenu";

/** Clave de «Bots» en collapsedGroups; no choca con un grupo real con ese nombre. */
const BOTS_GROUP = "__bots__";

/** Bots, al final de la lista como en los atajos ⌘1…⌘9. El título abre la página. */
export function BotsNav({ bots, indexOf }: { bots: Project[]; indexOf: (p: Project) => number }) {
  const isActive = useJig((s) => s.route === "bots");
  const openView = useJig((s) => s.openView);
  const setCreatingBot = useJig((s) => s.setCreatingBot);
  const isCollapsed = useJig((s) => s.collapsedGroups.includes(BOTS_GROUP));
  const toggleGroup = useJig((s) => s.toggleGroup);

  return (
    <motion.section layout="position" className="group" aria-label="Bots">
      <div className={`group-header is-bar ${isActive ? "is-active" : ""}`}>
        <button
          type="button"
          className="group-open"
          onClick={() => {
            setCreatingBot(false);
            openView("bots");
          }}
          aria-current={isActive ? "page" : undefined}
        >
          Bots
        </button>
        {isCollapsed && <GroupAlarm members={bots} />}
        <button type="button" className="group-action" onClick={() => setCreatingBot(true)} aria-label="Nuevo bot">
          <Plus size={14} strokeWidth={2} aria-hidden />
        </button>
        <button
          type="button"
          className="group-action"
          onClick={() => toggleGroup(BOTS_GROUP)}
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? "Mostrar bots" : "Ocultar bots"}
        >
          <ChevronRight size={13} strokeWidth={2} className={`chevron ${isCollapsed ? "" : "is-open"}`} aria-hidden />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {!isCollapsed && (
          <motion.ul
            className="project-list"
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
    </motion.section>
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
