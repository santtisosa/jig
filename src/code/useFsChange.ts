import { useEffect, useRef } from "react";

import { useJig } from "../store";

/**
 * Llama `onChange` con cada lote nuevo del watcher (no con el que ya había al montar).
 * Suscripción directa al store y no un efecto sobre `fsSeq`: el store solo guarda el último
 * lote, y si llegaban dos antes de que React corriera el efecto, el primero se perdía (el
 * archivo que cambió en ese lote quedaba viejo en el árbol o en el editor).
 */
export function useFsChange(onChange: (paths: string[]) => void): void {
  const callback = useRef(onChange);
  callback.current = onChange;
  useEffect(
    () =>
      useJig.subscribe((s, prev) => {
        if (s.fsSeq !== prev.fsSeq) callback.current(s.fsChanged);
      }),
    [],
  );
}
