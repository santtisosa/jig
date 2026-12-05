import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { sendNotification, isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { Minus, Plus } from "lucide-react";

import { configFilePath, errorText } from "../api";
import { bootConfig } from "../boot";
import { clamp, LIMITS, useJig } from "../store";
import { Kbd } from "../ui/primitives";

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const set = (v: number) => onChange(clamp(v, LIMITS.fontSize));
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Achicar ${label}`} onClick={() => set(value - 1)} disabled={value <= LIMITS.fontSize[0]}>
        <Minus size={13} strokeWidth={2} aria-hidden />
      </button>
      <span className="stepper-value tabular" aria-live="polite">
        {value} px
      </span>
      <button type="button" aria-label={`Agrandar ${label}`} onClick={() => set(value + 1)} disabled={value >= LIMITS.fontSize[1]}>
        <Plus size={13} strokeWidth={2} aria-hidden />
      </button>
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
      <div className="setting-list">
        <SettingRow title="Tamaño de la terminal">
          <Stepper label="terminal" value={prefs.terminalFontSize} onChange={(v) => setPrefs({ terminalFontSize: v })} />
        </SettingRow>
        <SettingRow title="Tamaño del editor">
          <Stepper label="editor" value={prefs.editorFontSize} onChange={(v) => setPrefs({ editorFontSize: v })} />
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
  ["⌘1 … ⌘9", "Ir al proyecto N de la barra lateral"],
  ["⌃⇥  /  ⌃⇧⇥", "Proyecto siguiente / anterior"],
  ["⌘B", "Mostrar u ocultar la barra lateral"],
  ["⌘J", "Mostrar u ocultar el panel de código"],
  ["⌘S", "Guardar el archivo (en el editor)"],
  ["⌘W", "Cerrar la pestaña del editor"],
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
