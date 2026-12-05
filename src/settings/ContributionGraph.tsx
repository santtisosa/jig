import { useState } from "react";

import type { ContributionDay } from "../api";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const WEEKDAY_LABELS = ["", "Lun", "", "Mié", "", "Vie", ""];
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
                    onMouseEnter={(e) =>
                      setHover({ day, x: e.currentTarget.offsetLeft, y: e.currentTarget.offsetTop })
                    }
                  />
                ))}
              </div>
            ))}
          </div>
          {hover && (
            <div className="contrib-tooltip" style={{ left: hover.x, top: hover.y }} role="tooltip">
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
