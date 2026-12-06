import { ViewShell } from "../views/ViewShell";

/** Tareas para agentes en segundo plano (se completa en el próximo paso). */
export function HarnessView() {
  return <ViewShell title="Harness" pattern="waves" subtitle="Tareas para agentes que trabajan solos en su propia rama." >{null}</ViewShell>;
}
