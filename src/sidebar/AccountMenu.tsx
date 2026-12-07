import { useEffect, useState } from "react";
import { Check, Plus, Settings } from "lucide-react";

import { addAccount, errorText, listAccounts, setActiveAccount, type AccountsState } from "../api";
import { useAgent } from "../agent";
import { useJig } from "../store";
import { Kbd } from "../ui/primitives";

/** Cambio pendiente de confirmar (hay agentes trabajando). `slug: null` = Principal. */
interface PendingSwitch {
  slug: string | null;
  label: string;
}

/**
 * Menú del avatar: cuentas de Claude (Principal + las agregadas), agregar una
 * y abrir ajustes. Cambiar de cuenta relanza la terminal de Claude de cada proyecto.
 */
export function AccountMenu({ onClose }: { onClose: () => void }) {
  const [accounts, setAccounts] = useState<AccountsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const openSettings = useJig((s) => s.openSettings);
  const restartAllClaude = useJig((s) => s.restartAllClaude);
  const workingCount = useAgent((s) => Object.values(s.status).filter((st) => st === "working").length);

  useEffect(() => {
    listAccounts()
      .then(setAccounts)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);

  const apply = async ({ slug }: PendingSwitch) => {
    setPending(null);
    try {
      const next = await setActiveAccount(slug);
      setAccounts(next);
      setError(null);
      restartAllClaude();
      // Los límites de 5 h / 7 d eran de la cuenta anterior: vuelven con la primera respuesta.
      useAgent.setState({ limits: null });
      // Con avisos (links que se rompieron) el menú queda abierto para leerlos.
      if (next.diverged.length === 0) onClose();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const choose = (target: PendingSwitch) => {
    if (target.slug === (accounts?.active ?? null)) return;
    if (workingCount > 0) setPending(target);
    else void apply(target);
  };

  const submitNew = async () => {
    if (!newName?.trim()) return;
    try {
      setAccounts(await addAccount(newName));
      setNewName(null);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const active = accounts?.active ?? null;
  const rows: { slug: string | null; label: string; email: string | null }[] = [
    { slug: null, label: "Principal", email: accounts?.principal_email ?? null },
    ...(accounts?.accounts ?? []).map((a) => ({ slug: a.slug, label: a.name, email: a.email })),
  ];

  return (
    <div className="account-menu-body">
      <p className="account-menu-title">Cuenta de Claude</p>
      <div role="menu" aria-label="Cuentas de Claude">
        {rows.map((row) => (
          <button
            key={row.slug ?? "__principal"}
            type="button"
            role="menuitemradio"
            aria-checked={row.slug === active}
            className="account-row"
            onClick={() => choose(row)}
          >
            <span className="account-check">{row.slug === active && <Check size={13} strokeWidth={2} aria-hidden />}</span>
            <span className="account-text">
              <span className="truncate">{row.label}</span>
              <span className="account-email truncate">{row.email ?? "Sin login todavía"}</span>
            </span>
          </button>
        ))}
      </div>

      {pending && (
        <div className="account-confirm" role="alert">
          <p>
            {workingCount === 1 ? "Hay 1 agente trabajando" : `Hay ${workingCount} agentes trabajando`}. Cambiar a{" "}
            <strong>{pending.label}</strong> relanza Claude y corta lo que esté haciendo.
          </p>
          <div className="account-actions">
            <button type="button" className="btn btn-ghost is-small" onClick={() => setPending(null)}>
              Cancelar
            </button>
            <button type="button" className="btn btn-primary is-small" onClick={() => void apply(pending)}>
              Cambiar igual
            </button>
          </div>
        </div>
      )}

      {newName === null ? (
        <button type="button" className="account-row" onClick={() => setNewName("")}>
          <span className="account-check">
            <Plus size={13} strokeWidth={2} aria-hidden />
          </span>
          Agregar cuenta…
        </button>
      ) : (
        <form
          className="account-new"
          onSubmit={(e) => {
            e.preventDefault();
            void submitNew();
          }}
        >
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNewName(null))}
            placeholder="Nombre (ej. Trabajo)"
            aria-label="Nombre de la cuenta nueva"
            spellCheck={false}
          />
          <button type="submit" className="btn btn-primary is-small" disabled={!newName.trim()}>
            Agregar
          </button>
        </form>
      )}

      {error && <p className="account-error">{error}</p>}
      {accounts && accounts.diverged.length > 0 && (
        <p className="account-warning">
          Ya no se comparten con tu cuenta principal: {accounts.diverged.join(", ")}. Claude los reescribió en la carpeta de
          esta cuenta.
        </p>
      )}

      <div className="account-sep" />
      <button
        type="button"
        className="account-row"
        onClick={() => {
          onClose();
          openSettings("profile");
        }}
      >
        <span className="account-check">
          <Settings size={13} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="account-text">Perfil y ajustes</span>
        <Kbd>⌘,</Kbd>
      </button>
    </div>
  );
}
