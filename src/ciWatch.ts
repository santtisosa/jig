
import { ciRuns, errorText, type CiRun } from "./api";
import { useGit } from "./gitStore";
import { toast } from "./ui/toast";

/** Después de un push el CI tarda unos segundos en aparecer y unos minutos en terminar. */
const POLL_MS = 20_000;
/** Si en este tiempo no aparece ninguna corrida, la rama no tiene CI para ese push. */
const APPEAR_TIMEOUT_MS = 3 * 60_000;
/** Tope total: un CI más largo se sigue mirando en Proyecto → CI. */
const MAX_WATCH_MS = 45 * 60_000;
/** Margen por relojes desparejos entre la Mac y GitHub. */
const CLOCK_SLACK_MS = 30_000;
/** Un corte de red no apaga el vigía; varios seguidos, sí. */
const MAX_ERRORS = 5;
/** Todo lo demás (cancelada, espera aprobación, vencida) no es "en verde". */
const PASSED = new Set(["success", "skipped", "neutral"]);

/** Un vigía por repo y rama, con la hora del último push: dos seguidos no duplican avisos. */
const active = new Map<string, number>();

/** ¿El comando que corre Claude es un push? (`git push`, `cd x && git push origin y`…) */
export function isGitPush(command: string): boolean {
  return /(^|[;&|]\s*)git\s+push(\s|$)/.test(command.trim());
}

/** Resultado de las corridas de este push: null mientras falte alguna. */
export function verdict(runs: CiRun[]): { failed: CiRun[]; total: number } | null {
  if (runs.length === 0 || runs.some((r) => r.status !== "completed")) return null;
  return { failed: runs.filter((r) => !PASSED.has(r.conclusion)), total: runs.length };
}

/**
 * Claude hizo push: se mira el CI de esa rama cada 20 s hasta que termina y se
 * avisa (macOS + toast). Así nadie hace `sleep` esperando el CI.
 */
export function watchCiAfterPush(project: string): void {
  const repos = useGit.getState().byProject[project]?.repos;
  const repo = repos?.length === 1 ? repos[0] : null;
  const branch = repo?.branch.head;
  if (!repo || !branch) return;
  const id = `${repo.root}@${branch}`;
  const isWatching = active.has(id);
  // Otro push con el vigía andando: lo que importa ahora es el CI de este.
  active.set(id, Date.now());
  if (isWatching) return;
  let errors = 0;

  const stop = () => {
    clearInterval(timer);
    active.delete(id);
  };
  const tick = async () => {
    const startedAt = active.get(id) ?? Date.now();
    const elapsed = Date.now() - startedAt;
    if (elapsed > MAX_WATCH_MS) return stop();
    let runs: CiRun[];
    try {
      runs = await ciRuns(repo.root, branch);
      errors = 0;
    } catch (e) {
      console.warn("[ci] vigía", errorText(e));
      errors += 1;
      if (errors >= MAX_ERRORS) {
        stop();
        toast.error(`Dejé de seguir el CI de ${project}`, errorText(e));
      }
      return;
    }
    // Llegó otro push mientras se consultaba: esto ya es viejo.
    if (active.get(id) !== startedAt) return;
    const fresh = runs.filter((r) => Date.parse(r.createdAt) >= startedAt - CLOCK_SLACK_MS);
    if (fresh.length === 0) {
      if (elapsed > APPEAR_TIMEOUT_MS) stop();
      return;
    }
    const result = verdict(fresh);
    if (!result) return;
    stop();
    // El toast ya sale como notificación de macOS si Jig no está al frente.
    if (result.failed.length > 0) {
      const isCancelled = result.failed.every((r) => r.conclusion === "cancelled");
      const names = result.failed.map((r) => r.workflowName).join(", ");
      toast.error(`CI de ${project} ${isCancelled ? "cancelado" : "falló"}`, `${names} · ${branch}. El log está en Proyecto → CI.`);
    } else {
      toast.ok(`CI de ${project} en verde`, `${result.total} workflows · ${branch}`);
    }
  };
  const timer = setInterval(() => void tick(), POLL_MS);
}
