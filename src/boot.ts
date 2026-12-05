import { errorText, loadConfig, watchStart, type Config } from "./api";
import { useGit } from "./gitStore";
import { useJig } from "./store";

/** Errores del webview → log en disco (en el .app no hay consola a mano). */
export function forwardErrors(log: (level: string, message: string) => void): void {
  window.addEventListener("error", (e) => log("error", `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => log("rejection", errorText(e.reason)));
}

/**
 * Aplica una config ya registrada en el backend: estado, watcher (usa las raíces
 * que el backend acaba de calcular) y cambios de git de todos los proyectos.
 */
export function applyConfig(config: Config): void {
  const { setConfig, activate, activeProject, started, pushFsChanges } = useJig.getState();
  setConfig(config, null);
  // Sesión: vuelve la pestaña activa; si ya no existe (renombrada/borrada), la primera.
  // Si ya estaba andando (guardar desde Ajustes), no se toca: no saca al usuario de Ajustes.
  const restored = config.projects.find((p) => p.name === activeProject) ?? config.projects[0];
  if (restored && !(restored.name === activeProject && started.includes(restored.name))) {
    activate(restored.name);
  }
  watchStart((paths) => {
    pushFsChanges(paths);
    useGit.getState().refreshTouched(useJig.getState().config?.projects ?? [], paths);
  }).catch((e: unknown) => console.error("[jig] el watcher no arrancó", e));
  for (const project of config.projects) useGit.getState().refresh(project);
}

export function bootConfig(): Promise<void> {
  return loadConfig()
    .then(applyConfig)
    .catch((e: unknown) => useJig.getState().setConfig(null, errorText(e)));
}
