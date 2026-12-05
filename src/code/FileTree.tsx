import { useEffect, useState } from "react";

import { listDir, type DirEntry, type Project } from "../api";
import { useJig } from "../store";

interface DirProps {
  project: Project;
  path: string;
  depth: number;
}

/** Una carpeta: se lista al montarse (es decir, al expandirla). */
function Dir({ project, path, depth }: DirProps) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listDir(path)
      .then(setEntries)
      .catch((e: unknown) => setError(String(e)));
  }, [path]);

  if (error) return <p className="muted error">{error}</p>;
  if (!entries) return null;
  return (
    <>
      {entries.map((e) => (
        <Entry key={e.path} project={project} entry={e} depth={depth} />
      ))}
    </>
  );
}

function Entry({ project, entry, depth }: { project: Project; entry: DirEntry; depth: number }) {
  const [isOpen, setIsOpen] = useState(false);
  const isSelected = useJig((s) => s.openFiles[project.name]?.path === entry.path);
  const openFile = useJig((s) => s.openFile);
  const onClick = () =>
    entry.is_dir
      ? setIsOpen(!isOpen)
      : openFile(project.name, { path: entry.path, mode: "edit" });
  return (
    <>
      <button
        className={`list-item ${isSelected ? "list-item-active" : ""}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={onClick}
      >
        <span className="tree-icon">{entry.is_dir ? (isOpen ? "▾" : "▸") : " "}</span>
        <span className="list-name">{entry.name}</span>
      </button>
      {isOpen && <Dir project={project} path={entry.path} depth={depth + 1} />}
    </>
  );
}

// ponytail: el árbol no se refresca solo; colapsar/expandir relista. Sumar refresco con el watcher si molesta.
export function FileTree({ project }: { project: Project }) {
  return (
    <div className="list">
      <Dir project={project} path={project.path} depth={0} />
    </div>
  );
}
