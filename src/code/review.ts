import { create } from "zustand";

/** Un comentario sobre unas líneas, para mandarle a Claude junto con los demás. */
export interface ReviewComment {
  id: string;
  path: string;
  start: number;
  end: number;
  snippet: string;
  text: string;
}

interface Pending {
  path: string;
  start: number;
  end: number;
  snippet: string;
}

interface ReviewState {
  pending: Pending | null;
  comments: ReviewComment[];
  setPending: (p: Pending | null) => void;
  add: (text: string) => void;
  remove: (id: string) => void;
  removeMany: (ids: string[]) => void;
}

const MAX_SNIPPET = 240;

export const useReview = create<ReviewState>()((set) => ({
  pending: null,
  comments: [],
  setPending: (pending) => set({ pending }),
  add: (text) =>
    set((s) => {
      if (!s.pending || !text.trim()) return { pending: null };
      const comment: ReviewComment = { ...s.pending, id: `c${Date.now()}`, text: text.trim() };
      return { pending: null, comments: [...s.comments, comment] };
    }),
  remove: (id) => set((s) => ({ comments: s.comments.filter((c) => c.id !== id) })),
  removeMany: (ids) => set((s) => ({ comments: s.comments.filter((c) => !ids.includes(c.id)) })),
}));

export function clipSnippet(text: string): string {
  const t = text.trim();
  return t.length > MAX_SNIPPET ? `${t.slice(0, MAX_SNIPPET)}…` : t;
}

/** Un solo mensaje para Claude con todos los comentarios, en orden de archivo y línea. */
export function reviewPrompt(comments: ReviewComment[], rel: (path: string) => string): string {
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.start - b.start);
  const items = sorted.map((c, i) => {
    const where = c.start === c.end ? `${rel(c.path)}:${c.start}` : `${rel(c.path)}:${c.start}-${c.end}`;
    const quote = c.snippet ? `\n   > ${c.snippet.replace(/\n/g, "\n   > ")}` : "";
    return `${i + 1}. ${where} — ${c.text}${quote}`;
  });
  return `Revisé el código y te dejo ${sorted.length === 1 ? "un comentario" : `${sorted.length} comentarios`}. Atendé cada uno (si alguno no corresponde, decime por qué):\n\n${items.join("\n")}`;
}
