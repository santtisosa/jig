import { useState } from "react";

import type { ContributionDay } from "../api";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** 8 filas: la primera acompaña la fila de los meses; después domingo a sábado. */
const WEEKDAY_LABELS = ["", "", "Lun", "", "Mié", "", "Vie", ""];
const DATE_FORMAT = new Intl.DateTimeFormat("es-UY", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/** `YYYY-MM-DD` como fecha local (sin el corrimiento de zona de `new Date(iso)`). */
function parseDay(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

interface Hover {
  day: ContributionDay;
  x: number;
  y: number;
  /** Dónde anclar el tooltip para que no se corte en los bordes del gráfico. */
  align: "start" | "center" | "end";
  isBelow: boolean;
}

/** Ancho aprox. del tooltip: cerca de los bordes se alinea hacia adentro. */
const TOOLTIP_HALF = 90;

/** Totales por mes, para lectores de pantalla (el calendario es solo visual). */
function monthlyTotals(weeks: ContributionDay[][]): Array<[string, number]> {
  const totals = new Map<string, number>();
  for (const day of weeks.flat()) {
    const d = parseDay(day.date);
    const key = `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    totals.set(key, (totals.get(key) ?? 0) + day.count);
  }
  return [...totals];
}

/** Calendario de contribuciones: una columna por semana, escala secuencial violeta. */
export function ContributionGraph({ weeks, total }: { weeks: ContributionDay[][]; total: number }) {
  const [hover, setHover] = useState<Hover | null>(null);
  // Etiqueta de mes en la primera semana que arranca un mes nuevo; si la anterior
  // quedó a menos de 3 columnas (semana parcial del inicio), se omite para no pisarse.
  let lastLabeled = -Infinity;
  const monthLabels = weeks.map((week, i) => {
    const first = week[0] && parseDay(week[0].date);
    const prev = weeks[i - 1]?.[0] && parseDay(weeks[i - 1][0].date);
    const isNewMonth = first && (!prev || prev.getMonth() !== first.getMonth());
    if (!isNewMonth || i - lastLabeled < 3) return "";
    lastLabeled = i;
    return MONTHS[first.getMonth()];
  });

  return (
    <figure className="contrib">
      <div className="contrib-grid" role="img" aria-label={`Calendario de contribuciones: ${total} en el último año`}>
        <div className="contrib-weekdays" aria-hidden>
          {WEEKDAY_LABELS.map((label, i) => (
            <span key={i}>{label}</span>
          ))}
        </div>
        <div className="contrib-body" onMouseLeave={() => setHover(null)}>
          <div className="contrib-months" aria-hidden>
            {monthLabels.map((label, i) => (
              <span key={i}>{label}</span>
            ))}
          </div>
          <div className="contrib-weeks">
            {weeks.map((week, w) => (
              // La primera semana puede empezar a mitad: se alinea al día de la semana.
              <div key={w} className="contrib-week" style={{ justifyContent: w === 0 ? "flex-end" : undefined }}>
                {week.map((day) => (
                  <span
                    key={day.date}
                    className={`contrib-cell level-${day.level}`}
                    onMouseEnter={(e) => {
                      const cell = e.currentTarget;
                      const width = cell.parentElement?.parentElement?.clientWidth ?? 0;
                      const x = cell.offsetLeft;
                      const align = x < TOOLTIP_HALF ? "start" : x > width - TOOLTIP_HALF ? "end" : "center";
                      setHover({ day, x, y: cell.offsetTop, align, isBelow: cell.offsetTop < 50 });
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
          {hover && (
            <div
              className={`contrib-tooltip align-${hover.align} ${hover.isBelow ? "is-below" : ""}`}
              style={{ left: hover.x, top: hover.y }}
              role="tooltip"
            >
              <strong className="tabular">
                {hover.day.count === 0
                  ? "Sin contribuciones"
                  : `${hover.day.count} ${hover.day.count === 1 ? "contribución" : "contribuciones"}`}
              </strong>
              <span>{DATE_FORMAT.format(parseDay(hover.day.date))}</span>
            </div>
          )}
        </div>
      </div>
      <table className="sr-only">
        <caption>Contribuciones por mes</caption>
        <tbody>
          {monthlyTotals(weeks).map(([month, count]) => (
            <tr key={month}>
              <th scope="row">{month}</th>
              <td>{count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <figcaption className="contrib-legend">
        <span>Menos</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <span key={level} className={`contrib-cell level-${level}`} aria-hidden />
        ))}
        <span>Más</span>
      </figcaption>
    </figure>
  );
}
