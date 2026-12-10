import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronRight, ImageUp, Plus, Trash2 } from "lucide-react";

import { errorText, loadBot, saveBot, saveConfig, type Project } from "../api";
import { applyConfig } from "../boot";
import { useBotLogos } from "../bots";
import { ProjectDot } from "../sidebar/Sidebar";
import { useJig } from "../store";

async function pickLogo(): Promise<string | null> {
  const picked = await openDialog({
    multiple: false,
    title: "Elegí el logo del bot",
    filters: [{ name: "Logo", extensions: ["svg", "png"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/**
 * Clave de choque: en macOS «revisor» y «Revisor» son la misma carpeta, y Claude guarda
 * las sesiones con todo lo no alfanumérico como `-` («Dev Ops» = «Dev-Ops»).
 */
const nameKey = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]/g, "-");

/** Guarda en proyectos.toml los cambios de `edit` sobre la config actual y los aplica. */
async function updateProjects(edit: (projects: Project[]) => Project[]): Promise<void> {
  const config = useJig.getState().config;
  if (!config) throw new Error("La configuración todavía no cargó.");
  applyConfig(await saveConfig({ ...config, projects: edit(config.projects) }));
}

interface BotEditorProps {
  /** null = bot nuevo. */
  bot: Project | null;
  onDone?: () => void;
}

function BotEditor({ bot, onDone }: BotEditorProps) {
  const isNew = bot === null;
  const [isOpen, setIsOpen] = useState(isNew);
  const [name, setName] = useState(bot?.name ?? "");
  const [role, setRole] = useState("");
  const [plugins, setPlugins] = useState<string[]>([]);
  const [installed, setInstalled] = useState<string[]>([]);
  const [logo, setLogo] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const forgetLogo = useBotLogos((s) => s.forget);
  const config = useJig((s) => s.config);

  // Rol y plugins viven en la carpeta del bot: se leen al abrir el editor.
  useEffect(() => {
    if (!isOpen) return;
    loadBot(bot?.name ?? null)
      .then((files) => {
        setRole(files.role);
        setPlugins(files.plugins);
        setInstalled(files.installed);
      })
      .catch((e: unknown) => setStatus({ kind: "error", text: errorText(e) }));
  }, [isOpen, bot?.name]);

  const trimmed = name.trim();
  const nameError =
    isNew && config?.projects.some((p) => nameKey(p.name) === nameKey(trimmed))
      ? "Ya hay un proyecto o bot con ese nombre (o uno casi igual)."
      : null;
  const togglePlugin = (id: string) =>
    setPlugins((list) => (list.includes(id) ? list.filter((p) => p !== id) : [...list, id]));

  const save = async () => {
    setIsSaving(true);
    setStatus(null);
    try {
      const path = await saveBot(trimmed, role, plugins, logo);
      if (logo) forgetLogo(trimmed);
      if (isNew) await updateProjects((list) => [...list, { name: trimmed, path, bot: true }]);
      setLogo(null);
      setStatus({ kind: "ok", text: "Guardado. Reabrí la terminal del bot para que tome el rol y los plugins." });
      onDone?.();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setIsSaving(false);
    }
  };

  const remove = () => {
    if (!bot) return;
    forgetLogo(bot.name);
    updateProjects((list) => list.filter((p) => p.name !== bot.name)).catch((e: unknown) =>
      setStatus({ kind: "error", text: errorText(e) }),
    );
  };

  return (
    <li className={`project-editor ${isOpen ? "is-open" : ""}`}>
      {!isNew && (
        <button type="button" className="project-editor-head" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
          <ChevronRight size={14} strokeWidth={2} className={`chevron ${isOpen ? "is-open" : ""}`} aria-hidden />
          <ProjectDot project={bot} />
          <span className="pe-name truncate">{bot.name}</span>
          <span className="pe-path mono truncate">{bot.path}</span>
        </button>
      )}
      {isOpen && (
        <div className="project-form">
          <label className="field">
            <span className="field-label">Nombre</span>
            <input value={name} onChange={(e) => setName(e.target.value)} disabled={!isNew} spellCheck={false} />
            <span className="field-help">{nameError ?? "Es su carpeta en ~/.config/jig/bots/: no se cambia después. Si ya existió, retoma su conversación."}</span>
          </label>
          <div className="field">
            <span className="field-label">Logo (SVG o PNG)</span>
            <button type="button" className="btn btn-ghost" onClick={() => void pickLogo().then((p) => p && setLogo(p))}>
              <ImageUp size={14} strokeWidth={1.75} aria-hidden />
              {logo ? logo.split("/").pop() : "Elegir…"}
            </button>
          </div>
          <label className="field is-wide">
            <span className="field-label">Rol</span>
            <textarea
              className="bot-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              rows={6}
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
            <span className="field-help">Solo los marcados quedan activos para este bot.</span>
          </fieldset>
          <div className="project-form-foot">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!trimmed || !!nameError || isSaving}
              onClick={() => void save()}
            >
              {isSaving ? "Guardando…" : isNew ? "Crear bot" : "Guardar"}
            </button>
            {!isNew && (
              <button type="button" className="btn btn-danger" onClick={remove}>
                <Trash2 size={13} strokeWidth={1.75} aria-hidden />
                Quitar de Jig
              </button>
            )}
            {status && <span className={status.kind === "error" ? "form-error" : "field-help"}>{status.text}</span>}
          </div>
        </div>
      )}
    </li>
  );
}

export function BotsSection() {
  const config = useJig((s) => s.config);
  const bots = config?.projects.filter((p) => p.bot) ?? [];
  const [isAdding, setIsAdding] = useState(false);
  return (
    <div className="settings-page">
      <h2>Bots</h2>
      <p className="settings-lead">
        Cada bot es un trabajador: una sesión de Claude con su rol y sus plugins, en su propia carpeta
        (~/.config/jig/bots/). Quitar un bot no borra su carpeta.
      </p>
      <div className="settings-h3-row">
        <h3 className="settings-h3">Tus bots</h3>
        {!isAdding && (
          <button type="button" className="btn btn-ghost is-small" onClick={() => setIsAdding(true)}>
            <Plus size={13} strokeWidth={2} aria-hidden />
            Nuevo bot
          </button>
        )}
      </div>
      <ul className="project-editors">
        {isAdding && <BotEditor bot={null} onDone={() => setIsAdding(false)} />}
        {bots.map((b) => (
          <BotEditor key={b.name} bot={b} />
        ))}
      </ul>
    </div>
  );
}
