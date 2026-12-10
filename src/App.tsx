import { useEffect, useRef, useState } from "react";

import { useAppearance } from "./appearance";
import { AsciiSpinner } from "./ui/Ascii";
import { AsciiGl } from "./ui/AsciiGl";
import { AsciiLogo } from "./ui/AsciiLogo";
import { ClaudeView } from "./claude/ClaudeView";
import { AgentsView } from "./agents/AgentsView";
import { BotsPage } from "./bots/BotsPage";
import { HarnessView } from "./harness/HarnessView";
import { FolderX, LockKeyhole } from "lucide-react";

import { bootConfig } from "./boot";
import "./code/monaco";
import { useGlobalHotkeys } from "./hotkeys";
import { CommandPalette } from "./palette/CommandPalette";
import { Settings } from "./settings/Settings";
import { Sidebar } from "./sidebar/Sidebar";
import { clamp, LIMITS, useJig } from "./store";
import { EmptyState, Splitter } from "./ui/primitives";
import { MotionRoot } from "./ui/motion";
import { Toaster } from "./ui/toast";
import { Workspace } from "./workspace/Workspace";
import "./App.css";

function SidebarResizer() {
  const width = useJig((s) => s.layout.sidebarWidth);
  const setLayout = useJig((s) => s.setLayout);
  const dragStart = useRef(width);
  return (
    <Splitter
      orientation="vertical"
      label="Ancho de la barra lateral"
      onDragStart={() => (dragStart.current = width)}
      onDrag={(delta) =>
        setLayout({
          sidebarWidth: clamp(dragStart.current + delta, LIMITS.sidebarWidth),
        })
      }
    />
  );
}

/** Si la carga tarda, casi siempre es macOS esperando que aceptes el permiso de Documentos. */
const SLOW_BOOT_MS = 1500;

function BootScreen() {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SLOW_BOOT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main className="app boot-error boot" data-tauri-drag-region>
      <AsciiGl pattern="plasma" cols={120} rows={34} className="boot-art" />
      <div className="boot-center">
        <AsciiLogo />
        {isSlow ? (
          <EmptyState icon={LockKeyhole} title="Esperando permiso de macOS">
            Si ves un aviso pidiendo acceso a Documentos, tocá Permitir: Jig lo necesita para abrir tus
            proyectos. Si no aparece, revisá Ajustes del Sistema → Privacidad y seguridad → Archivos y carpetas.
          </EmptyState>
        ) : (
          <p className="boot-status">
            <AsciiSpinner label="Abriendo" /> Abriendo tus proyectos…
          </p>
        )}
      </div>
    </main>
  );
}

function App() {
  const config = useJig((s) => s.config);
  const configError = useJig((s) => s.configError);
  const activeName = useJig((s) => s.activeProject);
  const route = useJig((s) => s.route);
  const isSidebarOpen = useJig((s) => s.layout.isSidebarOpen);
  const active = config?.projects.find((p) => p.name === activeName);
  useGlobalHotkeys();
  useAppearance();

  useEffect(() => {
    void bootConfig();
  }, []);

  if (configError && !config) {
    return (
      <main className="app boot-error" data-tauri-drag-region>
        <EmptyState
          icon={FolderX}
          title="No pude cargar tus proyectos"
          tone="error"
        >
          <p>{configError}</p>
          <p>
            Revisá <code>~/.config/jig/proyectos.toml</code> y volvé a abrir
            Jig.
          </p>
        </EmptyState>
      </main>
    );
  }
  if (!config) return <BootScreen />;

  return (
    <MotionRoot>
      <main className={`app ${isSidebarOpen ? "" : "is-sidebar-hidden"}`}>
        {isSidebarOpen && (
          <>
            <Sidebar config={config} />
            <SidebarResizer />
          </>
        )}
        {/* El workspace no se desmonta al abrir Ajustes: desmontarlo mataría las terminales. */}
        <div className="main-area" hidden={route !== "workspace"}>
          {active ? (
            <Workspace config={config} active={active} />
          ) : (
            <section className="workspace">
              <EmptyState icon={FolderX} title="Todavía no hay proyectos">
                Agregá el primero en Ajustes → Proyectos.
              </EmptyState>
            </section>
          )}
        </div>
        {route === "settings" && <Settings />}
        {route === "claude" && <ClaudeView />}
        {route === "agents" && <AgentsView />}
        {route === "harness" && <HarnessView />}
        {route === "bots" && <BotsPage />}
        <CommandPalette />
        <Toaster />
      </main>
    </MotionRoot>
  );
}

export default App;
