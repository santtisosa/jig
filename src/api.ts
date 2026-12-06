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
  added: number | null;
  removed: number | null;
  is_staged: boolean;
  is_unstaged: boolean;
}

export interface Branch {
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface RepoChanges {
  root: string;
  branch: Branch;
  files: FileChange[];
}

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

/** Espejo de `profile.rs`. */
export interface Profile {
  name: string | null;
  email: string | null;
  claude_version: string | null;
  shell: string;
  home: string;
}

/** Espejo de `github.rs`. */
export interface ContributionDay {
  date: string;
  count: number;
  level: number;
}

export interface GithubSummary {
  login: string;
  name: string | null;
  avatar_url: string;
  url: string;
  total_contributions: number;
  weeks: ContributionDay[][];
  prs_opened_week: number;
  prs_merged_week: number;
  reviews_week: number;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  is_draft: boolean;
  review: string;
  checks: "passing" | "failing" | "pending" | "none";
}

/** Espejo de `search.rs`. */
export interface LineMatch {
  line: number;
  text: string;
  /** Unidades UTF-16 (como `String.slice`). */
  column: number;
  length: number;
}

export interface FileMatches {
  path: string;
  rel: string;
  matches: LineMatch[];
}

export interface SearchResult {
  files: FileMatches[];
  is_truncated: boolean;
}

export const searchText = (path: string, query: string, isCaseSensitive: boolean) =>
  invoke<SearchResult>("search_text", { path, query, isCaseSensitive });

/** Espejo de `git_ops.rs`. */
export interface BranchInfo {
  name: string;
  is_current: boolean;
  is_remote: boolean;
  relative_date: string;
  subject: string;
}

export interface Commit {
  sha: string;
  author: string;
  relative_date: string;
  subject: string;
}

export const gitStage = (repo: string, files: string[]) => invoke<void>("git_stage", { repo, files });
export const gitUnstage = (repo: string, files: string[]) => invoke<void>("git_unstage", { repo, files });
export const gitDiscard = (repo: string, files: string[]) => invoke<void>("git_discard", { repo, files });
export const gitCommit = (repo: string, message: string, amend = false, scope?: string) =>
  invoke<void>("git_commit", { repo, message, amend, scope: scope ?? null });
export const gitPush = (repo: string) => invoke<string>("git_push", { repo });
export const gitPull = (repo: string) => invoke<string>("git_pull", { repo });
export const gitBranches = (repo: string) => invoke<BranchInfo[]>("git_branches", { repo });
export const gitSwitch = (repo: string, branch: string, create: boolean) =>
  invoke<void>("git_switch", { repo, branch, create });
export const gitFileLog = (path: string) => invoke<Commit[]>("git_file_log", { path });
export const gitFileAt = (path: string, rev: string) => invoke<string>("git_file_at", { path, rev });
export const gitWorktreeAdd = (repo: string, branch: string) => invoke<string>("git_worktree_add", { repo, branch });
export const gitWorktreeRemove = (path: string) => invoke<void>("git_worktree_remove", { path });
export const aiCommitMessage = (repo: string) => invoke<string>("ai_commit_message", { repo });

/** Espejo de `claude_assets.rs`. */
export interface ClaudeCommand {
  name: string;
  description: string;
  argument_hint: string | null;
  source: string;
  path: string;
}

export const claudeCommands = (path: string) => invoke<ClaudeCommand[]>("claude_commands", { path });

/** Espejo de `sessions.rs`. */
export interface ClaudeSession {
  id: string;
  title: string;
  updated_ms: number;
  messages: number | null;
}

export const claudeSessions = (path: string) => invoke<ClaudeSession[]>("claude_sessions", { path });

/** Espejo de `tasks.rs`. */
export interface DetectedTask {
  label: string;
  command: string;
  cwd: string;
  kind: string;
}

export const projectStacks = (paths: string[]) =>
  invoke<Record<string, string | null>>("project_stacks", { paths });
export const detectTasks = (path: string) => invoke<DetectedTask[]>("detect_tasks", { path });

/** Espejo de `checkpoints.rs`. */
export interface Checkpoint {
  sha: string;
  created_ms: number;
  label: string;
  changed_files: number;
}

export const checkpointCreate = (repo: string, label: string) =>
  invoke<string | null>("checkpoint_create", { repo, label });
export const checkpointList = (repo: string, project: string) =>
  invoke<Checkpoint[]>("checkpoint_list", { repo, project });
export const checkpointRestore = (repo: string, project: string, sha: string) =>
  invoke<void>("checkpoint_restore", { repo, project, sha });

/** Espejo de `claude_memory.rs`. */
export interface MemoryFile {
  label: string;
  path: string;
  group: string;
  exists: boolean;
}

export const claudeMemory = (path: string) => invoke<MemoryFile[]>("claude_memory", { path });

export const githubSummary = (weekStart: string) => invoke<GithubSummary>("github_summary", { weekStart });
export const githubPr = (path: string) => invoke<PullRequest | null>("github_pr", { path });

export const loadConfig = () => invoke<Config>("load_config");
export const saveConfig = (config: Config) => invoke<Config>("save_config", { config });
export const configFilePath = () => invoke<string>("config_file_path");
export const getProfile = () => invoke<Profile>("get_profile");
export const gitStatus = (path: string) => invoke<RepoChanges[]>("git_status", { path });
export const gitHeadFile = (path: string) => invoke<string>("git_head_file", { path });
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
export const listFiles = (path: string) => invoke<string[]>("list_files", { path });
export const readFile = (path: string) => invoke<string>("read_file", { path });
export const writeFile = (path: string, text: string) => invoke<void>("write_file", { path, text });

export function watchStart(onChange: (paths: string[]) => void): Promise<void> {
  const channel = new Channel<string[]>();
  channel.onmessage = onChange;
  return invoke<void>("watch_start", { onChange: channel });
}

/** Mensaje legible de un error de `invoke` (los comandos devuelven `String`). */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Error inesperado";
}
