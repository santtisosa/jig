import { useEffect, useState, type MouseEvent } from "react";

/** Cuánto dura la pregunta antes de volver al botón normal. */
const CONFIRM_MS = 3000;

/**
 * Botón de dos clics para lo que no tiene vuelta atrás: el primero pregunta, el segundo hace.
 * El segundo clic de un doble clic no cuenta: nadie llegó a leer la pregunta.
 */
export function useConfirm(action: () => void): { isConfirming: boolean; onClick: (e: MouseEvent) => void } {
  const [isConfirming, setIsConfirming] = useState(false);
  useEffect(() => {
    if (!isConfirming) return;
    const timer = setTimeout(() => setIsConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [isConfirming]);
  const onClick = (e: MouseEvent) => {
    if (!isConfirming) return setIsConfirming(true);
    if (e.detail > 1) return;
    setIsConfirming(false);
    action();
  };
  return { isConfirming, onClick };
}
