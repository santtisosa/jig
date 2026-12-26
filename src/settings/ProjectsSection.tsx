import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronRight, FolderOpen, Plus, Trash2, X } from "lucide-react";

import { errorText, type Config, type Group, type Project } from "../api";
import { changeConfig } from "../configWrites";
import { COLOR_LABEL, COLOR_NAMES, colorOf } from "../lib/colors";
import { basename } from "../lib/paths";
import { useJig } from "../store";
import { validateConfig } from "./validate";

function Swatches({ value, onChange, allowInherit }: { value?: string; onChange: (c?: string) => void; allowInherit?: boolean }) {
  return (
    <div className="swatches" role="radiogroup" aria-label="Color">
      {allowInherit && (
        <button
          type="button"
          role="radio"
          aria-checked={!value}
          className={`swatch is-inherit ${!value ? "is-on" : ""}`}
          title="Usar el color del grupo"
          onClick={() => onChange(undefined)}
        />
      )}
      {COLOR_NAMES.map((name) => (
        <button
          key={name}
          type="button"
          role="radio"
          aria-checked={value === name}
          aria-label={COLOR_LABEL[name]}
          title={COLOR_LABEL[name]}
          className={`swatch ${value === name ? "is-on" : ""}`}
          style={{ background: colorOf(name) }}
          onClick={() => onChange(name)}
        />
      ))}
    </div>
  );
}

async function pickFolder(current?: string): Promise<string | null> {
  const picked = await openDialog({ directory: true, multiple: false, defaultPath: current, title: "Elegí la carpeta del proyecto" });
  return typeof picked === "string" ? picked : null;
}

interface ProjectEditorProps {
  project: Project;
  groups: Group[];
  onChange: (next: Project) => void;
  onRemove: () => void;
  error?: string;
}

function ProjectEditor({ project, groups, onChange, onRemove, error }: ProjectEditorProps) {
  const [isOpen, setIsOpen] = useState(!project.path);
  const groupColor = groups.find((g) => g.name === project.group)?.color;
  const extras = project.extra_panes ?? [];
  const set = (patch: Partial<Project>) => onChange({ ...project, ...patch });

  return (
    <li className={`project-editor ${isOpen ? "is-open" : ""} ${error ? "has-error" : ""}`}>
      <button type="button" className="project-editor-head" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <ChevronRight size={14} strokeWidth={2} className={`chevron ${isOpen ? "is-open" : ""}`} aria-hidden />
        <span className="row-dot" style={{ "--dot": colorOf(project.color ?? groupColor) } as React.CSSProperties} />
        <span className="pe-name truncate">{project.name || "Proyecto sin nombre"}</span>
        <span className="pe-path mono truncate">{project.path || "Sin carpeta"}</span>
      </button>
      {error && <p className="form-error">{error}</p>}
      {isOpen && (
        <div className="project-form">
          <label className="field">
            <span className="field-label">Nombre</span>
            <input value={project.name} onChange={(e) => set({ name: e.target.value })} spellCheck={false} />
          </label>
          <label className="field">
            <span className="field-label">Grupo</span>
            <select value={project.group ?? ""} onChange={(e) => set({ group: e.target.value || undefined })}>
              <option value="">Sin grupo</option>
              {groups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <div className="field is-wide">
            <span className="field-label">Carpeta</span>
            <div className="field-inline">
              <input className="mono" value={project.path} onChange={(e) => set({ path: e.target.value })} spellCheck={false} />
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  void pickFolder(project.path).then((path) => {
                    if (path) set({ path, name: project.name || basename(path) });
                  })
                }
              >
                <FolderOpen size={14} strokeWidth={1.75} aria-hidden />
                Elegir…
              </button>
            </div>
          </div>
          <div className="field is-wide">
            <span className="field-label">Color</span>
            <Swatches value={project.color} onChange={(color) => set({ color })} allowInherit />
          </div>
          <label className="field is-wide">
            <span className="field-label">Comando de la terminal principal</span>
            <input
              className="mono"
              value={project.command ?? ""}
              placeholder="claude"
              onChange={(e) => set({ command: e.target.value.trim() ? e.target.value : undefined })}
              spellCheck={false}
            />
            <span className="field-help">
              Vacío = <code>claude</code> (retoma la última conversación si existe).
            </span>
          </label>
          <div className="field is-wide">
            <span className="field-label">Terminales extra</span>
            {extras.map((command, i) => (
              <div key={i} className="field-inline">
                <input
                  className="mono"
                  value={command}
                  onChange={(e) => set({ extra_panes: extras.map((c, j) => (j === i ? e.target.value : c)) })}
                  spellCheck={false}
                  aria-label={`Terminal extra ${i + 1}`}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Quitar esta terminal"
                  onClick={() => set({ extra_panes: extras.filter((_, j) => j !== i) })}
                >
                  <X size={14} strokeWidth={2} aria-hidden />
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost is-small" onClick={() => set({ extra_panes: [...extras, ""] })}>
              <Plus size={13} strokeWidth={2} aria-hidden />
              Agregar terminal
            </button>
          </div>
          <div className="project-form-foot">
            <button type="button" className="btn btn-danger" onClick={onRemove}>
              <Trash2 size={13} strokeWidth={1.75} aria-hidden />
              Quitar de Jig
            </button>
            <span className="field-help">No borra la carpeta: solo deja de aparecer en la barra lateral.</span>
          </div>
        </div>
      )}
    </li>
  );
}

function GroupsEditor({ draft, setDraft }: { draft: Config; setDraft: (c: Config) => void }) {
  const renameGroup = (index: number, name: string) => {
    const previous = draft.groups[index].name;
    setDraft({
      groups: draft.groups.map((g, i) => (i === index ? { ...g, name } : g)),
      projects: draft.projects.map((p) => (p.group === previous ? { ...p, group: name } : p)),
    });
  };
  const removeGroup = (index: number) => {
    const name = draft.groups[index].name;
    setDraft({
      groups: draft.groups.filter((_, i) => i !== index),
      projects: draft.projects.map((p) => (p.group === name ? { ...p, group: undefined } : p)),
    });
  };
  return (
    <div className="groups-editor">
      {draft.groups.map((g, i) => (
        <div key={i} className="group-editor">
          <input value={g.name} onChange={(e) => renameGroup(i, e.target.value)} aria-label="Nombre del grupo" spellCheck={false} />
          <Swatches
            value={g.color}
            onChange={(color) =>
              setDraft({ ...draft, groups: draft.groups.map((x, j) => (j === i ? { ...x, color: color ?? "white" } : x)) })
            }
          />
          <button type="button" className="icon-btn" aria-label={`Borrar el grupo ${g.name}`} title="Borrar grupo (sus proyectos quedan sin grupo)" onClick={() => removeGroup(i)}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-ghost is-small"
        onClick={() => setDraft({ ...draft, groups: [...draft.groups, { name: `Grupo ${draft.groups.length + 1}`, color: "violet" }] })}
      >
        <Plus size={13} strokeWidth={2} aria-hidden />
        Nuevo grupo
      </button>
    </div>
  );
}

/**
 * Borrador de la sección, fuera del componente: salir de Ajustes (Esc, ⌘2,
 * Volver) y volver no pierde lo que estabas editando. `keys` da identidad
 * estable a cada fila aunque se borre o agregue una (el índice se corre).
 */
interface SettingsDraft {
  draft: Config | null;
  /** Config de la que partió el borrador: si no hay ediciones, se adopta la nueva. */
  base: Config | null;
  keys: number[];
  nextKey: number;
}

const useSettingsDraft = create<SettingsDraft>()(() => ({ draft: null, base: null, keys: [], nextKey: 0 }));

function resetDraft(config: Config | null): void {
  const count = config?.projects.length ?? 0;
  useSettingsDraft.setState({
    draft: config,
    base: config,
    keys: Array.from({ length: count }, (_, i) => i),
    nextKey: count,
  });
}

export function ProjectsSection() {
  const config = useJig((s) => s.config);
  const { draft, keys, nextKey } = useSettingsDraft();
  const [status, setStatusState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // Arrancar del config actual si no había nada empezado (o la config cambió por afuera).
  useEffect(() => {
    // Sin ediciones propias (borrador == su base), la config nueva manda: guardar
    // nunca debe revertir un cambio hecho por afuera (TOML editado, recarga).
    const { draft: current, base } = useSettingsDraft.getState();
    if (!current || JSON.stringify(current) === JSON.stringify(base)) resetDraft(config);
  }, [config]);
  const setStatus = setStatusState;
  const setDraft = (next: Config | null) => {
    useSettingsDraft.setState({ draft: next });
    // Un "Guardado" viejo no puede tapar que hay cambios nuevos.
    setStatusState((s) => (s?.kind === "ok" ? null : s));
  };
  const [isSaving, setIsSaving] = useState(false);
  const errors = useMemo(() => (draft ? validateConfig(draft) : { global: [], byProject: {} }), [draft]);
  const base = useSettingsDraft((s) => s.base);
  const isDirty = JSON.stringify(draft) !== JSON.stringify(base);
  // Hay ediciones sin guardar y la config cambió por afuera desde que empezaste.
  const isStale = isDirty && JSON.stringify(base) !== JSON.stringify(config);
  const hasErrors = errors.global.length > 0 || Object.keys(errors.byProject).length > 0;

  if (!draft) return null;

  const updateProject = (index: number, next: Project) =>
    setDraft({ ...draft, projects: draft.projects.map((p, i) => (i === index ? next : p)) });

  const addProject = async () => {
    const path = await pickFolder();
    if (!path) return;
    useSettingsDraft.setState({ keys: [...keys, nextKey], nextKey: nextKey + 1 });
    setDraft({ ...draft, projects: [...draft.projects, { name: basename(path), path }] });
  };
  const removeProject = (index: number) => {
    useSettingsDraft.setState({ keys: keys.filter((_, j) => j !== index) });
    setDraft({ ...draft, projects: draft.projects.filter((_, j) => j !== index) });
  };

  const save = () => {
    setIsSaving(true);
    setStatus(null);
    const clean = (current: Config): Config => ({
      groups: draft.groups,
      projects: draft.projects.map((p) => {
        // El agente no se edita acá: vale el de ahora, no el de cuando empezaste a editar.
        const { agent } = current.projects.find((c) => c.name === p.name) ?? p;
        return { ...p, agent, extra_panes: (p.extra_panes ?? []).filter((c) => c.trim()) };
      }),
    });
    changeConfig(clean)
      .then((saved) => {
        resetDraft(saved);
        setStatus({ kind: "ok", text: "Guardado. La barra lateral ya está actualizada." });
      })
      .catch((e: unknown) => setStatus({ kind: "error", text: errorText(e) }))
      .finally(() => setIsSaving(false));
  };

  return (
    <div className="settings-page has-footer">
      <h2>Proyectos</h2>
      <p className="settings-lead">Cada proyecto abre su terminal con Claude en su carpeta. Se guardan en ~/.config/jig/proyectos.toml.</p>

      <h3 className="settings-h3">Grupos</h3>
      <GroupsEditor draft={draft} setDraft={setDraft} />

      <div className="settings-h3-row">
        <h3 className="settings-h3">Proyectos</h3>
        <button type="button" className="btn btn-ghost is-small" onClick={() => void addProject()}>
          <Plus size={13} strokeWidth={2} aria-hidden />
          Agregar proyecto
        </button>
      </div>
      <ul className="project-editors">
        {/* Los bots se editan en su propia sección (Ajustes › Bots). */}
        {draft.projects.map((p, i) => p.bot ? null : (
          <ProjectEditor
            key={keys[i] ?? `extra-${i}`}
            project={p}
            groups={draft.groups}
            error={errors.byProject[i]}
            onChange={(next) => updateProject(i, next)}
            onRemove={() => removeProject(i)}
          />
        ))}
      </ul>
      {errors.global.map((e) => (
        <p key={e} className="form-error">
          {e}
        </p>
      ))}

      <footer className={`save-bar ${isDirty || status ? "is-visible" : ""}`} aria-live="polite">
        <span className={`save-status ${status?.kind === "error" ? "is-error" : ""}`}>
          {status?.text ??
            (hasErrors
              ? "Corregí los campos marcados para guardar."
              : isStale
                ? "La configuración cambió por afuera mientras editabas: guardar la reemplaza."
                : "Tenés cambios sin guardar.")}
        </span>
        <button type="button" className="btn btn-ghost" disabled={!isDirty || isSaving} onClick={() => {
            resetDraft(config);
            setStatus(null);
          }}>
          Descartar
        </button>
        <button type="button" className="btn btn-primary" disabled={!isDirty || hasErrors || isSaving} onClick={save}>
          {isSaving ? "Guardando…" : "Guardar"}
        </button>
      </footer>
    </div>
  );
}
