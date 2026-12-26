import { saveConfig, type Config } from "./api";
import { applyConfig } from "./boot";
import { useJig } from "./store";

/** El último guardado pedido, termine bien o mal. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Guarda en proyectos.toml lo que devuelve `edit` y lo aplica. De a uno: se guarda el archivo
 * entero, y dos cambios que parten de la misma copia se desharían entre sí.
 * `beforeApply` corre con lo guardado, antes de que la interfaz lo vea.
 */
export function changeConfig(edit: (config: Config) => Config, beforeApply?: (saved: Config) => void): Promise<Config> {
  const run = async () => {
    const { config } = useJig.getState();
    if (!config) throw new Error("La configuración todavía no cargó.");
    const saved = await saveConfig(edit(config));
    beforeApply?.(saved);
    applyConfig(saved);
    return saved;
  };
  const result = last.then(run, run);
  last = result;
  return result;
}
