import type { Config } from "../api";

export interface ConfigErrors {
  global: string[];
  /** Índice del proyecto → primer problema encontrado. */
  byProject: Record<number, string>;
}

/** Misma regla que `config.rs::validate`, más la carpeta absoluta: falla rápido en la UI. */
export function validateConfig(config: Config): ConfigErrors {
  const errors: ConfigErrors = { global: [], byProject: {} };
  const seenGroups = new Set<string>();
  for (const g of config.groups) {
    if (!g.name.trim()) errors.global.push("Hay un grupo sin nombre.");
    else if (seenGroups.has(g.name)) errors.global.push(`El grupo "${g.name}" está repetido.`);
    seenGroups.add(g.name);
  }
  const seenNames = new Set<string>();
  const seenPaths = new Set<string>();
  config.projects.forEach((p, i) => {
    const problem = !p.name.trim()
      ? "Ponele un nombre."
      : seenNames.has(p.name)
        ? `Ya hay otro proyecto llamado "${p.name}".`
        : !p.path.trim()
          ? "Elegí la carpeta del proyecto."
          : !p.path.startsWith("/")
            ? "La carpeta tiene que ser una ruta completa (empieza con /)."
            : seenPaths.has(p.path)
              ? "Otro proyecto ya usa esta carpeta."
              : p.group && !seenGroups.has(p.group)
                ? `El grupo "${p.group}" no existe.`
                : new Set(p.extra_panes ?? []).size !== (p.extra_panes ?? []).length
                  ? "Hay dos terminales extra con el mismo comando."
                  : null;
    if (problem) errors.byProject[i] = problem;
    seenNames.add(p.name);
    seenPaths.add(p.path);
  });
  return errors;
}
