import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Rocket } from "lucide-react";

import { errorText, harnessStart, type Project } from "../api";
import { useGit } from "../gitStore";
import { useDraftText } from "../lib/useDraftText";
import { useJig } from "../store";
import { AsciiSpinner } from "../ui/Ascii";
import { MetalRing } from "../ui/MetalRing";
import { toast } from "../ui/toast";
import { Card } from "../views/ViewShell";
import { addAutomation } from "./AutomationsCard";
import { cadenceLabel, MAX_AUTOMATION_BUDGET_USD, type Cadence } from "./automations";
import { TEMPLATES, type Template } from "./templates";

const MODELS = [
  ["haiku", "Haiku"],
  ["sonnet", "Sonnet"],
  ["opus", "Opus"],
] as const;
/** Presupuestos que se ofrecen (US$ por tarea). */
const BUDGETS = [0.5, 2, 5] as const;
const DEFAULT_TURNS = 40;

type Model = (typeof MODELS)[number][0];

interface Choice<T extends string | number> {
  value: T;
  label: string;
}

interface SegmentedProps<T extends string | number> {
  label: string;
  value: T;
  options: Choice<T>[];
  onChange: (v: T) => void;
}

function Segmented<T extends string | number>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? "is-on" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** El repo que contiene la carpeta del proyecto (no uno anidado). */
function useRepoOf(project: Project | undefined): string | null {
  return useGit((s) => {
    if (!project) return null;
    const repos = s.byProject[project.name]?.repos ?? [];
    const own = repos.find((r) => project.path === r.root || project.path.startsWith(`${r.root}/`));
    return (own ?? repos[0])?.root ?? null;
  });
}

/** Pone el cursor en el pedido (tecla N del tablero); enfocarlo lo despliega. */
export function focusPrompt(): void {
  document.querySelector<HTMLTextAreaElement>(".launch-prompt")?.focus();
}

/**
 * Pedido nuevo: plantilla, texto, proyecto, modo, modelo y presupuesto. ⌘↵ lanza.
 * En reposo es una línea, para que se vean las tareas; se despliega al enfocarla.
 */
export function LaunchCard() {
  const projects = useJig((s) => s.config?.projects ?? []);
  const active = useJig((s) => s.activeProject);
  const [projectName, setProjectName] = useState<string | null>(null);
  const projectOptions = useMemo(() => // Los bots no son repos git: el harness necesita una rama.
    projects.filter((p) => !p.bot && !p.path.includes("/.jig-worktrees/")), [projects]);
  const project = projectOptions.find((p) => p.name === (projectName ?? active)) ?? projectOptions[0];
  const repoRoot = useRepoOf(project);
  const [title, setTitle] = useDraftText("launch:title");
  const [prompt, setPrompt] = useDraftText("launch:prompt");
  const [mode, setMode] = useState<"edit" | "plan">("edit");
  const [model, setModel] = useState<Model>("sonnet");
  const [budget, setBudget] = useState<number>(2);
  const [useMine, setUseMine] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [repeat, setRepeat] = useState<Cadence | "no">("no");
  const [hour, setHour] = useState(9);
  const [weekday, setWeekday] = useState(1);

  const [isExpanded, setIsExpanded] = useState(false);
  const isEmpty = !title.trim() && !prompt.trim();
  const isOpen = isExpanded || !isEmpty;

  // Se pliega con un clic afuera, no al perder el foco: plegarla en el `mousedown` movería
  // el tablero antes del `mouseup` y el clic en una tarea no llegaría.
  useEffect(() => {
    if (!isExpanded || !isEmpty) return;
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Element && !e.target.closest(".launch-card")) setIsExpanded(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [isExpanded, isEmpty]);

  const reset = () => {
    setTitle("");
    setPrompt("");
    setIsExpanded(false);
  };

  const pick = (t: Template) => {
    setTitle(t.title);
    setPrompt(t.prompt);
    setMode(t.mode);
    setModel(t.model);
  };

  const launch = async () => {
    if (!project || !prompt.trim() || isBusy) return;
    if (!repoRoot) {
      toast.error("Ese proyecto no es un repo de git", "El harness trabaja en una rama propia: necesita git.");
      return;
    }
    const spec = {
      title: title.trim() || prompt.trim().split("\n")[0].slice(0, 60),
      prompt: prompt.trim(),
      project_name: project.name,
      project_path: project.path,
      repo_root: repoRoot,
      model,
      mode,
      budget_usd: budget,
      max_turns: DEFAULT_TURNS,
      use_user_settings: useMine,
    };
    if (repeat !== "no") {
      addAutomation(spec, repeat, hour, weekday);
      setRepeat("no");
      reset();
      toast.ok("Automatización creada", `${cadenceLabel({ cadence: repeat, hour, weekday })}, hasta US$ ${Math.min(budget, MAX_AUTOMATION_BUDGET_USD)} por vez.`);
      return;
    }
    setIsBusy(true);
    try {
      await harnessStart({ ...spec, title: title.trim() });
      reset();
      toast.ok("Tarea lanzada", mode === "edit" ? "Trabaja en su propia rama: tu código no se toca." : "Solo lee: no cambia archivos.");
    } catch (e) {
      toast.error("No pude lanzar la tarea", errorText(e));
    } finally {
      setIsBusy(false);
    }
  };

  const canLaunch = !isBusy && prompt.trim() !== "" && !!project;
  return (
    <Card className={`launch-card ${isOpen ? "is-open" : ""}`}>
      {isOpen && (
        <input className="launch-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (opcional)" aria-label="Título" />
      )}
      <textarea
        className="launch-prompt"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onFocus={() => setIsExpanded(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && isEmpty) {
            e.currentTarget.blur();
            setIsExpanded(false);
          }
          if (e.key === "Enter" && e.metaKey) {
            e.preventDefault();
            void launch();
          }
        }}
        placeholder={isOpen ? "¿Qué tiene que hacer? Sé concreto: qué, dónde y cómo saber que está bien." : "Pedile una tarea a un agente…"}
        rows={isOpen ? 4 : 1}
        aria-label="Pedido"
      />
      {isOpen && isEmpty && (
        <div className="template-chips" aria-label="Plantillas">
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="template-chip" onClick={() => pick(t)}>
              {t.label}
            </button>
          ))}
        </div>
      )}
      {isOpen && <div className="launch-options">
        <label className="launch-field">
          <span>Proyecto</span>
          <select value={project?.name ?? ""} onChange={(e) => setProjectName(e.target.value)}>
            {projectOptions.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <Segmented
          label="Modo"
          value={mode}
          options={[
            { value: "edit", label: "En su rama" },
            { value: "plan", label: "Solo leer" },
          ]}
          onChange={setMode}
        />
        <Segmented label="Modelo" value={model} options={MODELS.map(([value, label]) => ({ value, label }))} onChange={setModel} />
        <Segmented
          label="Presupuesto"
          value={budget}
          options={BUDGETS.map((b) => ({ value: b, label: `US$ ${Number.isInteger(b) ? b : b.toFixed(2).replace(".", ",")}` }))}
          onChange={setBudget}
        />
        <label className="launch-check" title="Con tus hooks, plugins y statusLine: más lento y caro, pero con tus reglas">
          <input type="checkbox" checked={useMine} onChange={(e) => setUseMine(e.target.checked)} />
          Con mis hooks y plugins
        </label>
        <label className="launch-field">
          <span>Repetir</span>
          <select value={repeat} onChange={(e) => setRepeat(e.target.value as Cadence | "no")}>
            <option value="no">Una vez</option>
            <option value="daily">Todos los días</option>
            <option value="weekdays">Días hábiles</option>
            <option value="weekly">Cada semana</option>
          </select>
        </label>
        {repeat === "weekly" && (
          <select className="launch-select" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} aria-label="Día">
            {["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"].map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        )}
        {repeat !== "no" && (
          <select className="launch-select" value={hour} onChange={(e) => setHour(Number(e.target.value))} aria-label="Hora">
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        )}
        <MetalRing className="launch-go" isOn={canLaunch}>
          <button type="button" className="btn btn-primary" onClick={() => void launch()} disabled={!canLaunch}>
            {isBusy ? (
              <AsciiSpinner label="Lanzando" />
            ) : repeat === "no" ? (
              <Rocket size={13} strokeWidth={1.75} aria-hidden />
            ) : (
              <CalendarClock size={13} strokeWidth={1.75} aria-hidden />
            )}
            {repeat === "no" ? "Lanzar" : "Programar"}
            <kbd className="kbd">⌘↵</kbd>
          </button>
        </MetalRing>
      </div>}
    </Card>
  );
}
