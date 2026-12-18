import { duplicateBotFiles, saveConfig, type Project } from "../api";
import { applyConfig } from "../boot";
import { useJig } from "../store";
import { botIconKey } from "./icons";

/**
 * Clave de choque: en macOS «revisor» y «Revisor» son la misma carpeta, y Claude guarda
 * las sesiones con todo lo no alfanumérico como `-` («Dev Ops» = «Dev-Ops»).
 */
export const nameKey = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]/g, "-");

/** Guarda en proyectos.toml los cambios de `edit` sobre la config actual y los aplica. */
export async function updateProjects(edit: (projects: Project[]) => Project[]): Promise<void> {
  const config = useJig.getState().config;
  if (!config) throw new Error("La configuración todavía no cargó.");
  applyConfig(await saveConfig({ ...config, projects: edit(config.projects) }));
}

/** Copia el bot con un nombre libre («Builder 2»…) y lo agrega a Jig. Devuelve el nombre nuevo. */
export async function duplicateBot(bot: Project): Promise<string> {
  const taken = useJig.getState().config?.projects.map((p) => p.name) ?? [];
  // El backend elige el nombre: también saltea carpetas que dejaron bots quitados.
  const { name, path } = await duplicateBotFiles(bot.name, taken);
  await updateProjects((list) => [...list, { name, path, bot: true, icon: botIconKey(bot) }]);
  return name;
}

/** Saca el bot de Jig. Su carpeta queda (rol y plugins se pueden recuperar). */
export async function removeBot(name: string): Promise<void> {
  await updateProjects((list) => list.filter((p) => p.name !== name));
}
