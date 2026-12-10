import { create } from "zustand";

import { errorText, getProfile, type Profile } from "./api";

interface ProfileState {
  profile: Profile | null;
  error: string | null;
  load: () => void;
}

/** Perfil local (git + claude). Se pide una vez; `claude --version` tarda ~1 s. */
export const useProfile = create<ProfileState>()((set, get) => ({
  profile: null,
  error: null,
  load: () => {
    if (get().profile) return;
    getProfile()
      .then((profile) => set({ profile, error: null }))
      .catch((e: unknown) => set({ error: errorText(e) }));
  },
}));

/** "Santiago Sosa" → "SS"; sin nombre, la inicial del mail; si nada, "J". */
export function initialsOf(profile: Profile | null): string {
  return initials(profile?.name?.trim() || profile?.email?.trim() || "");
}

/** Dos letras de un nombre: «Juan Pérez» → JP, «revisor» → RE. */
export function initials(source: string): string {
  const words = source.split(/[\s@._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0]?.slice(0, 2) ?? "J");
  return letters.toUpperCase();
}
