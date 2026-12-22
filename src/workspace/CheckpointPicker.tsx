import { useEffect, useRef, useState } from "react";
import { ArchiveRestore, Camera } from "lucide-react";

import { checkpointCreate, checkpointList, checkpointRestore, errorText, type Checkpoint, type Project } from "../api";
import { useGit } from "../gitStore";
import { toast } from "../ui/toast";
import { relativeTime } from "../lib/time";

/** Doble clic para restaurar: pisa el working tree (aunque antes se guarda una foto). */
const CONFIRM_MS = 3000;

interface CheckpointPickerProps {
  project: Project;
  repoRoot: string;
  /** Todos los repos del proyecto: si hay más de uno, se elige cuál. */
  repos: string[];
  onChooseRepo: (root: string) => void;
  onClose: () => void;
}

/** Fotos del working tree tomadas antes de cada turno de Claude; restaurar vuelve a esa foto. */
export function CheckpointPicker({ project, repoRoot, repos, onChooseRepo, onClose }: CheckpointPickerProps) {
  const [items, setItems] = useState<Checkpoint[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const refresh = useGit((s) => s.refresh);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = () =>
    checkpointList(repoRoot, project.path)
      .then(setItems)
      .catch((e: unknown) => {
        toast.error("No pude leer los checkpoints", errorText(e));
        setItems([]);
      });

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoRoot]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      // El botón que abre el popover lo maneja él mismo (si no, cierra y reabre).
      if (target.closest?.(".branch-anchor, .timeline-anchor")) return;
      if (rootRef.current && !rootRef.current.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(null), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const restore = (c: Checkpoint) => {
    if (confirming !== c.sha) return setConfirming(c.sha);
    setConfirming(null);
    setIsBusy(true);
    checkpointRestore(repoRoot, project.path, c.sha)
      .then(() => {
        toast.ok("Volviste al checkpoint", "El estado de recién quedó guardado como otro checkpoint.");
        void load();
      })
      .catch((e: unknown) => toast.error("No pude restaurar", errorText(e)))
      .finally(() => {
        setIsBusy(false);
        refresh(project);
      });
  };

  const snapshotNow = () =>
    checkpointCreate(repoRoot, project.path, "Guardado a mano")
      .then((sha) => {
        if (sha) toast.ok("Checkpoint guardado");
        else toast.ok("Ya había un checkpoint igual");
        void load();
      })
      .catch((e: unknown) => toast.error("No pude guardar el checkpoint", errorText(e)));

  return (
    <div ref={rootRef} className="branch-picker session-picker" role="dialog" aria-label="Checkpoints">
      {repos.length > 1 && (
        <div className="checkpoint-repos" role="radiogroup" aria-label="Repo">
          {repos.map((root) => (
            <button
              key={root}
              type="button"
              role="radio"
              aria-checked={root === repoRoot}
              className={`checkpoint-repo ${root === repoRoot ? "is-on" : ""}`}
              onClick={() => onChooseRepo(root)}
            >
              {root.slice(root.lastIndexOf("/") + 1)}
            </button>
          ))}
        </div>
      )}
      <button type="button" className="branch-item session-new" onClick={() => void snapshotNow()} disabled={isBusy}>
        <Camera size={14} strokeWidth={1.75} aria-hidden />
        <span className="branch-name">Guardar checkpoint ahora</span>
      </button>
      <div className="branch-list">
        {!items && <p className="branch-empty">Leyendo checkpoints…</p>}
        {items?.length === 0 && (
          <p className="branch-empty">Se guardan solos cada vez que Claude empieza a trabajar.</p>
        )}
        {items?.map((c) => (
          <div key={c.sha} className="branch-item session-item checkpoint-item">
            <ArchiveRestore size={14} strokeWidth={1.75} aria-hidden />
            <span className="session-text">
              <span className="branch-name truncate">{c.label}</span>
              <span className="branch-date">
                {relativeTime(c.created_ms)} ·{" "}
                {c.changed_files === 0 ? "igual a ahora" : `${c.changed_files} archivos distintos de ahora`}
              </span>
            </span>
            <button
              type="button"
              className={`btn is-small ${confirming === c.sha ? "btn-danger" : "btn-ghost"}`}
              disabled={isBusy || c.changed_files === 0}
              onClick={() => restore(c)}
            >
              {confirming === c.sha ? "¿Seguro?" : "Restaurar"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
