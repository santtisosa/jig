import type { ReactElement } from "react";
import { createInstance, isMetalFxSupported, MetalFx } from "metal-fx";
import { useReducedMotionConfig } from "motion/react";

let isContextHeld = false;

/**
 * metal-fx 2.0.11 cierra su contexto WebGL al desmontar el último aro, y el aviso de ese
 * cierre llega tarde: si ya se montó otro aro, lo da por perdido y queda congelado. Una
 * instancia de 1 px, en pausa y que nunca se destruye, evita que el contexto se cierre.
 */
function holdContext(): void {
  if (isContextHeld) return;
  isContextHeld = true;
  if (!isMetalFxSupported()) return;
  try {
    createInstance({
      hostCanvas: document.createElement("canvas"),
      cssWidth: 1,
      cssHeight: 1,
      cornerRadius: 0,
      kind: "pill",
      paused: true,
    });
  } catch (e) {
    console.warn("[metal] sin contexto WebGL:", e);
  }
}

interface MetalRingProps {
  /** Un solo botón: el aro copia su tamaño y sus esquinas. */
  children: ReactElement;
  /** Con el botón deshabilitado el aro se apaga, sin desmontar el botón (perdería el foco). */
  isOn: boolean;
  className?: string;
}

/**
 * Aro de metal líquido. Reservado para los botones que ponen a andar a alguien (lanzar un
 * agente, crear un bot): en todos lados dejaría de señalar algo. Sin WebGL2 queda el botón solo.
 */
export function MetalRing({ children, isOn, className }: MetalRingProps) {
  // Al dibujar y no en un efecto: los efectos del aro corren antes que los de acá.
  holdContext();
  // metal-fx no mira "Reducir animaciones", ni la de macOS ni la de Jig.
  const isReduced = useReducedMotionConfig() ?? false;
  return (
    // Se apaga por CSS y no con `strength`: en pausa metal-fx no vuelve a pintar, y con
    // animaciones reducidas el aro no aparecería al habilitarse el botón.
    <MetalFx
      className={`metal-ring ${isOn ? "" : "is-off"} ${className ?? ""}`}
      preset="chromatic"
      theme="dark"
      paused={isReduced || !isOn}
    >
      {children}
    </MetalFx>
  );
}
