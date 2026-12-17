import { useState } from "react";
import { Camera, Copy, ExternalLink, Gauge, Globe, Radio, Square } from "lucide-react";
import { openLink } from "../lib/openLink";

import { errorText, killPort, portScreenshot, type ListeningPort, type Project } from "../api";
import { askClaude } from "../lib/askClaude";
import { freshLimits, useAgent } from "../agent";
import { parseInstant, relativeTime, useNow } from "../lib/time";
import { portsOf, usePorts, useTunnels } from "../ports";
import { Spinner } from "../ui/primitives";
import { Popover } from "../ui/Popover";
import { toast } from "../ui/toast";
import "./indicators.css";

/** Contexto lleno arriba de esto: conviene compactar o empezar otra conversación. */
const CONTEXT_WARN = 70;
const CONTEXT_DANGER = 90;
/** Doble clic para cortar un proceso. */
const CONFIRM_MS = 3000;

function levelOf(pct: number | null | undefined): "ok" | "warn" | "danger" {
  if (pct == null) return "ok";
  if (pct >= CONTEXT_DANGER) return "danger";
  return pct >= CONTEXT_WARN ? "warn" : "ok";
}

function money(usd: number): string {
  return usd < 0.01 ? "< US$0,01" : `US$${usd.toLocaleString("es-UY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Anillo de progreso chico (el contexto usado). */
function Ring({ pct }: { pct: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" className="ring" aria-hidden>
      <circle cx="8" cy="8" r={r} className="ring-track" />
      <circle
        cx="8"
        cy="8"
        r={r}
        className="ring-fill"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(100, Math.max(0, pct)) / 100)}
      />
    </svg>
  );
}

interface MeterProps {
  label: string;
  pct: number | null | undefined;
  hint?: string;
}

function Meter({ label, pct, hint }: MeterProps) {
  const value = pct ?? 0;
  return (
    <div className={`meter is-${levelOf(pct)}`}>
      <div className="meter-row">
        <span>{label}</span>
        <span className="tabular">{pct == null ? "—" : `${Math.round(value)}%`}</span>
      </div>
      <div
        className="meter-track"
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(value)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ "--fill": Math.min(100, value) / 100 } as React.CSSProperties} />
      </div>
      {hint && <span className="meter-hint">{hint}</span>}
    </div>
  );
}

function resetHint(value: string | null | undefined): string | undefined {
  const at = parseInstant(value);
  return at ? `Se renueva ${relativeTime(at)}` : undefined;
}

/** Contexto y costo de la conversación de Claude (statusLine vía el puente de Jig). */
export function ClaudeMeter({ project }: { project: Project }) {
  const meter = useAgent((s) => s.meter[project.name]);
  // `useNow`: con Claude quieto nada más redibuja esto cuando pasa la hora de renovación.
  const limits = freshLimits(useAgent((s) => s.limits), useNow());
  if (!meter) return null;
  const pct = meter.contextPct;
  return (
    <Popover
      label="Uso de Claude"
      align="right"
      width={300}
      trigger={({ isOpen, toggle }) => (
        <button
          type="button"
          className={`header-pill meter-pill is-${levelOf(pct)}`}
          aria-expanded={isOpen}
          onClick={toggle}
          title="Contexto y costo de esta conversación de Claude"
        >
          {pct != null ? <Ring pct={pct} /> : <Gauge size={13} strokeWidth={1.75} aria-hidden />}
          <span className="tabular">{pct != null ? `${Math.round(pct)}%` : (meter.model ?? "Claude")}</span>
          {meter.costUsd != null && meter.costUsd > 0 && <span className="tabular dim">{money(meter.costUsd)}</span>}
        </button>
      )}
    >
      {() => (
        <>
          <div className="popover-head">
            <h3>{meter.model ?? "Claude"}</h3>
          </div>
          <div className="meter-list">
            <Meter
              label="Contexto usado"
              pct={pct}
              hint={pct != null && pct >= CONTEXT_WARN ? "Casi lleno: /compact o una conversación nueva." : undefined}
            />
            <dl className="meter-facts">
              <dt>Costo de la conversación</dt>
              <dd className="tabular">{meter.costUsd != null ? money(meter.costUsd) : "—"}</dd>
              <dt>Líneas</dt>
              <dd className="tabular">
                <span className="add">+{meter.linesAdded ?? 0}</span>{" "}
                <span className="del">−{meter.linesRemoved ?? 0}</span>
              </dd>
            </dl>
            {limits ? (
              <>
                <h4 className="meter-section">Límites de tu cuenta</h4>
                <Meter label="Ventana de 5 horas" pct={limits.fiveHourPct} hint={resetHint(limits.fiveHourResets)} />
                <Meter label="Semana" pct={limits.sevenDayPct} hint={resetHint(limits.sevenDayResets)} />
              </>
            ) : (
              <p className="popover-note">Los límites de la cuenta aparecen después de la primera respuesta de Claude.</p>
            )}
          </div>
        </>
      )}
    </Popover>
  );
}

/** Una fila de dev server: abrir, copiar la URL o cortarlo (doble clic). */
/** Compartir con un link público (ngrok): pide confirmación porque abre el puerto a internet. */
function ShareButton({ port }: { port: number }) {
  const url = useTunnels((s) => s.byPort[port]);
  const isPending = useTunnels((s) => s.pending.includes(port));
  const [isConfirming, setIsConfirming] = useState(false);
  if (isPending) return <Spinner size={12} />;
  if (url) {
    return (
      <span className="tunnel-chip">
        <button type="button" className="tunnel-url mono truncate" title={`${url} · copiar`} onClick={() => void navigator.clipboard.writeText(url).then(() => toast.ok("Link copiado", url))}>
          <Globe size={12} strokeWidth={1.75} aria-hidden />
          {url.replace("https://", "")}
        </button>
        <button type="button" className="icon-btn" aria-label={`Dejar de compartir :${port}`} title="Dejar de compartir" onClick={() => void useTunnels.getState().unshare(port)}>
          <Square size={10} strokeWidth={2} aria-hidden />
        </button>
      </span>
    );
  }
  const share = () => {
    if (!isConfirming) {
      setIsConfirming(true);
      setTimeout(() => setIsConfirming(false), CONFIRM_MS);
      return;
    }
    setIsConfirming(false);
    void useTunnels.getState().share(port);
  };
  return (
    <button
      type="button"
      className={`btn is-small ${isConfirming ? "btn-danger" : "btn-ghost"}`}
      onClick={share}
      title="Crea un link público con ngrok: cualquiera con el link entra"
    >
      <Globe size={12} strokeWidth={1.75} aria-hidden />
      {isConfirming ? "¿Hacerlo público?" : "Compartir"}
    </button>
  );
}

/** Captura del dev server (Chrome sin ventana) que va a la sesión de Claude del proyecto. */
function ShotButton({ port, project }: { port: number; project: Project }) {
  const [isBusy, setIsBusy] = useState(false);
  const shoot = () => {
    setIsBusy(true);
    portScreenshot(project.path, port)
      .then((file) =>
        askClaude(
          project,
          `Mirá esta captura de http://localhost:${port} (1280×800): ${file}\nDecime qué ves y si algo se ve roto o distinto de lo que estamos haciendo.`,
        ),
      )
      .catch((e: unknown) => toast.error("No pude sacar la captura", errorText(e)))
      .finally(() => setIsBusy(false));
  };
  if (isBusy) return <Spinner size={12} />;
  return (
    <button type="button" className="icon-btn" aria-label={`Captura de :${port} para Claude`} title="Captura para Claude" onClick={shoot}>
      <Camera size={14} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export function PortRow({ port, project }: { port: ListeningPort; project?: Project }) {
  const [isConfirming, setIsConfirming] = useState(false);
  const url = `http://localhost:${port.port}`;
  const stop = () => {
    if (!isConfirming) {
      setIsConfirming(true);
      setTimeout(() => setIsConfirming(false), CONFIRM_MS);
      return;
    }
    setIsConfirming(false);
    if (useTunnels.getState().byPort[port.port]) void useTunnels.getState().unshare(port.port);
    killPort(port.pid, port.port)
      .then(() => {
        toast.ok(`Cortaste ${port.command} en :${port.port}`);
        void usePorts.getState().refresh();
      })
      .catch((e: unknown) => toast.error("No pude cortar el proceso", errorText(e)));
  };
  return (
    <div className="port-row">
      <span className="live-dot" aria-hidden />
      <button type="button" className="port-main" onClick={() => openLink(url)} title={`Abrir ${url}`}>
        <span className="mono port-number">:{port.port}</span>
        <span className="port-cmd truncate">{port.command}</span>
        <span className="port-pid tabular">pid {port.pid}</span>
      </button>
      <button type="button" className="icon-btn" aria-label="Abrir en el navegador" title="Abrir" onClick={() => openLink(url)}>
        <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Copiar URL"
        title="Copiar URL"
        onClick={() => void navigator.clipboard.writeText(url).then(() => toast.ok("URL copiada", url))}
      >
        <Copy size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {project && <ShotButton port={port.port} project={project} />}
      <ShareButton port={port.port} />
      <button
        type="button"
        className={`btn is-small ${isConfirming ? "btn-danger" : "btn-ghost"}`}
        onClick={stop}
        title="Cortar el proceso (SIGTERM)"
      >
        <Square size={11} strokeWidth={2} aria-hidden />
        {isConfirming ? "¿Cortar?" : "Detener"}
      </button>
    </div>
  );
}

/** Dev servers del proyecto escuchando ahora (sale sola cuando no hay ninguno). */
export function PortsPill({ project }: { project: Project }) {
  const all = usePorts((s) => s.all);
  const ports = portsOf(all, project.path);
  if (ports.length === 0) return null;
  const first = ports[0];
  return (
    <Popover
      label="Servidores locales"
      align="right"
      width={380}
      trigger={({ isOpen, toggle }) => (
        <button
          type="button"
          className="header-pill ports-pill"
          aria-expanded={isOpen}
          onClick={toggle}
          title={ports.map((p) => `:${p.port} ${p.command}`).join("\n")}
        >
          <Radio size={13} strokeWidth={1.75} aria-hidden />
          <span className="mono">:{first.port}</span>
          {ports.length > 1 && <span className="dim tabular">+{ports.length - 1}</span>}
        </button>
      )}
    >
      {() => (
        <>
          <div className="popover-head">
            <h3>Servidores locales</h3>
          </div>
          <div className="popover-body">
            {ports.map((p) => (
              <PortRow key={`${p.pid}:${p.port}`} port={p} project={project} />
            ))}
          </div>
        </>
      )}
    </Popover>
  );
}
