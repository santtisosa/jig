import type { Committed } from "../api";
import { FileIcon } from "../lib/fileIcons";
import { kindOf } from "../lib/gitStatus";
import { basename, dirname } from "../lib/paths";
import { useJig } from "../store";
import { StatusLetter } from "../ui/primitives";

interface TurnFileRowProps {
  /** Nombre del proyecto donde se abre. */
  project: string;
  file: Committed["files"][number];
  /** Versión de antes del turno: siempre contra esa, también los nuevos (contra HEAD, uno ya commiteado no mostraba nada). */
  rev: string;
}

/** Un archivo del turno: al abrirlo se compara con cómo estaba antes. */
export function TurnFileRow({ project, file, rev }: TurnFileRowProps) {
  const openTab = useJig((s) => s.openTab);
  const kind = kindOf(file.status);
  const dir = dirname(file.rel);
  return (
    <div className="row change-row">
      <button
        type="button"
        className="row-main"
        title={`${file.rel} — comparar con antes del turno`}
        onClick={() => openTab(project, { path: file.path, mode: "diff", rev, revLabel: "antes del turno" })}
      >
        <FileIcon name={file.rel} />
        <span className={`row-label truncate ${kind === "deleted" ? "is-deleted" : ""}`}>
          <span className={`file-name st-${kind}`}>{basename(file.rel)}</span>
          {dir && <span className="file-dir">{dir}</span>}
        </span>
        <span className="line-stats mono tabular">
          {file.added > 0 && <span className="plus">+{file.added}</span>}
          {file.removed > 0 && <span className="minus">−{file.removed}</span>}
        </span>
        <StatusLetter kind={kind} />
      </button>
    </div>
  );
}
