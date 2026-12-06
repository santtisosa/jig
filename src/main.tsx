import React from "react";
import ReactDOM from "react-dom/client";

import "./styles/base.css";

const isTauri = "__TAURI_INTERNALS__" in window;

async function start() {
  if (!isTauri) {
    // Navegador (solo dev): backend simulado para poder ver y probar la UI.
    if (!import.meta.env.DEV) throw new Error("Jig necesita ejecutarse dentro de la app.");
    document.documentElement.classList.add("no-glass");
    const { installMockBackend } = await import("./dev/mockBackend");
    installMockBackend();
  } else {
    const [{ invoke }, { forwardErrors }] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("./boot"),
    ]);
    forwardErrors((level, message) => void invoke("log_frontend", { level, message }).catch(() => undefined));
  }
  const { default: App } = await import("./App");
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
