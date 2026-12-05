import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

/**
 * Cambios sin guardar por ruta. Viven fuera del editor para sobrevivir a
 * cambiar de pestaña, de vista o cerrar la pestaña: cerrar nunca pierde trabajo.
 * `base` es lo que había en disco cuando empezaste a editar.
 */
export interface Draft {
  base: string;
  text: string;
}

interface DraftsState {
  drafts: Record<string, Draft>;
  setDraft: (path: string, draft: Draft | null) => void;
}

/** Escribir a localStorage en cada tecla serializaría megas: se agrupa cada 400 ms. */
const WRITE_DELAY_MS = 400;
const pendingWrites = new Map<string, string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  flushTimer = null;
  for (const [key, value] of pendingWrites) localStorage.setItem(key, value);
  pendingWrites.clear();
}

const debouncedStorage: StateStorage = {
  getItem: (key) => pendingWrites.get(key) ?? localStorage.getItem(key),
  setItem: (key, value) => {
    pendingWrites.set(key, value);
    flushTimer ??= setTimeout(flush, WRITE_DELAY_MS);
  },
  removeItem: (key) => {
    pendingWrites.delete(key);
    localStorage.removeItem(key);
  },
};
// Al cerrar la ventana no queda nada sin escribir.
window.addEventListener("pagehide", flush);

/** Tope de lo que se guarda en localStorage (los archivos editables pesan < 1 MB). */
const MAX_PERSISTED_CHARS = 3_000_000;

export const useDrafts = create<DraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      setDraft: (path, draft) =>
        set((s) => {
          if (draft === null) {
            if (!(path in s.drafts)) return s;
            const { [path]: _removed, ...rest } = s.drafts;
            return { drafts: rest };
          }
          return { drafts: { ...s.drafts, [path]: draft } };
        }),
    }),
    {
      // Persistidos: ⌘Q o un crash no pierden lo que no guardaste.
      name: "jig-drafts",
      version: 1,
      storage: createJSONStorage(() => debouncedStorage),
      partialize: (s) => {
        let budget = MAX_PERSISTED_CHARS;
        const kept: Record<string, Draft> = {};
        for (const [path, draft] of Object.entries(s.drafts)) {
          budget -= draft.text.length + draft.base.length;
          if (budget < 0) break;
          kept[path] = draft;
        }
        return { drafts: kept };
      },
    },
  ),
);
