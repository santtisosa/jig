import { useEffect, useState } from "react";

import { errorText, otelSummary, type OtelSummary } from "../api";
import { relativeTime } from "../lib/time";
import { BarList } from "../views/charts";
import { Card } from "../views/ViewShell";
import { money } from "./aggregate";

/** Los eventos llegan cada ~5 s mientras hay sesiones activas. */
const POLL_MS = 5000;

type Tab = "skills" | "agents" | "mcp" | "tools";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "skills", label: "Skills" },
  { id: "agents", label: "Agentes" },
  { id: "mcp", label: "MCP" },
  { id: "tools", label: "Tiempo por herramienta" },
];

const seconds = (ms: number) => (ms >= 10_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`);

function rows(summary: OtelSummary, tab: Tab) {
  if (tab === "tools") {
    return summary.tools.map((t) => ({
      key: t.name,
      label: t.name,
      value: t.total_ms,
      display: seconds(t.total_ms),
      detail: `${t.count} usos · promedio ${seconds(t.total_ms / Math.max(1, t.count))} · máx ${seconds(t.max_ms)}${t.failures ? ` · ${t.failures} fallaron` : ""}`,
    }));
  }
  const list = tab === "skills" ? summary.by_skill : tab === "agents" ? summary.by_agent : summary.by_mcp;
  return list.map((r) => ({ key: r.name, label: r.name, value: r.cost_usd, display: money(r.cost_usd), detail: `${r.requests} pedidos al modelo` }));
}

const EMPTY: Record<Tab, string> = {
  skills: "Ninguna skill gastó todavía en esta sesión.",
  agents: "Sin pedidos todavía.",
  mcp: "Ningún MCP usó el modelo todavía.",
  tools: "Claude todavía no corrió herramientas.",
};

/**
 * En vivo, desde que abriste Jig: la telemetría de Claude Code llega a un
 * receptor local (no sale de la Mac). Costo por skill, agente y MCP; tiempo por herramienta.
 */
export function LiveCard() {
  const [summary, setSummary] = useState<OtelSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("skills");

  useEffect(() => {
    let isLive = true;
    const load = () =>
      otelSummary()
        .then((s) => {
          if (!isLive) return;
          setSummary(s);
          setError(null);
        })
        .catch((e: unknown) => {
          if (isLive) setError(errorText(e));
        });
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      isLive = false;
      clearInterval(timer);
    };
  }, []);

  const hint = summary?.port
    ? `Desde ${relativeTime(summary.since_ms)} · ${summary.events} eventos · solo sesiones abiertas desde Jig`
    : "Sin receptor local";
  return (
    <Card
      title="En vivo"
      hint={hint}
      className="span-12"
      actions={
        <div className="segmented" role="tablist" aria-label="Qué mirar">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "is-on" : ""} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      }
    >
      {error && <p className="chart-empty">{error}</p>}
      {summary && summary.events === 0 && (
        <p className="chart-empty">Abrí (o reabrí) una terminal con claude en Jig: sus eventos aparecen acá a los pocos segundos.</p>
      )}
      {summary && summary.events > 0 && <BarList rows={rows(summary, tab)} max={10} empty={EMPTY[tab]} />}
    </Card>
  );
}
