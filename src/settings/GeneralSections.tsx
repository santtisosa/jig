import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { sendNotification, isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { Minus, Plus } from "lucide-react";

import { configFilePath, errorText } from "../api";
import { bootConfig } from "../boot";
import { clamp, LIMITS, useJig, type ProjectMarker } from "../store";
import { Kbd } from "../ui/primitives";
import {
  TERMINAL_FONTS,
  TERMINAL_THEMES,
  type CursorStyle,
  type TerminalFontId,
  type TerminalThemeId,
} from "../terminal/theme";

interface StepperProps {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  range?: readonly [number, number];
  format?: (v: number) => string;
}

function Stepper({ label, value, onChange, step = 1, range = LIMITS.fontSize, format = (v) => `${v} px` }: StepperProps) {
  // Redondeo: 1.25 + 0.05 no debe quedar en 1.3000000000000003.
  const set = (v: number) => onChange(Math.round(clamp(v, range) * 100) / 100);
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Bajar ${label}`} onClick={() => set(value - step)} disabled={value <= range[0]}>
        <Minus size={13} strokeWidth={2} aria-hidden />
      </button>
      <span className="stepper-value tabular" aria-live="polite">
        {format(value)}
      </span>
      <button type="button" aria-label={`Subir ${label}`} onClick={() => set(value + step)} disabled={value >= range[1]}>
        <Plus size={13} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

/** Muestra de la terminal con el formato elegido, antes de mirarla de verdad. */
function TerminalPreview() {
  const prefs = useJig((s) => s.prefs);
  const theme = TERMINAL_THEMES[prefs.terminalTheme].theme;
  return (
    <div
      className="term-preview"
      aria-hidden
      style={{
        background: theme.background,
        color: theme.foreground,
        fontFamily: TERMINAL_FONTS[prefs.terminalFont].family,
        fontSize: prefs.terminalFontSize,
        lineHeight: prefs.terminalLineHeight,
      }}
    >
      <div>
        <span style={{ color: theme.magenta }}>●</span> Cambié <b>format.ts</b> para mostrar precios en pesos.
      </div>
      <div>
        <span style={{ color: theme.green }}>+ export function</span> <span style={{ color: theme.blue }}>money</span>(value)
      </div>
      <div>
        <span style={{ color: theme.red }}>- return</span> <span style={{ color: theme.yellow }}>"$"</span> + value
      </div>
      <div>
        <span style={{ color: theme.brightBlack }}>&gt;</span>{" "}
        <span className={`preview-cursor is-${prefs.cursorStyle}`} style={{ "--cursor": theme.cursor } as React.CSSProperties}>
          &nbsp;
        </span>
      </div>
    </div>
  );
}

/** Flechas dentro de un grupo de radios: mueven la selección (patrón ARIA radiogroup). */
function radioKeys<T>(options: readonly T[], value: T, onChange: (v: T) => void) {
  return (e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(options.indexOf(value) + step + options.length) % options.length];
    onChange(next);
    // El foco sigue a la opción elegida.
    requestAnimationFrame(() =>
      (e.currentTarget.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus(),
    );
  };
}

function ChoiceGroup<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={label}
      onKeyDown={radioKeys(options.map(([id]) => id), value, onChange)}
    >
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={value === id ? 0 : -1}
          className={value === id ? "is-on" : ""}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, isOn, onChange }: { label: string; isOn: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={isOn} aria-label={label} className="toggle" onClick={() => onChange(!isOn)}>
      <span className="toggle-thumb" />
    </button>
  );
}

function SettingRow({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <span className="setting-title">{title}</span>
        {help && <span className="setting-help">{help}</span>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function AppearanceSection() {
  const prefs = useJig((s) => s.prefs);
  const setPrefs = useJig((s) => s.setPrefs);
  const [notifyResult, setNotifyResult] = useState<string | null>(null);

  const testNotification = async () => {
    try {
      const isGranted = (await isPermissionGranted()) || (await requestPermission()) === "granted";
      if (!isGranted) {
        setNotifyResult("macOS no dio permiso. Activalo en Ajustes del Sistema → Notificaciones → Jig.");
        return;
      }
      sendNotification({ title: "Jig", body: "Así te aviso cuando Claude termina en segundo plano." });
      setNotifyResult("Enviada.");
    } catch (e) {
      setNotifyResult(`No se pudo: ${errorText(e)}`);
    }
  };

  return (
    <div className="settings-page">
      <h2>Apariencia y comportamiento</h2>

      <h3 className="settings-h3">Terminal</h3>
      <TerminalPreview />
      <div
        className="theme-cards"
        role="radiogroup"
        aria-label="Tema de la terminal"
        onKeyDown={radioKeys(Object.keys(TERMINAL_THEMES) as TerminalThemeId[], prefs.terminalTheme, (id) =>
          setPrefs({ terminalTheme: id }),
        )}
      >
        {(Object.keys(TERMINAL_THEMES) as TerminalThemeId[]).map((id) => {
          const { label, theme } = TERMINAL_THEMES[id];
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={prefs.terminalTheme === id}
              tabIndex={prefs.terminalTheme === id ? 0 : -1}
              className={`theme-card ${prefs.terminalTheme === id ? "is-on" : ""}`}
              onClick={() => setPrefs({ terminalTheme: id })}
            >
              <span className="theme-swatch" style={{ background: theme.background }}>
                {[theme.red, theme.green, theme.yellow, theme.blue, theme.magenta].map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              {label}
            </button>
          );
        })}
      </div>
      <div className="setting-list">
        <SettingRow title="Fuente">
          <select
            value={prefs.terminalFont}
            onChange={(e) => setPrefs({ terminalFont: e.target.value as TerminalFontId })}
            aria-label="Fuente de la terminal"
          >
            {(Object.keys(TERMINAL_FONTS) as TerminalFontId[]).map((id) => (
              <option key={id} value={id}>
                {TERMINAL_FONTS[id].label}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow title="Tamaño">
          <Stepper label="tamaño de la terminal" value={prefs.terminalFontSize} onChange={(v) => setPrefs({ terminalFontSize: v })} />
        </SettingRow>
        <SettingRow title="Interlineado">
          <Stepper
            label="interlineado"
            value={prefs.terminalLineHeight}
            step={0.05}
            range={LIMITS.lineHeight}
            format={(v) => v.toFixed(2)}
            onChange={(v) => setPrefs({ terminalLineHeight: v })}
          />
        </SettingRow>
        <SettingRow title="Cursor">
          <ChoiceGroup<CursorStyle>
            label="Forma del cursor"
            value={prefs.cursorStyle}
            options={[
              ["bar", "Barra"],
              ["block", "Bloque"],
              ["underline", "Subrayado"],
            ]}
            onChange={(v) => setPrefs({ cursorStyle: v })}
          />
        </SettingRow>
        <SettingRow title="Cursor parpadeante">
          <Toggle label="Cursor parpadeante" isOn={prefs.cursorBlink} onChange={(v) => setPrefs({ cursorBlink: v })} />
        </SettingRow>
      </div>

      <h3 className="settings-h3">Barra lateral</h3>
      <div className="setting-list">
        <SettingRow title="Indicador de cada proyecto" help="Los colores se eligen en Proyectos.">
          <ChoiceGroup<ProjectMarker>
            label="Indicador de cada proyecto"
            value={prefs.projectMarker}
            options={[
              ["dot", "Punto de color"],
              ["stack", "Ícono del lenguaje"],
            ]}
            onChange={(v) => setPrefs({ projectMarker: v })}
          />
        </SettingRow>
      </div>

      <h3 className="settings-h3">Editor y avisos</h3>
      <div className="setting-list">
        <SettingRow title="Tamaño del editor">
          <Stepper label="tamaño del editor" value={prefs.editorFontSize} onChange={(v) => setPrefs({ editorFontSize: v })} />
        </SettingRow>
        <SettingRow title="Diffs lado a lado" help="Si el panel es angosto, se muestran en una columna igual.">
          <Toggle label="Diffs lado a lado" isOn={prefs.diffSideBySide} onChange={(v) => setPrefs({ diffSideBySide: v })} />
        </SettingRow>
        <SettingRow
          title="Avisarme cuando Claude termina"
          help="Notificación de macOS cuando un proyecto que no estás mirando queda esperando."
        >
          <Toggle label="Avisarme cuando Claude termina" isOn={prefs.notifyWhenDone} onChange={(v) => setPrefs({ notifyWhenDone: v })} />
        </SettingRow>
        <SettingRow title="Probar la notificación" help={notifyResult ?? undefined}>
          <button type="button" className="btn btn-ghost" onClick={() => void testNotification()}>
            Enviar una de prueba
          </button>
        </SettingRow>
      </div>
    </div>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["⌘K", "Buscar proyectos, archivos y acciones"],
  ["⌘P", "Buscar un archivo del proyecto"],
  ["⌘⇧F", "Buscar texto en todo el proyecto"],
  ["⌘⇧B", "Correr una tarea (scripts, make, cargo, go)"],
  ["/ en ⌘K", "Comandos y skills de Claude"],
  ["⌘ + clic", "Abrir archivo:línea desde la terminal"],
  ["⌘1 … ⌘9", "Ir al proyecto N de la barra lateral"],
  ["⌃⇥  /  ⌃⇧⇥", "Proyecto siguiente / anterior"],
  ["⌘B", "Mostrar u ocultar la barra lateral"],
  ["⌘J", "Mostrar u ocultar el panel de código"],
  ["⌘S", "Guardar el archivo (en el editor)"],
  ["⌘W", "Cerrar la pestaña del editor"],
  ["⌘I", "Mencionar el archivo o las líneas seleccionadas en Claude"],
  ["⌘L", "Escribirle a Claude en el compositor (@archivos, varias líneas)"],
  ["⌘F", "Buscar en la terminal"],
  ["⌘,", "Abrir ajustes"],
  ["esc", "Cerrar la búsqueda o volver de ajustes"],
];

export function ShortcutsSection() {
  return (
    <div className="settings-page">
      <h2>Atajos de teclado</h2>
      <dl className="shortcut-list">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={keys} className="shortcut-row">
            <dt>{action}</dt>
            <dd>
              <Kbd>{keys}</Kbd>
            </dd>
          </div>
        ))}
      </dl>
      <p className="settings-help">
        Dentro de la terminal, las teclas van a Claude: ⌘K y ⌘P siguen funcionando porque Jig las toma antes.
      </p>
    </div>
  );
}

export function AboutSection() {
  const [version, setVersion] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
    configFilePath().then(setPath).catch(() => setPath(null));
  }, []);

  const reload = () => {
    setStatus("Recargando…");
    void bootConfig().then(() => setStatus(useJig.getState().configError ?? "Configuración recargada."));
  };

  return (
    <div className="settings-page">
      <h2>Jig {version && <span className="muted mono">v{version}</span>}</h2>
      <p className="settings-lead">Tu entorno para trabajar con Claude Code: terminales por proyecto, cambios en vivo y editor.</p>
      <div className="setting-list">
        <SettingRow title="Archivo de configuración" help={path ?? undefined}>
          <div className="button-row">
            <button type="button" className="btn btn-ghost" disabled={!path} onClick={() => path && void revealItemInDir(path)}>
              Mostrar en Finder
            </button>
            <button type="button" className="btn btn-ghost" disabled={!path} onClick={() => path && void openPath(path)}>
              Abrir
            </button>
          </div>
        </SettingRow>
        <SettingRow title="Recargar configuración" help={status ?? "Si editaste el TOML a mano, aplicalo sin reiniciar."}>
          <button type="button" className="btn btn-ghost" onClick={reload}>
            Recargar
          </button>
        </SettingRow>
        <SettingRow title="Registro de errores" help="~/Library/Logs/jig/frontend.log">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              const home = path?.split("/.config/")[0];
              if (home) void revealItemInDir(`${home}/Library/Logs/jig/frontend.log`).catch(() => setStatus("Todavía no hay errores registrados."));
            }}
          >
            Mostrar en Finder
          </button>
        </SettingRow>
      </div>
    </div>
  );
}
