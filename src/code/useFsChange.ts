import { useEffect, useRef } from "react";

import { useJig } from "../store";

/** Llama `onChange` con cada lote nuevo del watcher (no con el que ya había al montar). */
export function useFsChange(onChange: (paths: string[]) => void): void {
  const seq = useJig((s) => s.fsSeq);
  const callback = useRef(onChange);
  const seenSeq = useRef(seq);
  callback.current = onChange;
  useEffect(() => {
    if (seq === seenSeq.current) return;
    seenSeq.current = seq;
    callback.current(useJig.getState().fsChanged);
  }, [seq]);
}
