import { useEffect, useRef } from "react";

import { isMotionReduced } from "./Ascii";

/** Matriz Bayer 4×4 (0..15): umbral ordenado, estable entre cuadros (no "hierve"). */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BLOCKS = " ░▒▓█";
// TODO(human): duración del revelado (propuesta: 600 ms).
const REVEAL_MS = 600;
const STEP_MS = 40;

/** Umbral de la celda: 0 < u < 1. */
export function bayer(x: number, y: number): number {
  return (BAYER4[(y % 4) * 4 + (x % 4)] + 0.5) / 16;
}

/**
 * Un cuadro del logo: cada celda con tinta aparece cuando el revelado (0..1)
 * supera su umbral Bayer; la tinta elige el bloque (░▒▓█).
 */
export function revealFrame(ink: number[], cols: number, progress: number): string {
  let out = "";
  ink.forEach((v, i) => {
    const x = i % cols;
    const y = Math.floor(i / cols);
    const isOn = v > 0.05 && progress >= bayer(x, y);
    out += isOn ? BLOCKS[Math.min(BLOCKS.length - 1, Math.ceil(v * (BLOCKS.length - 1)))] : " ";
    if (x === cols - 1) out += "\n";
  });
  return out;
}

/** La palabra en la fuente de la interfaz, rasterizada a cols×rows (celdas el doble de altas que anchas). */
function rasterize(word: string, cols: number, rows: number, font: string): number[] {
  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Array<number>(cols * rows).fill(0);
  // Se dibuja estirada al doble de ancho: cada celda de texto es ~2:1.
  ctx.setTransform(2, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  // Se mide la caja real (con la cola de la j y la g) y se escala para que entre.
  const PROBE = 100;
  ctx.font = `700 ${PROBE}px ${font}`;
  const m = ctx.measureText(word);
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const k = Math.min(rows / height, cols / 2 / m.width) * 0.92;
  ctx.font = `700 ${PROBE * k}px ${font}`;
  const top = (rows - height * k) / 2;
  ctx.fillText(word, cols / 4, top + m.actualBoundingBoxAscent * k);
  const data = ctx.getImageData(0, 0, cols, rows).data;
  const ink: number[] = [];
  for (let i = 3; i < data.length; i += 4) ink.push(data[i] / 255);
  return ink;
}

/** "jig" en bloques ASCII que aparece con un dither ordenado y queda fijo. Decorativo. */
export function AsciiLogo({ word = "jig", cols = 44, rows = 12 }: { word?: string; cols?: number; rows?: number }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer = 0;
    let isAlive = true;
    // Se espera la fuente de la interfaz: rasterizar antes dibujaría la de respaldo.
    void document.fonts.ready.then(() => {
      if (!isAlive) return;
      const ink = rasterize(word, cols, rows, getComputedStyle(document.body).fontFamily);
      if (isMotionReduced()) {
        el.textContent = revealFrame(ink, cols, 1);
        return;
      }
      const started = performance.now();
      timer = window.setInterval(() => {
        const progress = Math.min(1, (performance.now() - started) / REVEAL_MS);
        el.textContent = revealFrame(ink, cols, progress);
        if (progress >= 1) clearInterval(timer);
      }, STEP_MS);
    });
    return () => {
      isAlive = false;
      clearInterval(timer);
    };
  }, [word, cols, rows]);
  return <pre ref={ref} className="ascii-logo" aria-hidden />;
}
