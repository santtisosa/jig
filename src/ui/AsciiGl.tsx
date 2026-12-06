import { useEffect, useRef, useState } from "react";
import { Mesh, Program, Renderer, Texture, Triangle } from "ogl";

import { AsciiField, isMotionReduced, RAMP } from "./Ascii";

/** Mismo ritmo que el <pre>: los saltos de ~12 cuadros por segundo son parte del estilo. */
const FRAME_MS = 84;
/** Cuadro fijo (reducir animaciones): el mismo instante que usa AsciiField. */
const STILL_T = 1.7;
const PATTERN_ID = { plasma: 0, waves: 1, rain: 2 } as const;

type Pattern = keyof typeof PATTERN_ID;

const VERTEX = /* glsl */ `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

// Los mismos patrones que cell() en Ascii.tsx, celda por celda en la GPU.
const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tAtlas;
uniform vec2 uRes;
uniform vec2 uCell;
uniform vec2 uGrid;
uniform float uTime;
uniform float uPattern;
uniform float uGlyphs;
uniform vec4 uColor;

float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

float field(vec2 c, float t) {
  vec2 n = c / uGrid;
  if (uPattern > 0.5 && uPattern < 1.5) {
    return (sin(n.x * 9.0 + t * 1.1) + sin((n.x + n.y) * 6.0 - t * 0.7) + sin(n.y * 4.0 + t * 0.4)) / 3.0;
  }
  if (uPattern > 1.5) {
    float speed = 0.6 + hash(c.x);
    float phase = fract(n.y - t * speed * 0.35 + hash(c.x + 31.0));
    return phase < 0.18 ? 1.0 - phase / 0.18 : -1.0;
  }
  vec2 ctr = n - 0.5 + vec2(sin(t * 0.3), cos(t * 0.4)) * 0.25;
  return (sin(n.x * 10.0 + t) + sin(length(ctr) * 14.0 - t * 1.3) + sin(n.y * 6.0 - t * 0.6)) / 3.0;
}

void main() {
  // Origen arriba a la izquierda, como el texto.
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cell = floor(p / uCell);
  if (cell.x >= uGrid.x || cell.y >= uGrid.y) discard;
  vec2 local = fract(p / uCell);
  float v = field(cell, uTime);
  float idx = clamp(floor((v + 1.0) * 0.5 * (uGlyphs - 1.0)), 0.0, uGlyphs - 1.0);
  float a = texture2D(tAtlas, vec2((idx + local.x) / uGlyphs, local.y)).a;
  gl_FragColor = vec4(uColor.rgb, uColor.a * a);
}
`;

/** `oklch(...)` → RGBA 0..1: el navegador lo convierte al pintarlo en un píxel. */
function cssColorToRgba(color: string): [number, number, number, number] {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) return [1, 1, 1, 0.3];
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255, a / 255];
}

interface Metrics {
  cellW: number;
  cellH: number;
  font: string;
}

/** Celda del <pre> equivalente: ancho del glifo + tracking, alto de línea. */
function measure(el: HTMLElement): Metrics {
  const style = getComputedStyle(el);
  const size = parseFloat(style.fontSize) || 11;
  const lineHeight = parseFloat(style.lineHeight) || size * 1.05;
  const tracking = parseFloat(style.letterSpacing) || 0;
  const font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = font;
  const glyph = ctx?.measureText("M").width ?? size * 0.6;
  return { cellW: glyph + tracking, cellH: lineHeight, font };
}

/** Rampa dibujada una vez en una tira: un glifo por celda, blanco sobre transparente. */
function buildAtlas(m: Metrics, dpr: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(m.cellW * dpr) * RAMP.length;
  canvas.height = Math.ceil(m.cellH * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const w = canvas.width / RAMP.length;
  ctx.font = m.font.replace(/(\d+(\.\d+)?)px/, (_, n: string) => `${parseFloat(n) * dpr}px`);
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  [...RAMP].forEach((ch, i) => ctx.fillText(ch, i * w + w / 2, canvas.height / 2));
  return canvas;
}

interface AsciiGlProps {
  pattern?: Pattern;
  className?: string;
  /** Solo para el respaldo sin WebGL (el <pre> necesita una grilla fija). */
  cols?: number;
  rows?: number;
}

/**
 * Textura ASCII en la GPU: mismos patrones y rampa que AsciiField, a la
 * resolución real del contenedor y casi sin CPU. Sin WebGL, cae al <pre>.
 * Decorativa (aria-hidden); se pausa fuera de pantalla, con la ventana oculta
 * y con Reducir animaciones.
 */
export function AsciiGl({ pattern = "waves", className = "", cols = 96, rows = 10 }: AsciiGlProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hasFailed, setHasFailed] = useState(false);

  useEffect(() => {
    const host = ref.current;
    if (!host || hasFailed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let renderer: Renderer;
    try {
      renderer = new Renderer({ dpr, alpha: true, premultipliedAlpha: false, depth: false });
    } catch {
      setHasFailed(true);
      return;
    }
    const gl = renderer.gl;
    if (!gl) {
      setHasFailed(true);
      return;
    }
    gl.clearColor(0, 0, 0, 0);
    host.appendChild(gl.canvas);

    let metrics = measure(host);
    const atlas = new Texture(gl, {
      image: buildAtlas(metrics, dpr),
      generateMipmaps: false,
      flipY: false,
      minFilter: gl.LINEAR,
      magFilter: gl.LINEAR,
    });
    const program = new Program(gl, {
      vertex: VERTEX,
      fragment: FRAGMENT,
      // Sin blending: se pinta una sola vez sobre transparente, así el alfa no se eleva al cuadrado.
      transparent: false,
      depthTest: false,
      uniforms: {
        tAtlas: { value: atlas },
        uRes: { value: [1, 1] },
        uCell: { value: [metrics.cellW * dpr, metrics.cellH * dpr] },
        uGrid: { value: [1, 1] },
        uTime: { value: STILL_T },
        uPattern: { value: PATTERN_ID[pattern] },
        uGlyphs: { value: RAMP.length },
        uColor: { value: cssColorToRgba(getComputedStyle(host).color) },
      },
    });
    const mesh = new Mesh(gl, { geometry: new Triangle(gl), program });
    const draw = (t: number) => {
      program.uniforms.uTime.value = t;
      renderer.render({ scene: mesh });
    };

    const resize = () => {
      const { width, height } = host.getBoundingClientRect();
      if (width < 1 || height < 1) return;
      renderer.setSize(width, height);
      program.uniforms.uRes.value = [gl.canvas.width, gl.canvas.height];
      program.uniforms.uGrid.value = [Math.floor(width / metrics.cellW), Math.floor(height / metrics.cellH)];
      draw(program.uniforms.uTime.value as number);
    };
    // El acento cambia con un atributo o una variable en <html>: se vuelve a leer el color.
    const recolor = () => {
      program.uniforms.uColor.value = cssColorToRgba(getComputedStyle(host).color);
      draw(program.uniforms.uTime.value as number);
    };
    // La fuente mono puede llegar después del primer cuadro: atlas y celdas se rehacen con la real.
    let isAlive = true;
    void document.fonts.ready.then(() => {
      if (!isAlive) return;
      metrics = measure(host);
      atlas.image = buildAtlas(metrics, dpr);
      atlas.needsUpdate = true;
      program.uniforms.uCell.value = [metrics.cellW * dpr, metrics.cellH * dpr];
      resize();
    });

    let isVisible = true;
    let raf = 0;
    let last = 0;
    const started = performance.now();
    const canRun = () => isVisible && !document.hidden && !isMotionReduced();
    const tick = (now: number) => {
      if (!canRun()) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      last = now;
      draw((now - started) / 1000);
    };
    const wake = () => {
      if (!raf && canRun()) raf = requestAnimationFrame(tick);
    };

    const sizeObserver = new ResizeObserver(resize);
    sizeObserver.observe(host);
    const viewObserver = new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      wake();
    });
    viewObserver.observe(host);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const rootObserver = new MutationObserver(() => {
      recolor();
      wake();
    });
    rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-motion", "class"] });
    document.addEventListener("visibilitychange", wake);
    motion.addEventListener("change", wake);
    const onLost = (e: Event) => {
      e.preventDefault();
      setHasFailed(true);
    };
    gl.canvas.addEventListener("webglcontextlost", onLost);
    resize();
    wake();

    return () => {
      isAlive = false;
      cancelAnimationFrame(raf);
      sizeObserver.disconnect();
      viewObserver.disconnect();
      rootObserver.disconnect();
      document.removeEventListener("visibilitychange", wake);
      motion.removeEventListener("change", wake);
      gl.canvas.removeEventListener("webglcontextlost", onLost);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      gl.canvas.remove();
    };
  }, [pattern, hasFailed]);

  if (hasFailed) return <AsciiField pattern={pattern} cols={cols} rows={rows} className={className} />;
  return <div ref={ref} className={`ascii-field ascii-gl ${className}`} aria-hidden />;
}
