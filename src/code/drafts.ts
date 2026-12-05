import { create } from "zustand";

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

export const useDrafts = create<DraftsState>()((set) => ({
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
}));
