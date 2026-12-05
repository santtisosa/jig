import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { Config } from "./api";

export type RightView = "changes" | "files";
export type OpenMode = "diff" | "edit";

export interface OpenFile {
  path: string;
  mode: OpenMode;
}

interface JigState {
  config: Config | null;
  configError: string | null;
  activeProject: string | null;
  /** Pestañas ya activadas: sus terminales están vivas (arranque perezoso). */
  started: string[];
  collapsedGroups: string[];
  view: RightView;
  openFiles: Record<string, OpenFile>;
  /** Último lote del watcher; `fsSeq` sube en cada lote para disparar efectos. */
  fsSeq: number;
  fsChanged: string[];

  setConfig: (config: Config | null, error: string | null) => void;
  activate: (project: string) => void;
  toggleGroup: (group: string) => void;
  setView: (view: RightView) => void;
  openFile: (project: string, file: OpenFile | null) => void;
  pushFsChanges: (paths: string[]) => void;
}

export const useJig = create<JigState>()(
  persist(
    (set) => ({
      config: null,
      configError: null,
      activeProject: null,
      started: [],
      collapsedGroups: [],
      view: "changes",
      openFiles: {},
      fsSeq: 0,
      fsChanged: [],

      setConfig: (config, configError) => set({ config, configError }),
      activate: (project) =>
        set((s) => ({
          activeProject: project,
          started: s.started.includes(project) ? s.started : [...s.started, project],
        })),
      toggleGroup: (group) =>
        set((s) => ({
          collapsedGroups: s.collapsedGroups.includes(group)
            ? s.collapsedGroups.filter((g) => g !== group)
            : [...s.collapsedGroups, group],
        })),
      setView: (view) => set({ view }),
      openFile: (project, file) =>
        set((s) => {
          const { [project]: _previous, ...rest } = s.openFiles;
          return { openFiles: file ? { ...rest, [project]: file } : rest };
        }),
      pushFsChanges: (paths) => set((s) => ({ fsSeq: s.fsSeq + 1, fsChanged: paths })),
    }),
    {
      name: "jig-session",
      version: 1,
      // Sesión (criterio 6): pestaña activa, vista, archivos abiertos y grupos.
      partialize: (s) => ({
        activeProject: s.activeProject,
        view: s.view,
        openFiles: s.openFiles,
        collapsedGroups: s.collapsedGroups,
      }),
    },
  ),
);

/** `true` si alguna ruta cambiada afecta a `dir` (o a un `.git`, por commits/checkouts). */
export function touches(paths: string[], dir: string): boolean {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  return paths.some((p) => p === dir || p.startsWith(prefix) || p.includes("/.git/"));
}
