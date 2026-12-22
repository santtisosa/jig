import { create } from "zustand";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { notify } from "../lib/notify";
import { Spinner } from "./primitives";

import "./toast.css";

/** Botón dentro del aviso (Raycast): «Deshacer», «Copiar error», «Cancelar»… */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  /** progress = algo corriendo (con ruedita); queda hasta que termine. */
  kind: "ok" | "error" | "progress";
  title: string;
  detail?: string;
  actions?: ToastAction[];
}

type ToastInput = Omit<Toast, "id">;

/** Los avisos de éxito se van solos; los errores se quedan hasta cerrarlos (tienen info útil). */
const OK_MS = 3500;
/** Con acciones (Deshacer…) se queda más: hay que llegar a apretarla. */
const OK_WITH_ACTIONS_MS = 7000;
/** Se ven a la vez como mucho (el resto se descarta del más viejo al más nuevo). */
const MAX_VISIBLE = 4;

interface ToastState {
  toasts: Toast[];
  push: (toast: ToastInput) => number;
  /** Cambia un aviso en el lugar (un progreso que termina en éxito o error). */
  update: (id: number, toast: ToastInput) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;

/** Con la ventana en segundo plano, el resultado también va como notificación del sistema (el HUD de Raycast). */
function notifyIfAway(toast: ToastInput): void {
  // Sin `document` (tests en node) no hay ventana que mirar.
  if (toast.kind === "progress" || typeof document === "undefined" || document.hasFocus()) return;
  void notify(toast.title, toast.detail ?? "");
}

/** Un error con detalle trae «Copiar error»: el detalle es lo que pegás en un issue o en Claude. */
function withDefaults(toast: ToastInput): ToastInput {
  // Con botones propios es una pregunta ("¿Relanzar igual?"), no un error para pegar en un issue.
  if (toast.kind !== "error" || !toast.detail || toast.actions?.length) return toast;
  const detail = toast.detail;
  const copy: ToastAction = {
    label: "Copiar error",
    run: () => void navigator.clipboard.writeText(detail).catch(() => undefined),
  };
  return { ...toast, actions: [...(toast.actions ?? []), copy] };
}

export const useToasts = create<ToastState>()((set, get) => {
  const autoDismiss = (id: number, toast: ToastInput) => {
    if (toast.kind === "ok") setTimeout(() => get().dismiss(id), toast.actions?.length ? OK_WITH_ACTIONS_MS : OK_MS);
  };
  return {
    toasts: [],
    push: (input) => {
      const id = nextId++;
      const toast = withDefaults(input);
      set((s) => ({ toasts: [...s.toasts.slice(-(MAX_VISIBLE - 1)), { ...toast, id }] }));
      autoDismiss(id, toast);
      notifyIfAway(toast);
      return id;
    },
    update: (id, input) => {
      const toast = withDefaults(input);
      // Si ya se cerró (el usuario lo descartó), el resultado entra como aviso nuevo.
      if (!get().toasts.some((t) => t.id === id)) {
        get().push(input);
        return;
      }
      set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...toast, id } : t)) }));
      autoDismiss(id, toast);
      notifyIfAway(toast);
    },
    dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  };
});

/** Aviso de algo que tarda: muestra la ruedita y después se cambia por el resultado. */
export interface ProgressToast {
  ok: (title: string, detail?: string, actions?: ToastAction[]) => void;
  error: (title: string, detail?: string, actions?: ToastAction[]) => void;
}

export const toast = {
  ok: (title: string, detail?: string, actions?: ToastAction[]) =>
    void useToasts.getState().push({ kind: "ok", title, detail, actions }),
  error: (title: string, detail?: string, actions?: ToastAction[]) =>
    void useToasts.getState().push({ kind: "error", title, detail, actions }),
  progress: (title: string, detail?: string): ProgressToast => {
    const id = useToasts.getState().push({ kind: "progress", title, detail });
    const finish = (kind: "ok" | "error") => (t: string, d?: string, actions?: ToastAction[]) =>
      useToasts.getState().update(id, { kind, title: t, detail: d, actions });
    return { ok: finish("ok"), error: finish("error") };
  },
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
            ) : t.kind === "error" ? (
              <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
            ) : (
              <span className="toast-spinner">
                <Spinner size={14} />
              </span>
            )}
            <div className="toast-text">
              <strong>{t.title}</strong>
              {t.detail && <span className="mono">{t.detail}</span>}
              {t.actions && t.actions.length > 0 && (
                <div className="toast-actions">
                  {t.actions.map((a) => (
                    <button
                      key={a.label}
                      type="button"
                      className="btn btn-ghost is-small"
                      onClick={() => {
                        // Ya respondiste: el aviso no se queda ofreciendo lo mismo.
                        dismiss(t.id);
                        a.run();
                      }}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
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
