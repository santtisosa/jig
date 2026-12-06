import { useEffect, useRef, useState } from "react";

import { isMotionReduced } from "./Ascii";

/** Glifos de paso: la misma estética que las texturas ASCII. */
const GLYPHS = "#%*+=-:·/\\|<>01";
// TODO(human): cuánto dura el descifrado (propuesta: 300 ms).
const DURATION_MS = 300;
const STEP_MS = 30;

/**
 * Cómo se ve `target` a mitad del descifrado (`progress` de 0 a 1): lo ya
 * fijado de izquierda a derecha, el resto con glifos. Espacios intactos.
 * `seed` cambia los glifos en cada paso sin usar Math.random (fácil de testear).
 */
export function scramble(target: string, progress: number, seed: number): string {
  const fixed = Math.floor(Math.max(0, Math.min(1, progress)) * target.length);
  return [...target]
    .map((ch, i) => (i < fixed || ch === " " ? ch : GLYPHS[(i * 7 + seed * 13) % GLYPHS.length]))
    .join("");
}

/**
 * Texto que, al cambiar, se "descifra" en ~300 ms. El lector de pantalla oye
 * solo el valor final; con Reducir animaciones cambia directo.
 */
export function DecryptText({ text, className = "" }: { text: string; className?: string }) {
  const [shown, setShown] = useState(text);
  const isFirst = useRef(true);

  useEffect(() => {
    // Al montar se muestra tal cual: solo se anima un cambio.
    if (isFirst.current || isMotionReduced()) {
      isFirst.current = false;
      setShown(text);
      return;
    }
    const started = performance.now();
    let seed = 0;
    const timer = setInterval(() => {
      const progress = (performance.now() - started) / DURATION_MS;
      seed += 1;
      if (progress >= 1) {
        clearInterval(timer);
        setShown(text);
        return;
      }
      setShown(scramble(text, progress, seed));
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [text]);

  return (
    <span className={className}>
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{text}</span>
    </span>
  );
}
