/**
 * Control de flujo entre la PTY y xterm (guía de xterm.js: marcas de agua con el callback de
 * `write`). Lo recibido y todavía sin procesar se cuenta; pasado `HIGH` se frena la PTY en el
 * backend y bajo `LOW` se suelta. Sin esto, una salida enorme se acumula en xterm (que descarta
 * pasados 50 MB) y Ctrl+C tarda en verse.
 */
/** La guía recomienda no pasar de 500 K para que el teclado siga respondiendo. */
export const FLOW_HIGH_BYTES = 400_000;
export const FLOW_LOW_BYTES = 50_000;

export interface Flow {
  /** Llegó un bloque de `bytes` de la PTY (antes de `term.write`). */
  received: (bytes: number) => void;
  /** xterm terminó de procesar un bloque de `bytes` (callback de `term.write`). */
  written: (bytes: number) => void;
}

/** `setPaused` avisa al backend; solo se llama cuando el estado cambia. */
export function createFlow(setPaused: (isPaused: boolean) => void): Flow {
  let pending = 0;
  let isPaused = false;
  return {
    received: (bytes) => {
      pending += bytes;
      if (isPaused || pending <= FLOW_HIGH_BYTES) return;
      isPaused = true;
      setPaused(true);
    },
    written: (bytes) => {
      pending = Math.max(pending - bytes, 0);
      if (!isPaused || pending >= FLOW_LOW_BYTES) return;
      isPaused = false;
      setPaused(false);
    },
  };
}
