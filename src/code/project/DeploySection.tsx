import { useEffect, useState } from "react";
import { CircleCheck, CircleDashed, CircleX, Cloud, ExternalLink, ScrollText } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import {
  cloudrunLogs,
  cloudrunStatus,
  cloudrunTargets,
  errorText,
  gcloudProjects,
  type DeployTarget,
  type Project,
  type ServiceStatus,
} from "../../api";
import { askClaude } from "../../lib/askClaude";
import { relativeTime } from "../../lib/time";
import { LogViewer } from "../../ui/LogViewer";
import { Spinner } from "../../ui/primitives";
import { clip, Note, Section } from "./shared";

/** Proyecto de GCP elegido a mano para un servicio sin proyecto en su cloudbuild. */
const CHOICE_KEY = "jig-gcp-project";

function readChoices(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

const keyOf = (project: Project, t: DeployTarget) => `${project.path}::${t.source}::${t.service}`;

interface TargetRowProps {
  project: Project;
  target: DeployTarget;
  gcpProjects: string[] | null;
  isLoadingProjects: boolean;
  onNeedProjects: () => void;
}

function TargetRow({ project, target, gcpProjects, isLoadingProjects, onNeedProjects }: TargetRowProps) {
  const [chosen, setChosen] = useState<string | undefined>(() => readChoices()[keyOf(project, target)]);
  const gcp = target.project ?? chosen;
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLogOpen, setIsLogOpen] = useState(false);

  const check = (gcpProject: string) => {
    setIsLoading(true);
    setError(null);
    cloudrunStatus(target.service, target.region, gcpProject)
      .then(setStatus)
      .catch((e: unknown) => {
        setStatus(null);
        setError(errorText(e));
      })
      .finally(() => setIsLoading(false));
  };

  const choose = (value: string) => {
    setChosen(value);
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ ...readChoices(), [keyOf(project, target)]: value }));
    check(value);
  };

  return (
    <div className="deploy-card">
      <div className="pv-row">
        {isLoading ? (
          <Spinner size={13} />
        ) : status ? (
          status.is_ready && !status.is_rolling_out ? (
            <CircleCheck size={14} className="ci-ok" aria-label="Sirviendo" />
          ) : status.is_rolling_out ? (
            <CircleDashed size={14} className="ci-pending" aria-label="Desplegando o la última revisión falló" />
          ) : (
            <CircleX size={14} className="ci-bad" aria-label="No está listo" />
          )
        ) : (
          <Cloud size={14} className="ci-muted" aria-hidden />
        )}
        <div className="pv-row-text">
          <span className="truncate">{target.service}</span>
          <span className="pv-sub truncate">
            {target.region} · {gcp ?? "proyecto sin elegir"} · {target.source}
          </span>
        </div>
        {gcp && (
          <button type="button" className="btn is-small btn-ghost" disabled={isLoading} onClick={() => check(gcp)}>
            {status ? "Actualizar" : "Consultar"}
          </button>
        )}
        {gcp && (
          <button type="button" className="icon-btn" aria-label="Logs del servicio" title="Logs (último día)" onClick={() => setIsLogOpen(true)}>
            <ScrollText size={14} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {status?.url && (
          <button type="button" className="icon-btn" aria-label="Abrir el servicio" title={status.url} onClick={() => void openUrl(status.url!)}>
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      {!target.project && (
        <label className="deploy-pick">
          <span>Proyecto de GCP</span>
          <select
            value={chosen ?? ""}
            onFocus={onNeedProjects}
            onMouseDown={onNeedProjects}
            onChange={(e) => e.target.value && choose(e.target.value)}
          >
            <option value="">{isLoadingProjects ? "Cargando proyectos…" : "Elegí…"}</option>
            {(gcpProjects ?? (chosen ? [chosen] : [])).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      )}
      {status && (
        <p className="deploy-status">
          {status.revision && <span className="mono">{status.revision}</span>}
          {status.updated_at && <span> · {relativeTime(Date.parse(status.updated_at))}</span>}
          {status.is_rolling_out && <span> · hay una revisión más nueva que no está sirviendo</span>}
          {status.message && <span className="tone-error"> · {status.message}</span>}
        </p>
      )}
      {error && <Note tone="error">{error}</Note>}
      {isLogOpen && gcp && (
        <LogViewer
          title={`${target.service} · logs`}
          subtitle={`${gcp} · ${target.region} · último día`}
          load={() => cloudrunLogs(target.service, target.region, gcp)}
          onSend={(logs) => {
            const prompt = `Estos son los logs del último día del servicio de Cloud Run ${target.service} (${gcp}, ${target.region}):\n\n\`\`\`\n${clip(logs)}\n\`\`\`\n\nBuscá errores o advertencias, decime la causa probable y en qué parte del código está.`;
            void askClaude(project, prompt).then((ok) => ok && setIsLogOpen(false));
          }}
          onClose={() => setIsLogOpen(false)}
        />
      )}
    </div>
  );
}

/** Servicios de Cloud Run detectados en los cloudbuild*.yaml del proyecto. */
export function DeploySection({ project }: { project: Project }) {
  const [targets, setTargets] = useState<DeployTarget[] | null>(null);
  const [gcpProjects, setGcpProjects] = useState<string[] | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  useEffect(() => {
    cloudrunTargets(project.path)
      .then(setTargets)
      .catch(() => setTargets([]));
  }, [project.path]);

  const needProjects = () => {
    if (gcpProjects !== null || isAsking) return;
    setIsAsking(true);
    gcloudProjects()
      .then(setGcpProjects)
      .catch(() => setGcpProjects([]))
      .finally(() => setIsAsking(false));
  };

  // Sin cloudbuild no hay nada que mostrar: la sección no aparece.
  if (!targets || targets.length === 0) return null;
  return (
    <Section title="Deploys" badge={<span className="pv-badge tabular">{targets.length}</span>}>
      <Note>Cloud Run (con tu sesión de gcloud). Se consulta cuando lo pedís.</Note>
      {targets.map((t) => (
        <TargetRow key={`${t.source}:${t.service}`} project={project} target={t} gcpProjects={gcpProjects} isLoadingProjects={isAsking} onNeedProjects={needProjects} />
      ))}
    </Section>
  );
}
