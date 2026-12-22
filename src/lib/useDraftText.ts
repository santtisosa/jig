import { useReducer } from "react";

/** Textos a medio escribir de la sesión, por clave. */
const drafts = new Map<string, string>();

type Update = string | ((before: string) => string);

/** Como `useState("")`, pero lo escrito sobrevive a cerrar el campo, cambiar de vista o de proyecto. */
export function useDraftText(key: string): [text: string, setText: (next: Update) => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const read = () => drafts.get(key) ?? "";
  const setText = (next: Update) => {
    const value = typeof next === "function" ? next(read()) : next;
    if (value) drafts.set(key, value);
    else drafts.delete(key);
    redraw();
  };
  return [read(), setText];
}
