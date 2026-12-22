import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, MessageSquarePlus, PanelLeftOpen } from "lucide-react";

import { loadBot, type Project } from "../api";
import { guardRestart } from "../lib/guardRestart";
import { relativeTime } from "../lib/time";
import { usePeers, type PeerRequest, type RequestStatus } from "../peers";
import { RowDetail } from "../sidebar/ProjectRow";
import { useJig, type BotTab } from "../store";
import { EmptyState, IconButton } from "../ui/primitives";
import { BotEditor } from "./BotEditor";
import { BotFace } from "./BotFace";
import { BotMenu } from "./BotMenu";
import "../settings/settings.css";
import "./bots.css";

const TABS: Array<{ id: BotTab; label: string }> = [
  { id: "work", label: "Trabajo" },
  { id: "activity", label: "Actividad" },
  { id: "config", label: "Configuración" },
];

const STATUS_LABEL: Record<RequestStatus, string> = {
  queued: "En cola",
  working: "En curso",
  done: "Listo",
  failed: "Falló",
};

/** Primera línea con contenido del rol (sin títulos ni negritas): qué hace el bot. */
export function roleSummary(role: string): string {
  const line = role.split("\n").find((l) => l.trim() && !l.trim().startsWith("#")) ?? "";
  return line.replace(/\*\*/g, "").trim();
}

/** Resumen del rol (de su CLAUDE.md) y plugins activos del bot. */
export function useBotFiles(name: string): { summary: string; plugins: string[] } {
  const [files, setFiles] = useState<{ summary: string; plugins: string[] }>({ summary: "", plugins: [] });
  const version = useJig((s) => s.botsVersion);
  useEffect(() => {
    let isCurrent = true;
    loadBot(name)
      .then((f) => isCurrent && setFiles({ summary: roleSummary(f.role), plugins: f.plugins }))
      .catch(() => isCurrent && setFiles({ summary: "", plugins: [] }));
    return () => {
      isCurrent = false;
    };
  }, [name, version]);
  return files;
}

/** Pedidos donde participa el bot, el más nuevo primero. */
export function useBotActivity(name: string): PeerRequest[] {
  const log = usePeers((s) => s.log);
  return log.filter((r) => r.to === name || r.from === name).reverse();
}

/** Cabecera del bot: ícono, nombre, estado, rol, acciones y pestañas. */
export function BotHeader({ bot }: { bot: Project }) {
  const isSidebarOpen = useJig((s) => s.layout.isSidebarOpen);
  const setLayout = useJig((s) => s.setLayout);
  const tab = useJig((s) => s.botTab[bot.name] ?? "work");
  const openBot = useJig((s) => s.openBot);
  const restartClaude = useJig((s) => s.restartClaude);
  const { summary } = useBotFiles(bot.name);
  const activity = useBotActivity(bot.name).length;

  return (
    <header className="bot-header" data-tauri-drag-region>
      <div className="bot-header-top" data-tauri-drag-region>
        {!isSidebarOpen && (
          <IconButton
            icon={PanelLeftOpen}
            label="Mostrar barra lateral"
            shortcut="⌘B"
            onClick={() => setLayout({ isSidebarOpen: true })}
          />
        )}
        <BotFace bot={bot} />
        <div className="bot-header-title" data-tauri-drag-region>
          <h1 className="truncate">{bot.name}</h1>
          <RowDetail project={bot} hasLabel />
        </div>
        <div className="header-actions">
          <button type="button" className="btn btn-ghost is-small" onClick={() => guardRestart(bot.name, () => restartClaude(bot.name))}>
            <MessageSquarePlus size={13} strokeWidth={1.75} aria-hidden />
            Nueva conversación
          </button>
          <BotMenu bot={bot} />
        </div>
      </div>
      {summary && (
        <p className="bot-header-role truncate" title={summary}>
          {summary}
        </p>
      )}
      <nav className="bot-tabs" aria-label={`Secciones de ${bot.name}`}>
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={`bot-tab ${tab === id ? "is-active" : ""}`}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => openBot(bot.name, id)}
          >
            {label}
            {id === "activity" && activity > 0 && <span className="bot-tab-count tabular">{activity}</span>}
          </button>
        ))}
      </nav>
    </header>
  );
}

/** Actividad o Configuración, encima de la terminal (que sigue viva debajo). */
export function BotPanel({ bot, tab }: { bot: Project; tab: Exclude<BotTab, "work"> }) {
  return (
    <div className="bot-panel">
      {tab === "activity" ? (
        <BotActivity bot={bot} />
      ) : (
        <div className="settings-page bot-config">
          <BotEditor key={bot.name} bot={bot} />
        </div>
      )}
    </div>
  );
}

function BotActivity({ bot }: { bot: Project }) {
  const requests = useBotActivity(bot.name);
  if (requests.length === 0) {
    return (
      <EmptyState icon={ArrowDownLeft} title="Sin pedidos todavía">
        Pedile algo desde su terminal, o desde cualquier proyecto: «pedile a {bot.name} que…».
      </EmptyState>
    );
  }
  return (
    <ul className="bot-activity">
      {requests.map((r) => {
        const isIncoming = r.to === bot.name;
        const other = isIncoming ? r.from : r.to;
        const Icon = isIncoming ? ArrowDownLeft : ArrowUpRight;
        return (
          <li key={r.id} className="bot-activity-item">
            <Icon size={14} strokeWidth={2} className="bot-activity-dir" aria-hidden />
            <div className="bot-activity-text">
              <span className="bot-activity-who">
                {r.isReply ? "Respuesta" : "Pedido"} {isIncoming ? "de" : "a"} {other}
              </span>
              <p className="bot-activity-body">{r.body}</p>
            </div>
            <span className={`bot-status is-${r.status}`}>{STATUS_LABEL[r.status]}</span>
            <span className="bot-activity-time">{relativeTime(r.at)}</span>
          </li>
        );
      })}
    </ul>
  );
}
