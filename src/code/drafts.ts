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

/**
 * Los borradores que entran en `max` caracteres, del último editado al primero. Uno
 * gigante se saltea: no deja sin respaldo a los demás.
 */
export function draftsWithin(drafts: Record<string, Draft>, max: number): Record<string, Draft> {
  let budget = max;
  const kept: Array<[string, Draft]> = [];
  for (const [path, draft] of Object.entries(drafts).reverse()) {
    const size = JSON.stringify(draft).length;
    if (size > budget) continue;
    budget -= size;
    kept.push([path, draft]);
  }
  return Object.fromEntries(kept.reverse());
}

/** Escribir a localStorage en cada tecla serializaría megas: se agrupa cada 400 ms. */
const WRITE_DELAY_MS = 400;
const pendingWrites = new Map<string, string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  flushTimer = null;
  try {
    for (const [key, value] of pendingWrites) localStorage.setItem(key, value);
  } catch (e) {
    // Cuota llena: mejor perder la copia de respaldo que trabar jig-session.
    console.warn("[drafts] no entran en localStorage; quedan solo en memoria", e);
  } finally {
    pendingWrites.clear();
  }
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

/**
 * Tope de lo que se guarda en localStorage (~5 MB por origen, compartido con
 * jig-session). Se mide lo serializado (JSON escapa \n y comillas).
 */
const MAX_PERSISTED_CHARS = 1_000_000;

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
          // Se saca y se vuelve a poner: el orden de las claves es el de la última edición.
          const { [path]: _previous, ...rest } = s.drafts;
          return { drafts: { ...rest, [path]: draft } };
        }),
    }),
    {
      // Persistidos: ⌘Q o un crash no pierden lo que no guardaste.
      name: "jig-drafts",
      version: 1,
      storage: createJSONStorage(() => debouncedStorage),
      partialize: (s) => ({ drafts: draftsWithin(s.drafts, MAX_PERSISTED_CHARS) }),
    },
  ),
);
