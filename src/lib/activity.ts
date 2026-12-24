import type { Activity } from "../agent";

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;

/** "Bash · npm test" → "$ npm test", "Edit · /a/b/api.ts" → "Editando api.ts", etc. */
export function describeActivity(a: Pick<Activity, "tool" | "target">): string {
  const target = a.target?.trim() ?? "";
  switch (a.tool) {
    case "Bash":
      return target ? `$ ${target}` : "Corriendo un comando";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return target ? `Editando ${base(target)}` : "Editando";
    case "Read":
      return target ? `Leyendo ${base(target)}` : "Leyendo";
    case "Grep":
    case "Glob":
      return target ? `Buscando ${target}` : "Buscando";
    case "WebFetch":
    case "WebSearch":
      return target ? `Web · ${target}` : "Buscando en la web";
    case "Agent":
    case "Task":
      return target ? `Subagente · ${target}` : "Lanzando un subagente";
    case "Skill":
      return target ? `/${target}` : "Usando una skill";
    case "TodoWrite":
      return "Actualizando su lista de tareas";
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(a.tool);
  if (mcp) return `${mcp[1]} · ${mcp[2].replace(/_/g, " ")}`;
  return target ? `${a.tool} · ${target}` : a.tool;
}

/** "hace 3 s", "2 min", "1 h 5 min": para turnos en curso. */
export function elapsed(sinceMs: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - sinceMs) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Así empieza el motivo de un permiso (lo arma `requestText` en agent.ts). */
export const PERMISSION_PREFIX = "Permiso: ";

/** Qué te pide, en pocas palabras: "$ npm publish", "Usar Bash" o la pregunta del diálogo. */
export function needText(reason: string | null | undefined): string {
  if (!reason) return "Esperando tu respuesta";
  if (reason.startsWith(PERMISSION_PREFIX)) return reason.slice(PERMISSION_PREFIX.length);
  const permission = /permission to use (.+)$/i.exec(reason);
  return permission ? `Usar ${permission[1]}` : reason;
}

/** Turno en curso sin herramienta: con hooks es pensar de verdad; sin hooks no se sabe en qué anda. */
export function idleWorkLabel(isHooked: boolean): string {
  return isHooked ? "Pensando…" : "Trabajando";
}
