import { create } from "zustand";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import "./toast.css";

export interface Toast {
  id: number;
  kind: "ok" | "error";
  title: string;
  detail?: string;
}

/** Los avisos de éxito se van solos; los errores se quedan hasta cerrarlos (tienen info útil). */
const OK_MS = 3500;

interface ToastState {
  toasts: Toast[];
  push: (toast: Omit<Toast, "id">) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useToasts = create<ToastState>()((set, get) => ({
  toasts: [],
  push: (toast) => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    if (toast.kind === "ok") setTimeout(() => get().dismiss(id), OK_MS);
  },
  dismiss: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  ok: (title: string, detail?: string) =>
    useToasts.getState().push({ kind: "ok", title, detail }),
  error: (title: string, detail?: string) =>
    useToasts.getState().push({ kind: "error", title, detail }),
};

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="toaster" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 16 }}
            className={`toast is-${t.kind}`}
            role={t.kind === "error" ? "alert" : "status"}
          >
            {t.kind === "ok" ? (
              <CircleCheck size={16} strokeWidth={1.75} aria-hidden />
            ) : (
              <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
            )}
            <div className="toast-text">
              <strong>{t.title}</strong>
              {t.detail && <span className="mono">{t.detail}</span>}
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Cerrar aviso"
              onClick={() => dismiss(t.id)}
            >
              <X size={14} strokeWidth={2} aria-hidden />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
