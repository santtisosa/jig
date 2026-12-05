import { Channel, invoke } from "@tauri-apps/api/core";

/** Espejo de `config.rs`. */
export interface Group {
  name: string;
  color: string;
}

export interface Project {
  name: string;
  group?: string;
  path: string;
  color?: string;
  command?: string;
  extra_panes?: string[];
}

export interface Config {
  groups: Group[];
  projects: Project[];
}

/** Espejo de `git.rs`. */
export interface FileChange {
  path: string;
  rel: string;
  status: string;
}

export interface RepoChanges {
  root: string;
  files: FileChange[];
}

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export const loadConfig = () => invoke<Config>("load_config");
export const gitStatus = (path: string) => invoke<RepoChanges[]>("git_status", { path });
export const gitHeadFile = (path: string) => invoke<string>("git_head_file", { path });
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
export const readFile = (path: string) => invoke<string>("read_file", { path });
export const writeFile = (path: string, text: string) => invoke<void>("write_file", { path, text });

export function watchStart(onChange: (paths: string[]) => void) {
  const channel = new Channel<string[]>();
  channel.onmessage = onChange;
  return invoke<void>("watch_start", { onChange: channel });
}
