import { useState } from "react";
import { ArrowLeft, FilePlus, Plus } from "lucide-react";

import type { Project } from "../api";
import { RowDetail } from "../sidebar/ProjectRow";
import { useJig } from "../store";
import { ViewShell } from "../views/ViewShell";
import { BotEditor } from "./BotEditor";
import { BotFace } from "./BotFace";
import { BotMenu } from "./BotMenu";
import { BotIcon, DEFAULT_BOT_ICON, TEMPLATE_ICONS } from "./icons";
import { EmptyState } from "../ui/primitives";
import { useBotFiles } from "./BotView";
import { BOT_TEMPLATES, type BotTemplate } from "./templates";
import "../settings/settings.css";
import "./bots.css";

/** Página Bots: tus trabajadores en tarjetas, y «Nuevo bot» con plantillas. */
export function BotsPage() {
  const config = useJig((s) => s.config);
  const isCreating = useJig((s) => s.isCreatingBot);
  const setCreatingBot = useJig((s) => s.setCreatingBot);
  const bots = config?.projects.filter((p) => p.bot) ?? [];

  if (isCreating) return <NewBot onClose={() => setCreatingBot(false)} />;
  return (
    <ViewShell
      title="Bots"
      pattern="rain"
      subtitle="Tus trabajadores: cada uno con su rol y sus plugins, siempre prendido. Pedile algo desde su vista o desde cualquier proyecto."
      actions={
        <button type="button" className="btn btn-primary is-small" onClick={() => setCreatingBot(true)}>
          <Plus size={13} strokeWidth={2} aria-hidden />
          Nuevo bot
        </button>
      }
    >
      {bots.length === 0 && (
        <div className="card">
          <EmptyState icon={Plus} title="Todavía no hay bots">
            Un bot es un Claude con un rol fijo, siempre prendido. Creá el primero con «Nuevo bot».
          </EmptyState>
        </div>
      )}
      <ul className="bot-cards">
        {bots.map((bot) => (
          <BotCard key={bot.name} bot={bot} />
        ))}
      </ul>
    </ViewShell>
  );
}

function BotCard({ bot }: { bot: Project }) {
  const openBot = useJig((s) => s.openBot);
  const { summary, plugins } = useBotFiles(bot.name);
  return (
    <li className="bot-card">
      <div className="bot-card-top">
        <BotFace bot={bot} />
        <div className="bot-header-title">
          <h3 className="truncate">{bot.name}</h3>
          <RowDetail project={bot} hasLabel />
        </div>
        <BotMenu bot={bot} />
      </div>
      {summary && <p className="bot-card-role">{summary}</p>}
      {plugins.length > 0 && (
        <ul className="bot-card-plugins" aria-label="Plugins">
          {plugins.map((id) => (
            <li key={id} className="mono" title={id}>
              {id.split("@")[0]}
            </li>
          ))}
        </ul>
      )}
      <div className="bot-card-actions">
        <button type="button" className="btn btn-ghost is-small" onClick={() => openBot(bot.name, "work")}>
          Abrir
        </button>
        <button type="button" className="btn btn-ghost is-small" onClick={() => openBot(bot.name, "activity")}>
          Actividad
        </button>
        <button type="button" className="btn btn-ghost is-small" onClick={() => openBot(bot.name, "config")}>
          Editar
        </button>
      </div>
    </li>
  );
}

/** Galería de plantillas → editor precargado. */
function NewBot({ onClose }: { onClose: () => void }) {
  // undefined = eligiendo; null = en blanco.
  const [choice, setChoice] = useState<BotTemplate | null | undefined>(undefined);
  const openBot = useJig((s) => s.openBot);
  const back = (
    <button type="button" className="btn btn-ghost is-small" onClick={choice === undefined ? onClose : () => setChoice(undefined)}>
      <ArrowLeft size={13} strokeWidth={2} aria-hidden />
      {choice === undefined ? "Volver a Bots" : "Elegir otra plantilla"}
    </button>
  );
  return (
    <ViewShell
      title="Nuevo bot"
      pattern="rain"
      subtitle="Empezá de una plantilla (rol, plugins e ícono listos) o en blanco."
      actions={back}
    >
      {choice === undefined ? (
        <ul className="bot-templates">
          <li>
            <button type="button" className="bot-template" onClick={() => setChoice(null)}>
              <span className="bot-template-logo is-blank">
                <FilePlus size={22} strokeWidth={1.5} aria-hidden />
              </span>
              <span className="bot-template-name">En blanco</span>
              <span className="bot-template-tagline">Nombre, rol y plugins a tu gusto.</span>
            </button>
          </li>
          {BOT_TEMPLATES.map((t) => (
            <li key={t.slug}>
              <button type="button" className="bot-template" onClick={() => setChoice(t)}>
                <span className="bot-template-logo">
                  <BotIcon iconKey={TEMPLATE_ICONS[t.slug] ?? DEFAULT_BOT_ICON} size={24} />
                </span>
                <span className="bot-template-name">{t.name}</span>
                <span className="bot-template-tagline">{t.tagline}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="settings-page bot-config">
          <BotEditor
            key={choice?.slug ?? "blank"}
            bot={null}
            template={choice ?? undefined}
            onSaved={(name) => {
              onClose();
              openBot(name, "work");
            }}
          />
        </div>
      )}
    </ViewShell>
  );
}
