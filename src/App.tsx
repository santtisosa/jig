import { useEffect, useState } from "react";
import { homeDir, join } from "@tauri-apps/api/path";

import { TerminalPane } from "./terminal/TerminalPane";
import "./App.css";

// Spike (tarea 0): una sola terminal con claude. Las pestañas llegan en la tarea 2.
const SPIKE_STARTUP = "claude";

function App() {
  const [cwd, setCwd] = useState<string | null>(null);

  useEffect(() => {
    homeDir()
      .then((home) => join(home, "Documents", "jig"))
      .then(setCwd)
      .catch((e: unknown) => console.error("[jig] no se pudo resolver la carpeta home", e));
  }, []);

  if (!cwd) return null;

  return (
    <main className="app">
      <TerminalPane cwd={cwd} startup={SPIKE_STARTUP} />
    </main>
  );
}

export default App;
