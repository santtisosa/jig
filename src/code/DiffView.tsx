import { useCallback, useEffect, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";

import { gitHeadFile, readFile } from "../api";
import { EDITOR_OPTIONS, JIG_THEME, languageOf } from "./monaco";
import { useFsChange } from "./useFsChange";

interface Sides {
  head: string;
  disk: string;
}

/** HEAD vs working tree, de solo lectura. Archivo nuevo → HEAD vacío; borrado → disco vacío. */
export function DiffView({ path }: { path: string }) {
  const [sides, setSides] = useState<Sides | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([gitHeadFile(path), readFile(path).catch(() => "")])
      .then(([head, disk]) => {
        setSides({ head, disk });
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  }, [path]);

  useEffect(load, [load]);
  useFsChange((paths) => {
    if (paths.includes(path)) load();
  });

  if (error) return <p className="muted error">{error}</p>;
  if (!sides) return null;
  return (
    <DiffEditor
      original={sides.head}
      modified={sides.disk}
      language={languageOf(path)}
      theme={JIG_THEME}
      options={{ ...EDITOR_OPTIONS, readOnly: true, renderSideBySide: false }}
    />
  );
}
