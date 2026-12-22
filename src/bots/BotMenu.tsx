import { forwardRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";

import { errorText, type Project } from "../api";
import { guardRestart } from "../lib/guardRestart";
import { useJig } from "../store";
import { Popover } from "../ui/Popover";
import { toast } from "../ui/toast";
import { duplicateBot, removeBot } from "./actions";

/** Menú ⋯ de un bot: Abrir, Editar, Nueva conversación, Duplicar, Quitar. */
export const BotMenu = forwardRef<HTMLButtonElement, { bot: Project }>(function BotMenu({ bot }, ref) {
  return (
    <Popover
      label={`Acciones de ${bot.name}`}
      width={210}
      align="right"
      trigger={({ isOpen, toggle }) => (
        <button
          ref={ref}
          type="button"
          className={`row-menu-button ${isOpen ? "is-open" : ""}`}
          aria-label={`Acciones de ${bot.name}`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          onClick={toggle}
        >
          <MoreHorizontal size={14} strokeWidth={2} aria-hidden />
        </button>
      )}
    >
      {(close) => <BotMenuItems bot={bot} onClose={close} />}
    </Popover>
  );
});

function BotMenuItems({ bot, onClose }: { bot: Project; onClose: () => void }) {
  const [isConfirming, setIsConfirming] = useState(false);
  const openBot = useJig((s) => s.openBot);
  const restartClaude = useJig((s) => s.restartClaude);

  const run = (action: () => void | Promise<unknown>, failure: string) => async () => {
    onClose();
    try {
      await action();
    } catch (e) {
      toast.error(failure, errorText(e));
    }
  };

  if (isConfirming) {
    return (
      <div className="bot-menu" role="menu">
        <p className="bot-menu-note">¿Quitar {bot.name} de Jig? Su carpeta queda.</p>
        <button type="button" role="menuitem" className="bot-menu-item is-danger"
          onClick={run(() => removeBot(bot.name), `No pude quitar ${bot.name}`)}>
          Quitar
        </button>
        <button type="button" role="menuitem" className="bot-menu-item" onClick={() => setIsConfirming(false)}>
          Cancelar
        </button>
      </div>
    );
  }
  return (
    <div className="bot-menu" role="menu">
      <button type="button" role="menuitem" className="bot-menu-item" onClick={run(() => openBot(bot.name, "work"), "")}>
        Abrir
      </button>
      <button type="button" role="menuitem" className="bot-menu-item" onClick={run(() => openBot(bot.name, "config"), "")}>
        Editar
      </button>
      <button type="button" role="menuitem" className="bot-menu-item"
        onClick={run(() => guardRestart(bot.name, () => restartClaude(bot.name)), `No pude reiniciar ${bot.name}`)}>
        Nueva conversación
      </button>
      <button type="button" role="menuitem" className="bot-menu-item"
        onClick={run(async () => openBot(await duplicateBot(bot), "config"), `No pude duplicar ${bot.name}`)}>
        Duplicar
      </button>
      <button type="button" role="menuitem" className="bot-menu-item is-danger" onClick={() => setIsConfirming(true)}>
        Quitar…
      </button>
    </div>
  );
}
