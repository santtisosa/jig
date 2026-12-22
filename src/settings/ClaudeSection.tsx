import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleX, KeyRound, Plug, Plus, RotateCcw, Trash2 } from "lucide-react";

import {
  errorText,
  mcpAdd,
  mcpHealth,
  mcpRemove,
  mcpServers,
  type McpHealth,
  type McpScope,
  type McpServer,
} from "../api";
import { useJig } from "../store";
import { Spinner } from "../ui/primitives";
import { toast } from "../ui/toast";
import { ChoiceGroup, SettingRow, Toggle } from "./controls";
import { GlobalHooksRow } from "./GlobalHooksRow";

const SCOPE_LABEL: Record<McpScope, string> = {
  local: "Solo vos, este proyecto",
  project: "Proyecto (.mcp.json, se comparte)",
  user: "Todos tus proyectos",
};
const SCOPES: McpScope[] = ["local", "project", "user"];
const CONFIRM_MS = 3000;

function HealthChip({ health }: { health: McpHealth | undefined }) {
  if (!health) return null;
  if (health.status === "connected")
    return (
      <span className="mcp-chip is-ok">
        <CircleCheck size={11} aria-hidden /> Conectado
      </span>
    );
  if (health.status === "auth")
    return (
      <span className="mcp-chip is-warn" title="Corré /mcp en Claude para autenticarte">
        <KeyRound size={11} aria-hidden /> Falta login
      </span>
    );
  return (
    <span className="mcp-chip is-bad" title={health.detail}>
      <CircleX size={11} aria-hidden /> {health.status === "failed" ? "No conecta" : health.detail}
    </span>
  );
}

interface ServerRowProps {
  server: McpServer;
  health: McpHealth | undefined;
  onRemove: (s: McpServer) => void;
}

function ServerRow({ server, health, onRemove }: ServerRowProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const remove = () => {
    if (!isConfirming) {
      setIsConfirming(true);
      setTimeout(() => setIsConfirming(false), CONFIRM_MS);
      return;
    }
    onRemove(server);
  };
  return (
    <div className="mcp-row">
      <Plug size={14} strokeWidth={1.75} className="mcp-icon" aria-hidden />
      <div className="mcp-text">
        <span className="mcp-name">{server.name}</span>
        <span className="mcp-target mono truncate" title={server.target}>
          {server.transport} · {server.target}
        </span>
      </div>
      <HealthChip health={health} />
      <button
        type="button"
        className={`btn is-small ${isConfirming ? "btn-danger" : "btn-ghost"}`}
        onClick={remove}
        aria-label={`Quitar ${server.name}`}
      >
        <Trash2 size={12} aria-hidden />
        {isConfirming ? "¿Quitar?" : "Quitar"}
      </button>
    </div>
  );
}

function AddServerForm({ path, onAdded }: { path: string; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [target, setTarget] = useState("");
  const [scope, setScope] = useState<McpScope>("local");
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    setError(null);
    mcpAdd(path, name.trim(), scope, transport, target.trim())
      .then(() => {
        toast.ok(`MCP ${name} agregado`, "Las conversaciones nuevas de Claude ya lo ven.");
        setName("");
        setTarget("");
        onAdded();
      })
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => setIsBusy(false));
  };

  return (
    <form className="mcp-form" onSubmit={submit}>
      <div className="mcp-form-row">
        <input
         
          placeholder="nombre (ej. postgres)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Nombre del servidor"
          spellCheck={false}
        />
        <ChoiceGroup<"stdio" | "http">
          label="Transporte"
          value={transport}
          options={[
            ["stdio", "Comando"],
            ["http", "URL"],
          ]}
          onChange={setTransport}
        />
      </div>
      <input
        className="mono"
        placeholder={transport === "stdio" ? "npx -y @upstash/context7-mcp" : "https://mcp.ejemplo.com/mcp"}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        aria-label={transport === "stdio" ? "Comando" : "URL"}
        spellCheck={false}
      />
      <div className="mcp-form-row">
        <select value={scope} onChange={(e) => setScope(e.target.value as McpScope)} aria-label="Alcance">
          {SCOPES.map((s) => (
            <option key={s} value={s}>
              {SCOPE_LABEL[s]}
            </option>
          ))}
        </select>
        <button type="submit" className="btn btn-primary" disabled={isBusy || !name.trim() || !target.trim()}>
          {isBusy ? <Spinner size={11} /> : <Plus size={13} aria-hidden />}
          Agregar
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      <p className="setting-help">
        Para pasar claves (tokens), agregalo desde la terminal con <code>claude mcp add -e CLAVE=…</code>: Jig no guarda
        secretos.
      </p>
    </form>
  );
}

/** MCP del proyecto elegido: lista por alcance, estado y agregar/quitar vía `claude mcp`. */
function McpManager() {
  const projects = useJig((s) => s.config?.projects ?? []);
  const active = useJig((s) => s.activeProject);
  const [path, setPath] = useState<string | null>(null);
  const project = projects.find((p) => p.path === path) ?? projects.find((p) => p.name === active) ?? projects[0];
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [health, setHealth] = useState<McpHealth[] | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectPath = project?.path;

  const load = useCallback(() => {
    if (!projectPath) return;
    mcpServers(projectPath)
      .then((list) => {
        setServers(list);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [projectPath]);

  useEffect(() => {
    setHealth(null);
    load();
  }, [load]);

  const check = () => {
    if (!projectPath) return;
    setIsChecking(true);
    mcpHealth(projectPath)
      .then(setHealth)
      .catch((e: unknown) => toast.error("No pude comprobar los MCP", errorText(e)))
      .finally(() => setIsChecking(false));
  };

  const remove = (s: McpServer) => {
    if (!projectPath) return;
    mcpRemove(projectPath, s.name, s.scope)
      .then(() => {
        toast.ok(`Quitaste ${s.name}`);
        load();
      })
      .catch((e: unknown) => toast.error("No pude quitarlo", errorText(e)));
  };

  const healthOf = useMemo(() => new Map((health ?? []).map((h) => [h.name, h])), [health]);
  // Los de plugins y conectores de claude.ai solo aparecen en el chequeo.
  const extra = (health ?? []).filter((h) => !servers?.some((s) => s.name === h.name));

  if (!project) return <p className="settings-lead">Agregá un proyecto para ver sus MCP.</p>;
  return (
    <>
      <div className="mcp-toolbar">
        <select value={project.path} onChange={(e) => setPath(e.target.value)} aria-label="Proyecto">
          {projects.map((p) => (
            <option key={p.path} value={p.path}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-ghost" onClick={check} disabled={isChecking}>
          {isChecking ? <Spinner size={11} /> : <RotateCcw size={13} aria-hidden />}
          {isChecking ? "Comprobando…" : "Comprobar estado"}
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {servers?.length === 0 && <p className="setting-help">Este proyecto no tiene servidores MCP configurados.</p>}
      {SCOPES.map((scope) => {
        const list = servers?.filter((s) => s.scope === scope) ?? [];
        if (list.length === 0) return null;
        return (
          <div key={scope} className="mcp-group">
            <h4 className="mcp-scope">{SCOPE_LABEL[scope]}</h4>
            {list.map((s) => (
              <ServerRow key={`${s.scope}:${s.name}`} server={s} health={healthOf.get(s.name)} onRemove={remove} />
            ))}
          </div>
        );
      })}
      {extra.length > 0 && (
        <div className="mcp-group">
          <h4 className="mcp-scope">De plugins y conectores</h4>
          {extra.map((h) => (
            <div key={h.name} className="mcp-row">
              <Plug size={14} strokeWidth={1.75} className="mcp-icon" aria-hidden />
              <div className="mcp-text">
                <span className="mcp-name">{h.name}</span>
                <span className="mcp-target mono truncate">{h.target}</span>
              </div>
              <HealthChip health={h} />
            </div>
          ))}
        </div>
      )}
      <h3 className="settings-h3">Agregar un servidor</h3>
      <AddServerForm path={project.path} onAdded={load} />
    </>
  );
}

export function ClaudeSection() {
  const prefs = useJig((s) => s.prefs);
  const setPrefs = useJig((s) => s.setPrefs);
  return (
    <div className="settings-page">
      <h2>Claude Code</h2>
      <p className="settings-lead">Cómo Jig se conecta con Claude y qué herramientas (MCP) tiene cada proyecto.</p>
      <div className="setting-list">
        <SettingRow
          title="Estado exacto, contexto y costo"
          help="Jig lanza claude con hooks y un statusLine propios (en ~/.config/jig/claude). Tu ~/.claude/settings.json no se toca (salvo con «Avisos de cualquier Claude») y tu statusLine se sigue viendo. Aplica a las terminales que se abran desde ahora."
        >
          <Toggle label="Puente con Claude" isOn={prefs.claudeBridge} onChange={(v) => setPrefs({ claudeBridge: v })} />
        </SettingRow>
        <GlobalHooksRow />
        <SettingRow
          title="Terminales que sobreviven a cerrar Jig"
          help="Con herdr instalado, cada terminal vive en herdr y Claude sigue trabajando aunque cierres Jig. Apagado, las terminales son directas: no sobreviven a cerrar o reiniciar Jig (lo que esté corriendo se corta), pero el teclado va sin intermediarios. Aplica a las terminales que se abran desde ahora. Lo que ya corre en herdr sigue ahí: volvé a prenderlo para verlo, o usá «Detener todos los agentes»."
        >
          <Toggle label="Usar herdr" isOn={prefs.useHerdr} onChange={(v) => setPrefs({ useHerdr: v })} />
        </SettingRow>
      </div>
      <h3 className="settings-h3">Servidores MCP</h3>
      <McpManager />
    </div>
  );
}
