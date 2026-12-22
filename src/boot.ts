import { renameAgent } from "./agent";
import { errorText, loadConfig, watchStart, type Config } from "./api";
import { useGit } from "./gitStore";
import { useGithub } from "./github";
import { useJig } from "./store";
import { toast } from "./ui/toast";

/** Errores del webview → log en disco (en el .app no hay consola a mano). */
export function forwardErrors(log: (level: string, message: string) => void): void {
  window.addEventListener("error", (e) => log("error", `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => {
    const message = errorText(e.reason);
    // Monaco cancela promesas internas al cerrar editores ("Canceled"): no es un error.
    if (message === "Canceled" || (e.reason instanceof Error && e.reason.name === "Canceled")) return;
    log("rejection", message);
  });
}

/** Renombres entre dos configs: mismo proyecto = misma carpeta. */
export function findRenames(before: Config | null, after: Config): Map<string, string> {
  const renames = new Map<string, string>();
  for (const project of after.projects) {
    const old = before?.projects.find((p) => p.path === project.path);
    if (old && old.name !== project.name) renames.set(old.name, project.name);
  }
  return renames;
}

function remapKeys<T>(record: Record<string, T>, renames: Map<string, string>, keep: Set<string>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record)
      .map(([key, value]) => [renames.get(key) ?? key, value] as const)
      .filter(([key]) => keep.has(key)),
  );
}

/**
 * El estado por proyecto (terminales vivas, pestañas, carpetas abiertas) está
 * indexado por nombre: al renombrar se mueve al nombre nuevo y lo de proyectos
 * quitados se descarta, así no reaparece si se vuelve a crear uno igual.
 */
function migrateProjectState(before: Config | null, after: Config): void {
  const renames = findRenames(before, after);
  const keep = new Set(after.projects.map((p) => p.name));
  const rename = (name: string) => renames.get(name) ?? name;
  useJig.setState((s) => ({
    activeProject: s.activeProject ? rename(s.activeProject) : null,
    started: s.started.map(rename).filter((n) => keep.has(n)),
    restarts: remapKeys(s.restarts, renames, keep),
    tabs: remapKeys(s.tabs, renames, keep),
    expandedDirs: remapKeys(s.expandedDirs, renames, keep),
    // Terminales: si no se mueven, la de Claude y las tareas se relanzan al renombrar.
    sessionStartup: remapKeys(s.sessionStartup, renames, keep),
    mainRestarts: remapKeys(s.mainRestarts, renames, keep),
    taskPanes: remapKeys(s.taskPanes, renames, keep),
    activeExtra: remapKeys(s.activeExtra, renames, keep),
    // Los splits también: perderlos al renombrar cerraba sus terminales con lo que corrían.
    splits: remapKeys(s.splits, renames, keep),
    focusedSplit: remapKeys(s.focusedSplit, renames, keep),
    botTab: remapKeys(s.botTab, renames, keep),
  }));
  useGithub.setState((s) => ({ prs: remapKeys(s.prs, renames, keep) }));
  for (const [from, to] of renames) renameAgent(from, to);
  useGit.setState((s) => ({ byProject: remapKeys(s.byProject, renames, keep) }));
}

/**
 * Aplica una config ya registrada en el backend: estado, watcher (usa las raíces
 * que el backend acaba de calcular) y cambios de git de todos los proyectos.
 */
export function applyConfig(config: Config): void {
  migrateProjectState(useJig.getState().config, config);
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
  }).catch((e: unknown) => {
    console.error("[jig] el watcher no arrancó", e);
    // Sin watcher nada se actualiza solo: que se sepa, en vez de mostrar datos viejos callado.
    toast.error("No pude vigilar tus archivos", `Los cambios no se van a ver solos hasta reiniciar Jig. ${errorText(e)}`);
  });
  for (const project of config.projects) useGit.getState().refresh(project);
}

export function bootConfig(): Promise<void> {
  return loadConfig()
    .then(applyConfig)
    .catch((e: unknown) => useJig.getState().setConfig(null, errorText(e)));
}
