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
}

type Busy = "commit" | "push" | "pull" | "ai" | null;

/** Caja de commit estilo VS Code: mensaje, ✦ generar con Claude, commit (y push), pull/push. */
export function CommitBox({ project, repo }: CommitBoxProps) {
  const [message, setMessageState] = useState(() => drafts.get(repo.root) ?? "");
  const [busy, setBusy] = useState<Busy>(null);
  const refresh = useGit((s) => s.refresh);
  const staged = repo.files.filter((f) => f.is_staged);
  const { ahead, behind } = repo.branch;

  const setMessage = (text: string) => {
    drafts.set(repo.root, text);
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

  const commit = (andPush: boolean) =>
    withBusy("commit", async () => {
      try {
        // Sin nada en stage, se commitea todo (como el "smart commit" de VS Code).
        if (staged.length === 0) await gitStage(repo.root, repo.files.map((f) => f.path));
        // Proyecto = subcarpeta del repo: el backend no commitea si hay stage afuera.
        const scope = project.path !== repo.root && project.path.startsWith(`${repo.root}/`) ? project.path : undefined;
        await gitCommit(repo.root, message, false, scope);
        setMessage("");
        if (andPush) {
          await gitPush(repo.root);
          toast.ok("Commit subido", repo.branch.head ?? undefined);
        } else {
          toast.ok("Commit creado");
        }
      } catch (e) {
        toast.error(andPush ? "No se pudo commitear o subir" : "No se pudo commitear", errorText(e));
      }
    });

  const generate = () =>
    withBusy("ai", async () => {
      try {
        // Sin nada en stage, el backend describe todo lo cambiado (no stagea por su cuenta).
        setMessage(await aiCommitMessage(repo.root));
      } catch (e) {
        toast.error("Claude no pudo escribir el mensaje", errorText(e));
      }
    });

  const sync = (kind: "push" | "pull") =>
    withBusy(kind, async () => {
      try {
        await (kind === "push" ? gitPush(repo.root) : gitPull(repo.root));
        toast.ok(kind === "push" ? "Cambios subidos" : "Rama actualizada");
      } catch (e) {
        toast.error(kind === "push" ? "No se pudo subir" : "No se pudo actualizar", errorText(e));
      }
    });

  const canCommit = message.trim().length > 0 && repo.files.length > 0 && busy === null;
  const Spinner = <LoaderCircle size={14} strokeWidth={2} className="spin" aria-hidden />;

  return (
    <div className="commit-box">
      <div className="commit-input">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.metaKey && canCommit) {
              e.preventDefault();
              void commit(e.shiftKey);
            }
          }}
          placeholder={
            staged.length > 0
              ? `Mensaje para ${staged.length} ${staged.length === 1 ? "archivo" : "archivos"} en stage`
              : "Mensaje de commit (se commitea todo)"
          }
          aria-label="Mensaje de commit"
          rows={message.includes("\n") ? 4 : 2}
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
        <button type="button" className="btn btn-ghost" disabled={!canCommit} onClick={() => void commit(true)} title="⌘⇧↵">
          Commit y push
        </button>
        <span className="commit-spacer" />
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
      </div>
    </div>
  );
}
