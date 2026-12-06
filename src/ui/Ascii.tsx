import { useEffect, useRef } from "react";

import "./ascii.css";

/** Rampa de densidad: de vacío a lleno. */
export const RAMP = " .·:-=+*#%";
/** ~12 cuadros por segundo alcanzan para que se vea vivo y no gaste CPU. */
const FRAME_MS = 84;

type Pattern = "plasma" | "waves" | "rain";

function cell(pattern: Pattern, x: number, y: number, t: number, cols: number, rows: number): number {
  const nx = x / cols;
  const ny = y / rows;
  if (pattern === "waves") {
    // Ondas suaves que cruzan en diagonal (para encabezados).
    return (Math.sin(nx * 9 + t * 1.1) + Math.sin((nx + ny) * 6 - t * 0.7) + Math.sin(ny * 4 + t * 0.4)) / 3;
  }
  if (pattern === "rain") {
    // Columnas que caen a distinta velocidad (para "trabajando").
    const speed = 0.6 + ((x * 7919) % 13) / 13;
    const phase = (((ny - t * speed * 0.35 + ((x * 104729) % 97) / 97) % 1) + 1) % 1;
    return phase < 0.18 ? 1 - phase / 0.18 : -1;
  }
  // Plasma: mezcla de senos (fondos de bienvenida).
  const cx = nx - 0.5 + Math.sin(t * 0.3) * 0.25;
  const cy = ny - 0.5 + Math.cos(t * 0.4) * 0.25;
  return (Math.sin(nx * 10 + t) + Math.sin(Math.hypot(cx, cy) * 14 - t * 1.3) + Math.sin(ny * 6 - t * 0.6)) / 3;
}

function frame(pattern: Pattern, cols: number, rows: number, t: number): string {
  let out = "";
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const v = cell(pattern, x, y, t, cols, rows);
      const i = Math.floor(((v + 1) / 2) * (RAMP.length - 1));
      out += RAMP[Math.max(0, Math.min(RAMP.length - 1, i))];
    }
    out += "\n";
  }
  return out;
}

export function isMotionReduced(): boolean {
  return document.documentElement.dataset.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface AsciiFieldProps {
  pattern?: Pattern;
  cols?: number;
  rows?: number;
  className?: string;
}

/**
 * Textura ASCII animada y decorativa (aria-hidden). Se pausa fuera de pantalla,
 * con la ventana oculta y con "Reducir animaciones" (queda un cuadro fijo).
 */
export function AsciiField({ pattern = "waves", cols = 96, rows = 10, className = "" }: AsciiFieldProps) {
  const ref = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = frame(pattern, cols, rows, 1.7);
    let isVisible = true;
    let raf = 0;
    let last = 0;
    const started = performance.now();
    const canRun = () => isVisible && !document.hidden && !isMotionReduced();
    // En pausa no se pide ningún cuadro: el loop duerme hasta que algo lo despierte.
    const tick = (now: number) => {
      if (!canRun()) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      last = now;
      el.textContent = frame(pattern, cols, rows, (now - started) / 1000);
    };
    const wake = () => {
      if (!raf && canRun()) raf = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      wake();
    });
    observer.observe(el);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    document.addEventListener("visibilitychange", wake);
    motion.addEventListener("change", wake);
    const attrs = new MutationObserver(wake);
    attrs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    wake();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      attrs.disconnect();
      document.removeEventListener("visibilitychange", wake);
      motion.removeEventListener("change", wake);
    };
  }, [pattern, cols, rows]);

  return <pre ref={ref} className={`ascii-field ${className}`} aria-hidden />;
}

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█", "▇", "▆", "▅", "▄", "▃", "▂"];

/** Indicador de trabajo hecho con caracteres (braille o barras). */
export function AsciiSpinner({ kind = "braille", label }: { kind?: "braille" | "bars"; label: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let i = 0;
    const render = () => {
      el.textContent =
        kind === "braille" ? SPIN[i % SPIN.length] : [0, 3, 6].map((o) => BARS[(i + o) % BARS.length]).join("");
    };
    render();
    // Se mira en cada paso: si activás "Reducir animaciones", se queda quieto sin remontar.
    const timer = setInterval(() => {
      if (isMotionReduced()) return;
      i += 1;
      render();
    }, 90);
    return () => clearInterval(timer);
  }, [kind]);
  // El glifo cambia cada 90 ms: queda fuera del árbol de accesibilidad (no es live region).
  return (
    <span className="ascii-spinner" role="img" aria-label={label}>
      <span ref={ref} aria-hidden />
    </span>
  );
}
