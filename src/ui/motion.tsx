import type { ReactNode } from "react";
import { MotionConfig, type Transition } from "motion/react";

import { useJig } from "../store";

/**
 * Movimiento de Jig: corto y sin rebote, la misma curva que `--ease-out` en tokens.css.
 * Solo se anima transform y opacity; con "Reducir animaciones" Motion apaga
 * transform y layout y deja los fundidos.
 */
// TODO(human): duración y curva por defecto (propuesta: 0,18 s con la curva de --ease-out).
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const BASE_TRANSITION: Transition = { duration: 0.18, ease: EASE_OUT };

/** Entrada y salida de paneles y tarjetas: 4 px y un fundido. */
export const RISE = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 4 },
} as const;

/** "Reducir animaciones" de Ajustes manda sobre la preferencia del sistema. */
export function MotionRoot({ children }: { children: ReactNode }) {
  const isReduced = useJig((s) => s.prefs.reduceMotion);
  return (
    <MotionConfig reducedMotion={isReduced ? "always" : "user"} transition={BASE_TRANSITION}>
      {children}
    </MotionConfig>
  );
}
