import { useEffect } from "react";

import { Spinner } from "../ui/primitives";
import "../ui/overlay.css";

interface GlobalHooksDialogProps {
  /** Instalando: los botones quedan deshabilitados. */
  isBusy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Permiso para escribir los hooks de Jig en el settings.json de Claude. Solo pregunta:
 * quien lo abre instala (Ajustes → Claude Code y el asistente de primer arranque).
 */
export function GlobalHooksDialog({ isBusy, onConfirm, onCancel }: GlobalHooksDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !isBusy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isBusy, onCancel]);

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !isBusy && onCancel()}>
      <section className="sheet is-compact" role="dialog" aria-modal="true" aria-labelledby="global-hooks-title">
        <header className="sheet-header">
          <div className="sheet-title">
            <h2 id="global-hooks-title">Avisos de cualquier Claude</h2>
          </div>
        </header>
        <div className="sheet-body">
          <p>
            Jig va a agregar sus hooks a <code>~/.claude/settings.json</code> y al de cada cuenta de Jig. Así recibe los
            avisos de los Claude que no abrió él: los que herdr restaura después de reiniciar y los que escribís a mano.
          </p>
          <p>
            Los hooks solo hacen algo dentro de una terminal de Jig. Tus otros hooks y tu statusLine no cambian, y queda una
            copia en <code>settings.json.jig-backup</code>. Los Claude ya abiertos los toman en su próxima sesión.
          </p>
          <p>Para sacarlos, apagá el interruptor en Ajustes → Claude Code.</p>
        </div>
        <footer className="sheet-footer">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={isBusy}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={isBusy}>
            {isBusy && <Spinner />}
            Instalar
          </button>
        </footer>
      </section>
    </div>
  );
}
