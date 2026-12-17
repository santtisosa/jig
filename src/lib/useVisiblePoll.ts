import { useEffect, useRef } from "react";

/** ¿La ventana está a la vista y `selector` ocupa lugar en pantalla (no está oculto ni colapsado)? */
export function isShown(selector: string): boolean {
  if (document.visibilityState !== "visible") return false;
  return (document.querySelector(selector)?.getClientRects().length ?? 0) > 0;
}

/**
 * Repite `tick` cada `ms` mientras `isOn`, y solo consulta si `selector` se ve: con la
 * ventana minimizada, otra vista encima o el panel cerrado no se le pega a gh ni a Docker.
 */
export function useVisiblePoll(isOn: boolean, ms: number, selector: string, tick: () => void): void {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!isOn) return;
    const timer = setInterval(() => isShown(selector) && tickRef.current(), ms);
    return () => clearInterval(timer);
  }, [isOn, ms, selector]);
}
