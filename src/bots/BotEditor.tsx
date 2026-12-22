import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";

import { errorText, loadBot, saveBot, type Project } from "../api";
import { useJig } from "../store";
import { MetalRing } from "../ui/MetalRing";
import { useConfirm } from "../ui/useConfirm";
import { nameKey, removeBot, updateProjects } from "./actions";
import { BOT_ICONS, BotIcon, botIconKey, DEFAULT_BOT_ICON, TEMPLATE_ICONS } from "./icons";
import type { BotTemplate } from "./templates";

interface BotEditorProps {
  /** null = bot nuevo. */
  bot: Project | null;
  /** Bot nuevo desde una plantilla: nombre, rol, plugins e ícono precargados. */
  template?: BotTemplate;
  /** Tras guardar, con el nombre del bot. */
  onSaved?: (name: string) => void;
}

/** Formulario de un bot: nombre (solo al crear), ícono, rol y plugins. */
export function BotEditor({ bot, template, onSaved }: BotEditorProps) {
  const isNew = bot === null;
  // Carpeta ya creada por este editor (un paso posterior falló): reintentar la reusa, no choca.
  const createdDir = useRef<string | null>(null);
  const [name, setName] = useState(bot?.name ?? template?.name ?? "");
  const [role, setRole] = useState(template?.role ?? "");
  const [plugins, setPlugins] = useState<string[]>([]);
  const [installed, setInstalled] = useState<string[]>([]);
  const [icon, setIcon] = useState(() =>
    bot ? botIconKey(bot) : template ? (TEMPLATE_ICONS[template.slug] ?? DEFAULT_BOT_ICON) : DEFAULT_BOT_ICON,
  );
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // Hasta leer rol y plugins no se puede guardar: guardaría el rol vacío y todo apagado.
  const [isLoaded, setIsLoaded] = useState(false);
  const bumpBots = useJig((s) => s.bumpBots);
  const config = useJig((s) => s.config);

  // Rol y plugins viven en la carpeta del bot; una plantilla trae los suyos (solo los instalados).
  useEffect(() => {
    loadBot(bot?.name ?? null)
      .then((files) => {
        setInstalled(files.installed);
        if (template) setPlugins(template.plugins.filter((id) => files.installed.includes(id)));
        else {
          setRole(files.role);
          setPlugins(files.plugins);
        }
        setIsLoaded(true);
      })
      .catch((e: unknown) => setStatus({ kind: "error", text: errorText(e) }));
  }, [bot?.name, template]);

  const trimmed = name.trim();
  const nameError =
    isNew && config?.projects.some((p) => nameKey(p.name) === nameKey(trimmed))
      ? "Ya hay un proyecto o bot con ese nombre (o uno casi igual)."
      : null;
  const missing = template?.plugins.filter((id) => installed.length > 0 && !installed.includes(id)) ?? [];
  const togglePlugin = (id: string) =>
    setPlugins((list) => (list.includes(id) ? list.filter((p) => p !== id) : [...list, id]));

  const save = async () => {
    setIsSaving(true);
    setStatus(null);
    try {
      const path = await saveBot(trimmed, role, plugins, isNew && createdDir.current !== trimmed);
      if (isNew) createdDir.current = trimmed;
      if (isNew) await updateProjects((list) => [...list, { name: trimmed, path, bot: true, icon }]);
      else if (bot && bot.icon !== icon)
        await updateProjects((list) => list.map((p) => (p.name === bot.name ? { ...p, icon } : p)));
      bumpBots();
      setStatus({ kind: "ok", text: isNew ? "Creado." : "Guardado. Empezá una conversación nueva para que tome los cambios." });
      onSaved?.(trimmed);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setIsSaving(false);
    }
  };

  const remove = () => {
    if (!bot) return;
    removeBot(bot.name).catch((e: unknown) => setStatus({ kind: "error", text: errorText(e) }));
  };

  const { isConfirming: isRemoving, onClick: onRemove } = useConfirm(remove);

  const canSave = isLoaded && trimmed !== "" && !nameError && !isSaving;
  const saveButton = (
    <button
      type="button"
      className="btn btn-primary"
      disabled={!canSave}
      onClick={() => void save()}
    >
      {isSaving ? "Guardando…" : isNew ? "Crear bot" : "Guardar"}
    </button>
  );
  return (
    <div className="project-form bot-form">
      <label className="field">
        <span className="field-label">Nombre</span>
        <input value={name} onChange={(e) => setName(e.target.value)} disabled={!isNew} spellCheck={false} />
        <span className="field-help">
          {nameError ?? "Es su carpeta en ~/.config/jig/bots/: no se cambia después."}
        </span>
      </label>
      <fieldset className="field is-wide bot-icons">
        <legend className="field-label">Ícono</legend>
        <div className="bot-icon-picker" role="radiogroup" aria-label="Ícono del bot">
          {Object.entries(BOT_ICONS).map(([key, { label }]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={icon === key}
              aria-label={label}
              title={label}
              className={icon === key ? "bot-icon-choice is-selected" : "bot-icon-choice"}
              onClick={() => setIcon(key)}
            >
              <BotIcon iconKey={key} size={16} />
            </button>
          ))}
        </div>
      </fieldset>
      <label className="field is-wide">
        <span className="field-label">Rol</span>
        <textarea
          className="bot-role"
          value={role}
          onChange={(e) => setRole(e.target.value)}
          rows={8}
          placeholder="Sos el revisor de código. Cuando te pase un PR, …"
        />
        <span className="field-help">Se guarda como CLAUDE.md en la carpeta del bot.</span>
      </label>
      <fieldset className="field is-wide bot-plugins">
        <legend className="field-label">
          Plugins ({plugins.length} de {installed.length})
        </legend>
        {installed.map((id) => (
          <label key={id} className="bot-plugin">
            <input type="checkbox" checked={plugins.includes(id)} onChange={() => togglePlugin(id)} />
            <span className="mono truncate">{id}</span>
          </label>
        ))}
        <span className="field-help">
          Solo los marcados quedan activos para este bot.
          {missing.length > 0 && ` La plantilla usa además ${missing.join(", ")}: instalalos con /plugin para sumarlos.`}
        </span>
      </fieldset>
      <div className="project-form-foot">
        {isNew ? <MetalRing isOn={canSave}>{saveButton}</MetalRing> : saveButton}
        {!isNew && (
          <button type="button" className="btn btn-danger" onClick={onRemove}>
            <Trash2 size={13} strokeWidth={1.75} aria-hidden />
            {isRemoving ? "¿Quitarlo?" : "Quitar de Jig"}
          </button>
        )}
        {status && <span className={status.kind === "error" ? "form-error" : "field-help"}>{status.text}</span>}
      </div>
    </div>
  );
}
