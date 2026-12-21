import { AvatarEditor } from "@jamesalmeida/agent-avatars";
import { useState } from "react";

import { errorText, type Project } from "../api";
import { updateProjects } from "../bots/actions";
import { avatarOf, LOOK_KEYS, lookOf, type BotLook } from "../bots/avatars";
import { BotFace } from "../bots/BotFace";
import { useJig } from "../store";
import { toast } from "../ui/toast";

/** Ajustes → Bots: la cara de cada bot. */
export function BotsSection() {
  const projects = useJig((s) => s.config?.projects);
  const bots = projects?.filter((p) => p.bot) ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const bot = bots.find((b) => b.name === selected) ?? bots[0];

  return (
    <div className="settings-page">
      <h2>Bots</h2>
      <p className="settings-lead">
        La cara de cada bot. La ves en la barra lateral, en Bots y arriba de su terminal, y cambia de gesto según lo
        que esté haciendo.
      </p>
      {!bot ? (
        <p className="settings-help">Todavía no tenés bots. Creá uno desde Bots, en la barra lateral.</p>
      ) : (
        <div className="bot-looks">
          <div className="bot-looks-list" role="group" aria-label="Bots">
            {bots.map((b) => (
              <button
                key={b.name}
                type="button"
                className={`bot-looks-item ${b.name === bot.name ? "is-active" : ""}`}
                aria-pressed={b.name === bot.name}
                onClick={() => setSelected(b.name)}
              >
                <BotFace bot={b} size={28} isStillUnlessWorking />
                <span className="truncate">{b.name}</span>
              </button>
            ))}
          </div>
          {/* key: al cambiar de bot, el borrador arranca de cero con la cara de ese bot. */}
          <LookEditor key={bot.name} bot={bot} />
        </div>
      )}
    </div>
  );
}

function LookEditor({ bot }: { bot: Project }) {
  const [draft, setDraft] = useState<BotLook>(() => avatarOf(bot));
  const [isSaving, setIsSaving] = useState(false);
  const saved = avatarOf(bot);
  const isDirty = LOOK_KEYS.some((k) => draft[k] !== saved[k]);

  /** `undefined` borra la elegida: vuelve la de su plantilla o la que sale del nombre. */
  const save = async (avatar: Project["avatar"]) => {
    setIsSaving(true);
    try {
      await updateProjects((list) => list.map((p) => (p.name === bot.name ? { ...p, avatar } : p)));
      if (!avatar) setDraft(avatarOf({ name: bot.name }));
      toast.ok(avatar ? `Guardaste la cara de ${bot.name}` : `${bot.name} volvió a su cara de siempre`);
    } catch (e: unknown) {
      toast.error("No pude guardar la cara del bot", errorText(e));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="bot-look-editor">
      <AvatarEditor value={draft} onChange={(next) => setDraft(lookOf(next))} behaviour={false} previewSize={120} outline />
      <div className="bot-look-actions">
        {bot.avatar && (
          <button type="button" className="btn btn-ghost" disabled={isSaving} onClick={() => void save(undefined)}>
            Volver a la de siempre
          </button>
        )}
        {isDirty && (
          <button type="button" className="btn btn-ghost" disabled={isSaving} onClick={() => setDraft(saved)}>
            Descartar
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={!isDirty || isSaving} onClick={() => void save({ ...draft })}>
          Guardar
        </button>
      </div>
    </div>
  );
}
