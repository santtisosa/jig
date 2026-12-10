import { create } from "zustand";

import { botLogo } from "../api";

/** Logo de cada bot como blob URL; `null` = no tiene (o no cargó) → iniciales. */
interface BotLogosState {
  urls: Record<string, string | null>;
  load: (name: string) => void;
  /** Tras cambiar el logo: suelta el viejo y lo vuelve a pedir. */
  forget: (name: string) => void;
}

const pending = new Set<string>();
/** Sube con cada `forget`: una carga vieja que llega tarde no pisa el logo nuevo. */
const generation = new Map<string, number>();

export const useBotLogos = create<BotLogosState>()((set, get) => ({
  urls: {},
  load: (name) => {
    if (name in get().urls || pending.has(name)) return;
    pending.add(name);
    const gen = generation.get(name) ?? 0;
    botLogo(name)
      .then((logo) =>
        logo ? URL.createObjectURL(new Blob([new Uint8Array(logo.bytes)], { type: logo.mime })) : null,
      )
      .catch((e: unknown) => {
        console.error(`logo del bot ${name}:`, e);
        return null;
      })
      .then((url) => {
        if ((generation.get(name) ?? 0) !== gen) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        set((s) => ({ urls: { ...s.urls, [name]: url } }));
      })
      .finally(() => pending.delete(name));
  },
  forget: (name) => {
    const url = get().urls[name];
    if (url) URL.revokeObjectURL(url);
    generation.set(name, (generation.get(name) ?? 0) + 1);
    pending.delete(name);
    set((s) => {
      const { [name]: _gone, ...urls } = s.urls;
      return { urls };
    });
    // Los logos visibles no vuelven a pedirlo solos: se pide acá.
    get().load(name);
  },
}));
