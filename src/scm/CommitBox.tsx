import { useState } from "react";
import { ArrowDown, ArrowUp, Check, LoaderCircle, Sparkles } from "lucide-react";

import { aiCommitMessage, errorText, gitCommit, gitPull, gitPush, gitStage, type Project, type RepoChanges } from "../api";
import { useGit } from "../gitStore";
import { toast } from "../ui/toast";

/** Mensajes en curso por repo: cambiar de vista no pierde lo que escribiste. */
const drafts = new Map<string, string>();

interface CommitBoxProps {
  project: Project;
  repo: RepoChanges;
  /** Con varios repos, de cuál es este commit. */
  repoName?: string;
  /** `false` en un repo de afuera del proyecto: ahí solo se commitea, sin subir ni bajar nada. */
  canSync: boolean;
  /** Se enfocó o se tocó algo de la caja. */
  onUse: () => void;
}

/** La caja mide una línea y crece con el mensaje hasta acá. */
const MAX_ROWS = 6;

type Busy = "commit" | "push" | "pull" | "ai" | null;

/** Caja de commit estilo VS Code: mensaje, ✦ generar con Claude, commit (y push), pull/push. */
export function CommitBox({ project, repo, repoName, canSync, onUse }: CommitBoxProps) {
  // Varias pestañas comparten el repo de monorepo: cada una tiene su borrador.
  const draftKey = `${project.path}|${repo.root}`;
  // Proyecto = subcarpeta del repo: commit y mensaje solo de esa carpeta.
  const scope = project.path !== repo.root && project.path.startsWith(`${repo.root}/`) ? project.path : undefined;
  const [message, setMessageState] = useState(() => drafts.get(draftKey) ?? "");
  const [busy, setBusy] = useState<Busy>(null);
  const refresh = useGit((s) => s.refresh);
  const staged = repo.files.filter((f) => f.is_staged);
  const { ahead, behind } = repo.branch;

  const setMessage = (text: string) => {
    drafts.set(draftKey, text);
    setMessageState(text);
  };

  const withBusy = async (kind: Busy, work: () => Promise<void>) => {
    setBusy(kind);
    try {
      await work();
    } finally {
      setBusy(null);
      refresh(project);
    }
  };

  const conflicts = repo.files.filter((f) => f.status === "U").length;

  const commit = (andPush: boolean) =>
    withBusy("commit", async () => {
      // Commitear un archivo con <<<<<<< adentro rompe el código de todos.
      if (conflicts > 0) {
        toast.error(
          `Hay ${conflicts} ${conflicts === 1 ? "conflicto" : "conflictos"} sin resolver`,
          "Resolvelos (o pedíselo a Claude) antes de commitear.",
        );
        return;
      }
      try {
        // Sin nada en stage, se commitea todo (como el "smart commit" de VS Code).
        if (staged.length === 0) await gitStage(repo.root, repo.files.map((f) => f.path));
        // El backend no commitea si hay stage fuera de la carpeta del proyecto.
        await gitCommit(repo.root, message, false, scope);
        setMessage("");
      } catch (e) {
        toast.error("No se pudo commitear", errorText(e));
        return;
      }
      if (!andPush) {
        toast.ok("Commit creado");
        return;
      }
      const progress = toast.progress("Subiendo el commit…", repo.branch.head ?? undefined);
      try {
        await gitPush(repo.root);
        progress.ok("Commit subido", repo.branch.head ?? undefined);
      } catch (e) {
        // El commit quedó hecho: solo falló subirlo (sin red, rama protegida…).
        progress.error("Commit creado, pero no se pudo subir", errorText(e));
      }
    });

  const generate = () =>
    withBusy("ai", async () => {
      try {
        // Sin nada en stage, el backend describe todo lo cambiado (no stagea por su cuenta).
        const generated = await aiCommitMessage(repo.root, scope);
        // Se lee al llegar: pudiste escribir algo mientras Claude pensaba.
        const mine = drafts.get(draftKey)?.trim() ? drafts.get(draftKey) : undefined;
        setMessage(generated);
        if (mine) toast.ok("Mensaje reemplazado por el de Claude", undefined, [{ label: "Volver al mío", run: () => setMessage(mine) }]);
      } catch (e) {
        toast.error("Claude no pudo escribir el mensaje", errorText(e));
      }
    });

  const sync = (kind: "push" | "pull") =>
    withBusy(kind, async () => {
      const progress = toast.progress(kind === "push" ? "Subiendo cambios…" : "Trayendo cambios…");
      try {
        await (kind === "push" ? gitPush(repo.root) : gitPull(repo.root));
        progress.ok(kind === "push" ? "Cambios subidos" : "Rama actualizada");
      } catch (e) {
        progress.error(kind === "push" ? "No se pudo subir" : "No se pudo actualizar", errorText(e));
      }
    });

  const canCommit = message.trim().length > 0 && repo.files.length > 0 && busy === null;
  const Spinner = <LoaderCircle size={14} strokeWidth={2} className="spin" aria-hidden />;

  return (
    // El puntero también: en macOS un clic no le da foco a un botón.
    <div className={`commit-box ${message ? "has-text" : ""}`} onFocus={onUse} onPointerDown={onUse}>
      {repoName && <span className="commit-repo mono truncate">{repoName}</span>}
      <div className="commit-input">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.metaKey && canCommit) {
              e.preventDefault();
              // ⌘⇧↵ pide subirlo: donde no se puede, no commitea a medias.
              if (canSync || !e.shiftKey) void commit(e.shiftKey);
            }
          }}
          placeholder={
            staged.length > 0
              ? `Mensaje para ${staged.length} ${staged.length === 1 ? "archivo" : "archivos"} en stage`
              : "Mensaje de commit (se commitea todo)"
          }
          aria-label="Mensaje de commit"
          rows={Math.min(MAX_ROWS, message.split("\n").length)}
          spellCheck={false}
        />
        <button
          type="button"
          className="ai-btn"
          onClick={() => void generate()}
          disabled={busy !== null || repo.files.length === 0}
          title="Que Claude escriba el mensaje a partir del diff"
          aria-label="Generar mensaje con Claude"
        >
          {busy === "ai" ? Spinner : <Sparkles size={14} strokeWidth={1.75} aria-hidden />}
        </button>
      </div>
      <div className="commit-actions">
        <button type="button" className="btn btn-primary commit-btn" disabled={!canCommit} onClick={() => void commit(false)} title="⌘↵">
          {busy === "commit" ? Spinner : <Check size={14} strokeWidth={2} aria-hidden />}
          Commit
        </button>
        {canSync && (
          <button type="button" className="btn btn-ghost" disabled={!canCommit} onClick={() => void commit(true)} title="⌘⇧↵">
            Commit y push
          </button>
        )}
      </div>
      {canSync && <div className="commit-sync">
        <button
          type="button"
          className="btn btn-ghost is-small"
          disabled={busy !== null}
          onClick={() => void sync("pull")}
          title={behind > 0 ? `${behind} commits para bajar` : "Traer cambios (solo fast-forward)"}
        >
          {busy === "pull" ? Spinner : <ArrowDown size={13} strokeWidth={2} aria-hidden />}
          {behind > 0 && <span className="tabular">{behind}</span>}
        </button>
        <button
          type="button"
          className="btn btn-ghost is-small"
          disabled={busy !== null}
          onClick={() => void sync("push")}
          title={ahead > 0 ? `${ahead} commits para subir` : "Subir la rama"}
        >
          {busy === "push" ? Spinner : <ArrowUp size={13} strokeWidth={2} aria-hidden />}
          {ahead > 0 && <span className="tabular">{ahead}</span>}
        </button>
      </div>}
    </div>
  );
}
