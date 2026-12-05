import { useCallback, useEffect, useState } from "react";

import { gitStatus, type Project, type RepoChanges } from "../api";
import { touches, useJig } from "../store";
import { useFsChange } from "./useFsChange";

const STATUS_CLASS: Record<string, string> = {
  M: "st-mod",
  A: "st-add",
  "?": "st-add",
  D: "st-del",
  R: "st-mod",
  U: "st-conflict",
};

/** Cambios de git agrupados por repo (Entraste UY: un grupo por repo hijo). */
export function ChangesList({ project }: { project: Project }) {
  const [repos, setRepos] = useState<RepoChanges[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = useJig((s) => s.openFiles[project.name]?.path);
  const openFile = useJig((s) => s.openFile);

  const refresh = useCallback(() => {
    gitStatus(project.path)
      .then((r) => {
        setRepos(r);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  }, [project.path]);

  useEffect(refresh, [refresh]);
  useFsChange((paths) => {
    if (touches(paths, project.path)) refresh();
  });

  if (error) return <p className="muted error">{error}</p>;
  if (!repos) return <p className="muted">cargando…</p>;
  if (repos.length === 0) return <p className="muted">sin git en este proyecto</p>;
  return (
    <div className="list">
      {repos.map((repo) => (
        <div key={repo.root}>
          {repos.length > 1 && <div className="list-repo">{repo.root.split("/").pop()}</div>}
          {repo.files.length === 0 && <p className="muted">sin cambios</p>}
          {repo.files.map((f) => (
            <button
              key={f.path}
              className={`list-item ${selected === f.path ? "list-item-active" : ""}`}
              onClick={() => openFile(project.name, { path: f.path, mode: "diff" })}
              title={f.rel}
            >
              <span className={`st ${STATUS_CLASS[f.status] ?? ""}`}>{f.status}</span>
              <span className="list-name">{f.rel}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
