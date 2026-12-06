import { useState } from "react";

import "./charts.css";

export interface BarRow {
  key: string;
  label: string;
  value: number;
  /** Lo que se escribe en la punta de la barra (un solo número). */
  display: string;
  /** Detalle para el tooltip y la tabla. */
  detail?: string;
}

/**
 * Barras horizontales de una sola serie, ordenadas. El valor va en la punta
 * (siempre visible); el detalle extra aparece al pasar o enfocar la fila.
 */
export function BarList({ rows, max: limit = 10, empty = "Sin datos." }: { rows: BarRow[]; max?: number; empty?: string }) {
  const [active, setActive] = useState<string | null>(null);
  const shown = rows.slice(0, limit);
  const top = Math.max(...shown.map((r) => r.value), 0);
  if (shown.length === 0) return <p className="chart-empty">{empty}</p>;
  return (
    <ul className="bar-list">
      {shown.map((r) => (
        <li
          key={r.key}
          className={`bar-row ${active === r.key ? "is-active" : ""}`}
          tabIndex={0}
          aria-label={`${r.label}: ${r.display}${r.detail ? `, ${r.detail}` : ""}`}
          onPointerEnter={() => setActive(r.key)}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive(r.key)}
          onBlur={() => setActive(null)}
        >
          <span className="bar-label truncate" title={r.label}>
            {r.label}
          </span>
          <span className="bar-track">
            <span className="bar-fill" style={{ width: `${top > 0 ? Math.max(1.5, (r.value / top) * 100) : 0}%` }} />
          </span>
          <span className="bar-value tabular">{r.display}</span>
          {active === r.key && r.detail && <span className="bar-detail">{r.detail}</span>}
        </li>
      ))}
      {rows.length > limit && <li className="bar-more">y {rows.length - limit} más</li>}
    </ul>
  );
}

export interface Column {
  key: string;
  label: string;
  value: number;
  display: string;
  detail?: string;
}

/** Columnas por día (una serie). El valor del día bajo el puntero se lee arriba. */
export function Columns({ columns, height = 140, caption }: { columns: Column[]; height?: number; caption: string }) {
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(...columns.map((c) => c.value), 0);
  const current = active !== null ? columns[active] : columns[columns.length - 1];
  return (
    <figure className="columns">
      <figcaption className="columns-readout" aria-live="polite">
        {current && (
          <>
            <strong className="tabular">{current.display}</strong>
            <span>
              {current.label}
              {current.detail ? ` · ${current.detail}` : ""}
            </span>
          </>
        )}
      </figcaption>
      <div className="columns-plot" style={{ height }} role="list" aria-label={caption} onPointerLeave={() => setActive(null)}>
        {columns.map((c, i) => (
          <div
            key={c.key}
            className={`column ${active === i ? "is-active" : ""}`}
            role="listitem"
            // Una sola parada de Tab para todo el gráfico; ← → recorren los días.
            tabIndex={i === (active ?? columns.length - 1) ? 0 : -1}
            aria-label={`${c.label}: ${c.display}`}
            onPointerEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              const next = e.currentTarget.parentElement?.children[i + step] as HTMLElement | undefined;
              if (!step || !next) return;
              e.preventDefault();
              next.focus();
            }}
          >
            <span className="column-fill" style={{ height: `${top > 0 ? (c.value / top) * 100 : 0}%` }} />
          </div>
        ))}
      </div>
      <div className="columns-axis" aria-hidden>
        <span>{columns[0]?.label}</span>
        <span>{columns[columns.length - 1]?.label}</span>
      </div>
      <details className="chart-table">
        <summary>Ver como tabla</summary>
        <table>
          <tbody>
            {columns.map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                <td className="tabular">{c.display}</td>
                <td>{c.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

/** Mapa de calor día de la semana × hora (un solo tono, de claro a intenso). */
export function WeekHeatmap({ grid, unit }: { grid: number[][]; unit: string }) {
  const [active, setActive] = useState<{ d: number; h: number } | null>(null);
  const top = Math.max(...grid.flat(), 0);
  const value = active ? grid[active.d][active.h] : null;
  return (
    <figure className="heatmap">
      <figcaption className="columns-readout" aria-live="polite">
        {active && value !== null ? (
          <>
            <strong className="tabular">
              {value.toLocaleString("es-UY")} {unit}
            </strong>
            <span>
              {DAYS[active.d]} de {String(active.h).padStart(2, "0")} a {String(active.h + 1).padStart(2, "0")} h
            </span>
          </>
        ) : (
          <span>Pasá el puntero por una celda</span>
        )}
      </figcaption>
      <div
        className="heatmap-grid"
        role="img"
        aria-label={`Mapa de calor de ${unit} por día y hora; el máximo es ${top.toLocaleString("es-UY")} en una hora`}
        onPointerLeave={() => setActive(null)}
      >
        {grid.map((row, d) => (
          <div key={d} className="heatmap-row">
            <span className="heatmap-day">{DAYS[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                className="heatmap-cell"
                aria-hidden
                style={{ "--level": top > 0 ? v / top : 0 } as React.CSSProperties}
                onPointerEnter={() => setActive({ d, h })}
              />
            ))}
          </div>
        ))}
        <div className="heatmap-row heatmap-hours">
          <span className="heatmap-day" />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h}>{h % 6 === 0 ? h : ""}</span>
          ))}
        </div>
      </div>
      <details className="chart-table">
        <summary>Ver como tabla</summary>
        <table>
          <tbody>
            {grid.map((row, d) => (
              <tr key={d}>
                <td>{DAYS[d]}</td>
                <td className="tabular">{row.reduce((a, b) => a + b, 0).toLocaleString("es-UY")} {unit}</td>
                <td className="tabular">pico a las {row.indexOf(Math.max(...row))} h</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
