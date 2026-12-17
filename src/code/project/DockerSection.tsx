import { useState } from "react";
import { Play, RotateCcw, ScrollText, Square } from "lucide-react";

import { dockerAction, dockerContainers, dockerLogs, errorText, type Container, type Project } from "../../api";
import { askClaude } from "../../lib/askClaude";
import { LogViewer } from "../../ui/LogViewer";
import { Spinner } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import { useVisiblePoll } from "../../lib/useVisiblePoll";
import { clip, LoadError, PROJECT_VIEW, Section, useKeyedLoad } from "./shared";

/** Un contenedor se cae o arranca desde afuera de Jig: con el tablero a la vista se vuelve a mirar. */
const DOCKER_POLL_MS = 10_000;

const ICON = { size: 13, strokeWidth: 1.75 } as const;
const ACTION_LABEL = { start: "Arrancado", stop: "Frenado", restart: "Reiniciado" } as const;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * ¿El contenedor es de este proyecto? Si lo levantó docker compose desde su
 * carpeta, seguro; si no, por nombre (billing-dev → proyecto "billing").
 */
export function belongsTo(container: Container, project: Project): boolean {
  if (container.compose_dir) return container.compose_dir === project.path || container.compose_dir.startsWith(`${project.path}/`);
  const name = slug(container.name);
  const folder = slug(project.path.split("/").pop() ?? "");
  return [slug(project.name), folder].some((key) => key.length >= 3 && name.includes(key));
}

function ContainerRow({ container, project, onChanged }: { container: Container; project: Project; onChanged: () => void }) {
  const [isBusy, setIsBusy] = useState(false);
  const [isLogOpen, setIsLogOpen] = useState(false);
  const isRunning = container.state === "running";
  const act = (action: "start" | "stop" | "restart") => {
    setIsBusy(true);
    dockerAction(container.id, action)
      .then(() => {
        toast.ok(`${ACTION_LABEL[action]}: ${container.name}`);
        onChanged();
      })
      .catch((e: unknown) => toast.error("Docker no pudo", errorText(e)))
      .finally(() => setIsBusy(false));
  };
  const sendLog = (log: string) => {
    const prompt = `Estos son los últimos logs del contenedor "${container.name}" (${container.image}):\n\n\`\`\`\n${clip(log)}\n\`\`\`\n\nDecime qué está pasando y, si es un error de nuestro código o configuración, arreglalo.`;
    void askClaude(project, prompt).then((ok) => ok && setIsLogOpen(false));
  };
  return (
    <div className="pv-row docker-row">
      <span className={`docker-dot is-${container.state}`} aria-hidden />
      <span className="docker-text">
        <span className="truncate">
          {container.compose_service ?? container.name}
          <span className="docker-meta mono"> {container.image}</span>
        </span>
        <span className="docker-meta mono truncate">
          {container.status}
          {container.ports && ` · ${container.ports}`}
        </span>
      </span>
      <span className="docker-actions">
        {isBusy && <Spinner size={11} />}
        {isRunning ? (
          <>
            <button type="button" className="icon-btn" aria-label={`Reiniciar ${container.name}`} title="Reiniciar" disabled={isBusy} onClick={() => act("restart")}>
              <RotateCcw {...ICON} aria-hidden />
            </button>
            <button type="button" className="icon-btn" aria-label={`Frenar ${container.name}`} title="Frenar" disabled={isBusy} onClick={() => act("stop")}>
              <Square size={11} strokeWidth={2} aria-hidden />
            </button>
          </>
        ) : (
          <button type="button" className="icon-btn" aria-label={`Arrancar ${container.name}`} title="Arrancar" disabled={isBusy} onClick={() => act("start")}>
            <Play {...ICON} aria-hidden />
          </button>
        )}
        <button type="button" className="icon-btn" aria-label={`Logs de ${container.name}`} title="Logs" onClick={() => setIsLogOpen(true)}>
          <ScrollText {...ICON} aria-hidden />
        </button>
      </span>
      {isLogOpen && (
        <LogViewer
          title={`Logs · ${container.name}`}
          subtitle={container.image}
          load={() => dockerLogs(container.id)}
          onSend={sendLog}
          onClose={() => setIsLogOpen(false)}
        />
      )}
    </div>
  );
}

/** Contenedores del proyecto (compose o por nombre): estado, puertos, logs y acciones. */
export function DockerSection({ project }: { project: Project }) {
  const { data: all, error, loadedAt, reload } = useKeyedLoad(project.path, dockerContainers);
  const mine = all?.filter((c) => belongsTo(c, project)) ?? [];
  // Solo con la sección a la vista (hay contenedores del proyecto): sin Docker, o sin nada
  // que mostrar, no se lanza un proceso cada 10 s. Lo nuevo aparece al reabrir el tablero.
  useVisiblePoll(mine.length > 0, DOCKER_POLL_MS, PROJECT_VIEW, reload);
  const running = mine.filter((c) => c.state === "running").length;
  // Sin contenedores del proyecto, sin Docker instalado o con Docker apagado desde el arranque:
  // no ocupa lugar (si no, todos los proyectos mostrarían el mismo aviso en rojo). Si Docker
  // dejó de responder con contenedores a la vista, quedan, marcados como dato viejo.
  if (!all || mine.length === 0) return null;
  return (
    <Section
      title="Docker"
      badge={mine.length > 0 ? <span className="pv-badge is-ok tabular">{running}/{mine.length}</span> : null}
      actions={
        <button type="button" className="icon-btn" aria-label="Actualizar Docker" title="Actualizar" onClick={reload}>
          <RotateCcw {...ICON} aria-hidden />
        </button>
      }
    >
      <LoadError error={error} loadedAt={loadedAt} />
      {mine.map((c) => (
        <ContainerRow key={c.id} container={c} project={project} onChanged={reload} />
      ))}
    </Section>
  );
}
