import { useEffect } from "react";

import { loadConfig, watchStart } from "./api";
import { CodePanel } from "./code/CodePanel";
import "./code/monaco";
import { Sidebar } from "./sidebar/Sidebar";
import { useJig } from "./store";
import { TerminalStack } from "./terminal/TerminalStack";
import "./App.css";

function App() {
  const config = useJig((s) => s.config);
  const configError = useJig((s) => s.configError);
  const activeName = useJig((s) => s.activeProject);
  const active = config?.projects.find((p) => p.name === activeName);

  useEffect(() => {
    const { setConfig, activate, activeProject, pushFsChanges } = useJig.getState();
    loadConfig()
      .then((cfg) => {
        setConfig(cfg, null);
        // Sesión: vuelve la pestaña activa; si ya no existe, la primera.
        const restored = cfg.projects.find((p) => p.name === activeProject) ?? cfg.projects[0];
        if (restored) activate(restored.name);
        // El watcher usa las raíces que `load_config` acaba de registrar.
        // Si falla, la app sigue andando sin refresco en vivo.
        watchStart(pushFsChanges).catch((e: unknown) => console.error("[jig] watcher", e));
      })
      .catch((e: unknown) => setConfig(null, String(e)));
  }, []);

  if (configError) {
    return (
      <main className="boot-error">
        <p>[jig] no pude cargar la config</p>
        <pre>{configError}</pre>
      </main>
    );
  }
  if (!config) return null;

  return (
    <main className="app">
      <Sidebar config={config} />
      <TerminalStack projects={config.projects} />
      {active && <CodePanel key={active.name} project={active} />}
    </main>
  );
}

export default App;
