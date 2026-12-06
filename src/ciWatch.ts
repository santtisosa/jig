import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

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
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

/** Un vigía por repo y rama: dos pushes seguidos no duplican avisos. */
const active = new Set<string>();

/** ¿El comando que corre Claude es un push? (`git push`, `cd x && git push origin y`…) */
export function isGitPush(command: string): boolean {
  return /(^|[;&|]\s*)git\s+push(\s|$)/.test(command.trim());
}

/** Resultado de las corridas de este push: null mientras falte alguna. */
export function verdict(runs: CiRun[]): { failed: CiRun[]; total: number } | null {
  if (runs.length === 0 || runs.some((r) => r.status !== "completed")) return null;
  return { failed: runs.filter((r) => FAILED.has(r.conclusion)), total: runs.length };
}

async function notify(title: string, body: string): Promise<void> {
  try {
    if (await isPermissionGranted()) sendNotification({ title, body });
  } catch (e) {
    console.warn("[ci] notificación", e);
  }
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
  if (active.has(id)) return;
  active.add(id);
  const startedAt = Date.now();

  const stop = () => {
    clearInterval(timer);
    active.delete(id);
  };
  const tick = async () => {
    const elapsed = Date.now() - startedAt;
    if (elapsed > MAX_WATCH_MS) return stop();
    let runs: CiRun[];
    try {
      runs = await ciRuns(repo.root, branch);
    } catch (e) {
      console.warn("[ci] vigía", errorText(e));
      return stop();
    }
    const fresh = runs.filter((r) => Date.parse(r.createdAt) >= startedAt - CLOCK_SLACK_MS);
    if (fresh.length === 0) {
      if (elapsed > APPEAR_TIMEOUT_MS) stop();
      return;
    }
    const result = verdict(fresh);
    if (!result) return;
    stop();
    if (result.failed.length > 0) {
      const names = result.failed.map((r) => r.workflowName).join(", ");
      void notify(`${project}: falló el CI`, `${names} · ${branch}`);
      toast.error(`CI de ${project} falló`, `${names}. El log está en Proyecto → CI.`);
    } else {
      void notify(`${project}: CI en verde`, `${result.total} workflows · ${branch}`);
      toast.ok(`CI de ${project} en verde`, branch);
    }
  };
  const timer = setInterval(() => void tick(), POLL_MS);
}
