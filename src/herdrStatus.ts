import { reportHerdr } from "./agent";
import { agentOf } from "./agentKind";
import { errorText, herdrStatuses, type HerdrClaude } from "./api";
import { useJig } from "./store";

/** herdr contesta en milisegundos: preguntar seguido sale barato. */
const POLL_MS = 2_000;
/** Un dato más viejo que esto ya no dice qué hace Claude ahora. */
const STALE_MS = 10_000;

/** Última consulta que sirve: vacía si herdr no contesta hace rato. */
let latest: Record<string, HerdrClaude> = {};

/** Lo último que dijo herdr del Claude de `path`, con su número de cambio. Puede tener 2 segundos. */
export const herdrReading = (path: string): HerdrClaude | undefined => latest[path];

/** Reparte lo que dijo herdr (ruta → estado) entre los proyectos abiertos en Jig. */
function deliver(statuses: Record<string, HerdrClaude>): void {
  latest = statuses;
  const { config, started } = useJig.getState();
  for (const project of config?.projects ?? []) {
    // Sin abrir en Jig sigue «Sin abrir», aunque su terminal viva en herdr.
    if (!started.includes(project.name)) continue;
    const seen = statuses[project.path];
    // Recién cambiado de agente, lo que llega puede ser del que se cerró.
    const isSameAgent = (seen?.agent ?? "claude") === agentOf(project);
    reportHerdr(project.name, isSameAgent ? (seen?.status ?? null) : null);
  }
}

/**
 * Pregunta a herdr qué hace cada Claude, para los que no mandan avisos (los que restaura al
 * reiniciar). Sigue con la ventana oculta: ahí es cuando sirve que avise que terminó.
 */
export function startHerdrStatus(): () => void {
  let isBusy = false;
  let isStopped = false;
  let lastOk = Date.now();
  let lastError = "";
  const expire = () => {
    if (Date.now() - lastOk > STALE_MS) deliver({});
  };
  const poll = async () => {
    // Con «Usar herdr» apagado, lo que haya en herdr no es la terminal que se ve.
    if (!useJig.getState().prefs.useHerdr) return deliver({});
    // Una consulta colgada no se encima con otra, pero su último dato también vence.
    if (isBusy) return expire();
    isBusy = true;
    try {
      const statuses = await herdrStatuses();
      if (isStopped) return;
      lastOk = Date.now();
      lastError = "";
      // Lo pudiste apagar mientras contestaba.
      deliver(useJig.getState().prefs.useHerdr ? statuses : {});
    } catch (e) {
      if (isStopped) return;
      // Una falla que sigue igual se anota una vez, no en cada consulta.
      const error = errorText(e);
      if (error !== lastError) console.warn("[herdr] estado:", error);
      lastError = error;
      expire();
    } finally {
      isBusy = false;
    }
  };
  void poll();
  const timer = setInterval(() => void poll(), POLL_MS);
  return () => {
    isStopped = true;
    clearInterval(timer);
  };
}
