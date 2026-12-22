import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { sendNotification, isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";

import { configFilePath, errorText, installedBrowsers } from "../api";
import { bootConfig } from "../boot";
import { LIMITS, useJig } from "../store";
import { ACTION_KEYS } from "../palette/itemActions";
import { Kbd } from "../ui/primitives";
import { ACCENT_HUE, ACCENT_LABEL, type Accent, type SidebarDensity, type SidebarGlass } from "../appearance";
import { ChoiceGroup, radioKeys, SettingRow, Stepper, Toggle } from "./controls";
import {
  TERMINAL_FONTS,
  TERMINAL_THEMES,
  type CursorStyle,
  type TerminalFontId,
  type TerminalThemeId,
} from "../terminal/theme";

/** Con qué navegador se abren los links (terminal, PRs, CI, puertos). */
function BrowserSelect() {
  const browser = useJig((s) => s.prefs.browser);
  const setPrefs = useJig((s) => s.setPrefs);
  const [installed, setInstalled] = useState<string[]>([]);
  useEffect(() => {
    installedBrowsers()
      .then(setInstalled)
      .catch((e: unknown) => console.warn("[ajustes] navegadores", errorText(e)));
  }, []);
  // Si el elegido ya no está instalado, se sigue mostrando (y al abrir avisa).
  const options = browser && !installed.includes(browser) ? [browser, ...installed] : installed;
  return (
    <select value={browser} onChange={(e) => setPrefs({ browser: e.target.value })} aria-label="Navegador para los links">
      <option value="">Predeterminado de macOS</option>
      {options.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  );
}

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
        <SettingRow
          title="Option como tecla Meta"
          help="Prendido: atajos de línea (Option+←/→, Option+B/F). Apagado: Option escribe caracteres, como @ # [ ] { } con teclado en español."
        >
          <Toggle label="Option como tecla Meta" isOn={prefs.optionIsMeta} onChange={(v) => setPrefs({ optionIsMeta: v })} />
        </SettingRow>
      </div>

      <h3 className="settings-h3">Interfaz</h3>
      <div className="setting-list">
        <SettingRow title="Color de acento" help="Botones, selección, foco y el medidor de Claude.">
          <div className="accent-swatches" role="radiogroup" aria-label="Color de acento">
            {(Object.keys(ACCENT_HUE) as Accent[]).map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={prefs.accent === id}
                aria-label={ACCENT_LABEL[id]}
                title={ACCENT_LABEL[id]}
                className={`accent-swatch ${prefs.accent === id ? "is-on" : ""}`}
                style={{ "--swatch": `oklch(0.6 0.2 ${ACCENT_HUE[id]})` } as React.CSSProperties}
                onClick={() => setPrefs({ accent: id })}
              />
            ))}
          </div>
        </SettingRow>
        <SettingRow title="Fondo de la barra lateral" help="Cuánto se ve el escritorio a través del vidrio.">
          <ChoiceGroup<SidebarGlass>
            label="Fondo de la barra lateral"
            value={prefs.sidebarGlass}
            options={[
              ["glass", "Vidrio"],
              ["subtle", "Sutil"],
              ["solid", "Opaco"],
            ]}
            onChange={(v) => setPrefs({ sidebarGlass: v })}
          />
        </SettingRow>
        <SettingRow title="Proyectos en la barra lateral" help="Detallada muestra rama, cambios, PR, puerto y el último turno de Claude.">
          <ChoiceGroup<SidebarDensity>
            label="Proyectos en la barra lateral"
            value={prefs.sidebarDensity}
            options={[
              ["detailed", "Detallada"],
              ["compact", "Compacta"],
            ]}
            onChange={(v) => setPrefs({ sidebarDensity: v })}
          />
        </SettingRow>
        <SettingRow title="Reducir animaciones" help="Sin transiciones ni movimiento (además del ajuste de macOS).">
          <Toggle label="Reducir animaciones" isOn={prefs.reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} />
        </SettingRow>
      </div>

      <h3 className="settings-h3">Editor y avisos</h3>
      <div className="setting-list">
        <SettingRow title="Abrir links en" help="Links de la terminal, PRs, CI y servidores locales.">
          <BrowserSelect />
        </SettingRow>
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
  ["⌘⇧J", "Ir al próximo agente que te necesita"],
  ["F7  /  ⇧F7", "Cambio siguiente / anterior del diff (pasa de archivo al llegar al final)"],
  ["V", "Marcar como visto el archivo elegido (en la lista de Cambios)"],
  ["⌘S", "Guardar el archivo (en el editor)"],
  ["⌘W", "Cerrar el split con foco o la pestaña del editor"],
  ["⌘D", "Abrir un shell al lado de la terminal"],
  ["⌘+  /  ⌘-  /  ⌘0", "Agrandar, achicar o restablecer la letra (terminal o editor)"],
  ["⌘⇧K", "Limpiar la terminal (con el shell libre)"],
  ["clic derecho", "Crear, renombrar o mandar a la Papelera (en el árbol de archivos)"],
  ["⌘I", "Mencionar el archivo o las líneas seleccionadas en Claude"],
  ["⌘L", "Escribirle a Claude en el compositor (@archivos, varias líneas)"],
  ["⌘F", "Buscar en la terminal"],
  ["⌘⇧A", "Agentes: en qué está cada Claude"],
  ["⌘⇧H", "Tareas: agentes que trabajan solos en segundo plano"],
  ["⌘⇧U", "Uso de Claude: tokens, costo, modelos y skills"],
  ["⌘↵", "Lanzar la tarea (en Tareas)"],
  ["⌘,", "Abrir ajustes"],
  ["esc", "Cerrar la búsqueda o volver de ajustes y vistas"],
];

/** Dentro de ⌘K, sobre el ítem elegido (el Action Panel de Raycast). Salen de ACTION_KEYS. */
const ACTION_SHORTCUTS: Array<[string, string]> = [
  ["⌘K", "Ver las acciones del ítem elegido"],
  ["↵", "Acción principal (abrir)"],
  ["⌘↵", "Acción secundaria (la primera del panel)"],
  [ACTION_KEYS.copyPath, "Copiar ruta"],
  [ACTION_KEYS.reveal, "Mostrar en Finder"],
  [ACTION_KEYS.edit, "Editar o configurar"],
  [ACTION_KEYS.duplicate, "Duplicar"],
  [ACTION_KEYS.refresh, "Relanzar o refrescar"],
  [ACTION_KEYS.remove, "Quitar (pide un segundo ↵)"],
];

function ShortcutList({ items }: { items: Array<[string, string]> }) {
  return (
    <dl className="shortcut-list">
      {items.map(([keys, action]) => (
        <div key={keys} className="shortcut-row">
          <dt>{action}</dt>
          <dd>
            <Kbd>{keys}</Kbd>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ShortcutsSection() {
  return (
    <div className="settings-page">
      <h2>Atajos de teclado</h2>
      <ShortcutList items={SHORTCUTS} />
      <h3>En la búsqueda (⌘K)</h3>
      <ShortcutList items={ACTION_SHORTCUTS} />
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
