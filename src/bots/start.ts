import type { Config } from "../api";
import { useJig } from "../store";

/**
 * Bots siempre prendidos: al abrir jig (y al agregar uno) arrancan en segundo plano.
 * La confianza en su carpeta la escribe el backend justo antes de lanzar Claude (`pty_spawn`):
 * vale igual al crear, duplicar o cambiar de cuenta, sin carreras con el arranque.
 */

function startAll(config: Config | null): void {
  const { started, startInBackground } = useJig.getState();
  for (const bot of config?.projects ?? []) {
    if (bot.bot && !started.includes(bot.name)) startInBackground(bot.name);
  }
}

/** Arranca los bots y los que se agreguen después. Devuelve la limpieza. */
export function startBots(): () => void {
  startAll(useJig.getState().config);
  return useJig.subscribe((s, prev) => {
    if (s.config !== prev.config) startAll(s.config);
  });
}
