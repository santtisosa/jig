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
  /** Agente de la terminal principal; sin esto, Claude (ver `agentOf`). */
  agent?: string;
  extra_panes?: string[];
  /** Bot = trabajador; `path` es su carpeta en `~/.config/jig/bots/`. */
  bot?: boolean;
  /** Ícono del bot: clave de `BOT_ICONS` (src/bots/icons.tsx). */
  icon?: string;
  /** Cara del bot: lo que se eligió en Ajustes → Bots (ver `src/bots/avatars.ts`). */
  avatar?: Record<string, string>;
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
  /** Renombrado: la ruta que tenía en HEAD. */
  orig_path: string | null;
  /** Entre HEAD y el disco. */
  added: number | null;
  removed: number | null;
  /** Lo que entra en el próximo commit y lo que todavía no. */
  staged: LineCount;
  unstaged: LineCount;
  is_binary: boolean;
  is_staged: boolean;
  is_unstaged: boolean;
  /** Cambia cuando cambia el archivo en disco. */
  version: string;
}

export interface LineCount {
  added: number | null;
  removed: number | null;
}

export interface Branch {
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Sin upstream: `ahead` cuenta contra esta rama (`main`, `origin/main`); la rama nunca se subió. */
  ahead_base?: string | null;
  /** Sigue a una rama que ya no está en el remoto. */
  is_upstream_gone?: boolean;
}

export interface RepoChanges {
  root: string;
  branch: Branch;
  files: FileChange[];
  /** Git no pudo leer este repo. */
  error?: string | null;
}

/** Repo fuera de la carpeta del proyecto donde la conversación editó archivos. */
export interface FollowedRepo extends RepoChanges {
  /** Contiene a este proyecto o a otro de Jig: solo los archivos que tocó Claude, y solo para ver. */
  is_partial: boolean;
}

/** Lo commiteado en un repo durante el turno. */
export interface Committed {
  root: string;
  /** Contra esa versión se compara cada archivo. */
  base: string;
  files: { path: string; rel: string; status: string; added: number; removed: number }[];
}

export interface Followed {
  /** Hay una conversación abierta para leer; si no, no se sabe si Claude edita en otro lado. */
  is_known: boolean;
  repos: FollowedRepo[];
  committed: Committed[];
  /** Editados fuera de cualquier repo. */
  without_git: string[];
  /** Repos donde editó y que Jig no mira: puede haber cambios que no se ven. */
  skipped: string[];
  fingerprint: string;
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
export const aiCommitMessage = (repo: string, scope?: string) =>
  invoke<string>("ai_commit_message", { repo, scope: scope ?? null });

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
  /** Mensajes que escribiste vos. */
  prompts: number;
}

export const claudeSessions = (path: string) => invoke<ClaudeSession[]>("claude_sessions", { path });
export const claudeChats = (path: string, minPrompts: number) =>
  invoke<ClaudeSession[]>("claude_chats", { path, minPrompts });

/** Espejo de `tasks.rs`. */
export interface DetectedTask {
  label: string;
  command: string;
  cwd: string;
  kind: string;
}

export const detectTasks = (path: string) => invoke<DetectedTask[]>("detect_tasks", { path });

/** Espejo de `checkpoints.rs`. */
export interface Checkpoint {
  sha: string;
  created_ms: number;
  label: string;
  changed_files: number;
}

export const checkpointCreate = (repo: string, project: string, label: string) =>
  invoke<string | null>("checkpoint_create", { repo, project, label });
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
  bytes: number;
}

export const claudeMemory = (path: string) => invoke<MemoryFile[]>("claude_memory", { path });

export const githubSummary = (weekStart: string) => invoke<GithubSummary>("github_summary", { weekStart });
export const githubPr = (path: string) => invoke<PullRequest | null>("github_pr", { path });

export const loadConfig = () => invoke<Config>("load_config");
export const saveConfig = (config: Config) => invoke<Config>("save_config", { config });
export const configFilePath = () => invoke<string>("config_file_path");

/** Espejo de `bots.rs`: rol y plugins activos del bot, más todos los instalados. */
export interface BotFiles {
  role: string;
  plugins: string[];
  installed: string[];
}
/** `name` null = bot nuevo: solo trae los plugins instalados. */
export const loadBot = (name: string | null) => invoke<BotFiles>("bot_load", { name });
/**
 * Devuelve la ruta de la carpeta del bot.
 * `isNew`: falla si ya hay una carpeta con ese nombre (de un bot quitado), en vez de pisarla.
 */
export const saveBot = (name: string, role: string, plugins: string[], isNew: boolean) =>
  invoke<string>("bot_save", { name, role, plugins, isNew });
/** Deja que el bot edite `dir` (la carpeta del proyecto que le pidió trabajo). */
export const botGrantDir = (name: string, dir: string) => invoke<void>("bot_grant_dir", { name, dir });
/** Copia rol, plugins y MCP a un bot nuevo con el primer nombre libre (ni en `taken` ni como carpeta). */
export const duplicateBotFiles = (from: string, taken: string[]) =>
  invoke<{ name: string; path: string }>("bot_duplicate", { from, taken });
/** Quiénes pueden recibir pedidos de `jig-send`: [nombre, carpeta]. */
export const bridgeRoster = (entries: Array<[string, string]>) => invoke<void>("bridge_roster", { entries });
/** Hooks de Jig en el settings.json de Claude (global_hooks.rs): avisos de los Claude que restaura herdr. */
export const globalHooksStatus = () => invoke<boolean>("global_hooks_status");
export const globalHooksInstall = () => invoke<void>("global_hooks_install");
export const globalHooksUninstall = () => invoke<void>("global_hooks_uninstall");
/** Corta todo lo que corre en herdr (sesión `jig`). Sin herdr instalado no hace nada. */
export const herdrStopAll = () => invoke<void>("herdr_stop_all");
/** Lo que herdr lee en la pantalla de un Claude. `done`: terminó y nadie lo miró en herdr. */
export type HerdrStatus = "idle" | "working" | "blocked" | "done";
/** `seq` sube con cada cambio de estado: delata un turno que empezó y terminó entre dos consultas. */
export interface HerdrClaude {
  status: HerdrStatus;
  seq: number;
  /** Qué agente es: `claude` o `codex`. */
  agent?: string;
}
/** La conversación abierta en una terminal y tu último pedido en ella. */
export interface AgentConversation {
  id: string;
  last_prompt: string | null;
}
/** `key`: identidad de la terminal (`terminalKey`). `null` = todavía no hay ninguna conversación. */
export const agentConversation = (path: string, key: string, isCodex: boolean, useHerdr: boolean) =>
  invoke<AgentConversation | null>("agent_conversation", { path, key, isCodex, useHerdr });
export const agentConversationExists = (path: string, id: string, isCodex: boolean) =>
  invoke<boolean>("agent_conversation_exists", { path, id, isCodex });
export const codexInstalled = () => invoke<boolean>("codex_installed");
/** ¿Hay una cuenta iniciada en el CLI? (`codex login status`) */
export const codexLoggedIn = () => invoke<boolean>("codex_logged_in");
/** Estado del agente en la terminal principal de cada proyecto, por ruta. Sin entrada = herdr no sabe. */
export const herdrStatuses = () => invoke<Record<string, HerdrClaude>>("herdr_statuses");
/** Último estado guardado de una terminal de herdr (al reabrir Jig, para no esperar al próximo hook). */
export const bridgeReplay = (pty: number) => invoke<import("./agent").BridgeMsg[]>("bridge_replay", { pty });
/** Cierra en herdr las terminales cuyo key ya no está en `keep`; devuelve cuántas cerró. */
export const herdrPrune = (keep: string[]) => invoke<number>("herdr_prune", { keep });
export const getProfile = () => invoke<Profile>("get_profile");

/** Cuenta de Claude extra (Principal es `active: null`, la de `~/.claude`). */
export interface AccountInfo {
  name: string;
  slug: string;
  /** null hasta el primer /login en esa cuenta. */
  email: string | null;
}
export interface AccountsState {
  active: string | null;
  principal_email: string | null;
  accounts: AccountInfo[];
  /** Elementos compartidos que dejaron de ser symlink en la cuenta activada. */
  diverged: string[];
}
export const listAccounts = () => invoke<AccountsState>("accounts_list");
export const addAccount = (name: string) => invoke<AccountsState>("accounts_add", { name });
export const setActiveAccount = (slug: string | null) => invoke<AccountsState>("accounts_set_active", { slug });
export const gitStatus = (path: string) => invoke<RepoChanges[]>("git_status", { path });
/** Dónde edita Claude fuera del proyecto. Con `seen` (el último `fingerprint`), `null` si no hay novedades. */
export const gitFollowed = (path: string, seen: string | null) => invoke<Followed | null>("git_followed", { path, seen });
export const gitHeadFile = (path: string) => invoke<string>("git_head_file", { path });
/** El archivo como está en stage. */
export const gitIndexFile = (path: string) => invoke<string>("git_index_file", { path });
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
export const listFiles = (path: string) => invoke<string[]>("list_files", { path });
export const readFile = (path: string) => invoke<string>("read_file", { path });
export const writeFile = (path: string, text: string) => invoke<void>("write_file", { path, text });
export const createPath = (path: string, isDir: boolean) => invoke<void>("create_path", { path, isDir });
export const renamePath = (from: string, to: string) => invoke<void>("rename_path", { from, to });
export const trashPath = (path: string) => invoke<void>("trash_path", { path });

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

/** Mensajes de los hooks y el statusLine de Claude (ver claude_bridge.rs). */
export function claudeBridgeStart(onMsg: (msg: import("./agent").BridgeMsg) => void): Promise<void> {
  const channel = new Channel<import("./agent").BridgeMsg>();
  channel.onmessage = onMsg;
  return invoke<void>("claude_bridge_start", { onMsg: channel });
}

// ── Puertos (dev servers) ────────────────────────────────────────────────────
export interface ListeningPort {
  port: number;
  pid: number;
  command: string;
  cwd: string | null;
}
export const listeningPorts = () => invoke<ListeningPort[]>("listening_ports");
export const killPort = (pid: number, port: number) => invoke<void>("kill_port", { pid, port });

// ── CI (GitHub Actions) ──────────────────────────────────────────────────────
export interface CiRun {
  databaseId: number;
  workflowName: string;
  displayTitle: string;
  status: string;
  conclusion: string;
  headSha: string;
  url: string;
  createdAt: string;
  event: string;
}
export interface Container {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  compose_dir: string | null;
  compose_service: string | null;
}
export interface OtelSummary {
  port: number | null;
  events: number;
  since_ms: number;
  by_skill: Array<{ name: string; cost_usd: number; requests: number }>;
  by_agent: Array<{ name: string; cost_usd: number; requests: number }>;
  by_mcp: Array<{ name: string; cost_usd: number; requests: number }>;
  by_model: Array<{ name: string; cost_usd: number; requests: number }>;
  tools: Array<{ name: string; count: number; failures: number; total_ms: number; max_ms: number }>;
}
export const portScreenshot = (project: string, port: number) => invoke<string>("port_screenshot", { project, port });
export const otelSummary = () => invoke<OtelSummary>("otel_summary");
export interface Tunnel {
  port: number;
  url: string;
}
export const tunnelStart = (port: number) => invoke<Tunnel>("tunnel_start", { port });
export const tunnelStop = (port: number) => invoke<void>("tunnel_stop", { port });
export const tunnelList = () => invoke<Tunnel[]>("tunnel_list");
export const dockerContainers = () => invoke<Container[]>("docker_containers");
export const dockerAction = (id: string, action: "start" | "stop" | "restart") => invoke<void>("docker_action", { id, action });
export const dockerLogs = (id: string) => invoke<string>("docker_logs", { id });
export const ciRuns = (repo: string, branch: string) => invoke<CiRun[]>("ci_runs", { repo, branch });
export const ciFailedLog = (repo: string, runId: number) => invoke<string>("ci_failed_log", { repo, runId });
export const ciRerunFailed = (repo: string, runId: number) => invoke<void>("ci_rerun_failed", { repo, runId });

// ── Issues ───────────────────────────────────────────────────────────────────
export interface Issue {
  number: number;
  title: string;
  url: string;
  body: string;
  labels: Array<{ name: string; color: string }>;
  updatedAt: string;
}
export const githubIssues = (repo: string, mine: boolean) => invoke<Issue[]>("github_issues", { repo, mine });

// ── Dependencias ─────────────────────────────────────────────────────────────
export type Bump = "major" | "minor" | "patch" | "other";
export interface DepGroup {
  dir: string;
  path: string;
  ecosystem: string;
  packages: Array<{ name: string; current: string; latest: string; bump: Bump }>;
  error: string | null;
}
export const depsOutdated = (path: string) => invoke<DepGroup[]>("deps_outdated", { path });
export const depsAudit = (path: string, ecosystem: string) => invoke<string>("deps_audit", { path, ecosystem });

// ── Cloud Run ────────────────────────────────────────────────────────────────
export interface DeployTarget {
  source: string;
  service: string;
  region: string;
  project: string | null;
}
export interface ServiceStatus {
  url: string | null;
  is_ready: boolean;
  message: string | null;
  revision: string | null;
  is_rolling_out: boolean;
  updated_at: string | null;
}
export const cloudrunTargets = (path: string) => invoke<DeployTarget[]>("cloudrun_targets", { path });
export const cloudrunStatus = (service: string, region: string, project: string) =>
  invoke<ServiceStatus>("cloudrun_status", { service, region, project });
export const cloudrunLogs = (service: string, region: string, project: string) =>
  invoke<string>("cloudrun_logs", { service, region, project });
export const gcloudProjects = () => invoke<string[]>("gcloud_projects");

// ── MCP ──────────────────────────────────────────────────────────────────────
export type McpScope = "local" | "project" | "user";
export interface McpServer {
  name: string;
  scope: McpScope;
  transport: string;
  target: string;
}
export interface McpHealth {
  name: string;
  target: string;
  status: "connected" | "auth" | "failed" | "other";
  detail: string;
}
export const mcpServers = (path: string) => invoke<McpServer[]>("mcp_servers", { path });
export const mcpHealth = (path: string) => invoke<McpHealth[]>("mcp_health", { path });
export const mcpRemove = (path: string, name: string, scope: McpScope) => invoke<void>("mcp_remove", { path, name, scope });
export const mcpAdd = (path: string, name: string, scope: McpScope, transport: string, target: string) =>
  invoke<void>("mcp_add", { path, name, scope, transport, target });

// ── Uso de Claude (claude_stats.rs) ─────────────────────────────────────────
export interface TokenTotals {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  messages: number;
}
export interface ClaudeStats {
  account: {
    name: string | null;
    email: string | null;
    organization: string | null;
    plan: string | null;
    rate_tier: string | null;
    member_since: string | null;
    startups: number | null;
  };
  version: string | null;
  total: TokenTotals;
  /** Clave: hora UTC `2026-12-05T22`. */
  hours: Record<string, TokenTotals>;
  models: Record<string, TokenTotals>;
  projects: Array<{ cwd: string; tokens: TokenTotals; sessions: number; last: string | null }>;
  skills_used: Record<string, number>;
  agents_used: Record<string, number>;
  tools_used: Record<string, number>;
  sessions: number;
  subagent_runs: number;
  first: string | null;
  installed: Array<{ name: string; source: string; description: string }>;
  plugins: string[];
  scanned: number;
}
export function claudeStats(onProgress: (done: number, total: number) => void): Promise<ClaudeStats> {
  const channel = new Channel<{ done: number; total: number }>();
  channel.onmessage = (p) => onProgress(p.done, p.total);
  return invoke<ClaudeStats>("claude_stats", { onProgress: channel });
}

// ── Sesiones de Claude en segundo plano (claude agents --json) ───────────────
export interface BackgroundAgent {
  id: string;
  name: string | null;
  cwd: string | null;
  kind: string | null;
  state: string | null;
  started_ms: number | null;
  session_id: string | null;
}
export const claudeAgents = () => invoke<BackgroundAgent[]>("claude_agents");

// ── Harness (harness.rs) ─────────────────────────────────────────────────────
export type RunStatus = "queued" | "running" | "review" | "done" | "failed" | "stopped";
export interface HarnessRun {
  id: string;
  title: string;
  prompt: string;
  project_name: string;
  project_path: string;
  repo_root: string;
  cwd: string;
  worktree: string | null;
  branch: string | null;
  model: string;
  mode: "edit" | "plan";
  budget_usd: number;
  max_turns: number;
  use_user_settings: boolean;
  status: RunStatus;
  created_ms: number;
  started_ms: number | null;
  finished_ms: number | null;
  session_id: string;
  cost_usd: number;
  turns: number;
  activity: [string, string] | null;
  summary: string | null;
  error: string | null;
  diff_stat: string | null;
  events: Array<{ ts: number; kind: "tool" | "text" | "error" | "user" | "result" | "info"; text: string }>;
  /** Cierre con forma fija (--json-schema); null en tareas viejas o si no lo devolvió. */
  closing?: { summary: string; risks: string[]; tests: string; next_steps: string[] } | null;
  /** Una fila por corrida: la primera y cada "Seguir". */
  attempts?: Array<{ started_ms: number; finished_ms: number; cost_usd: number; ok: boolean; line: string }>;
  /** PR abierto desde «Abrir PR». */
  pr_url?: string | null;
  /** Revisión automática: id de la tarea que revisa. */
  review_of?: string | null;
}
export interface RunSpec {
  title: string;
  prompt: string;
  project_name: string;
  project_path: string;
  repo_root: string;
  model: string;
  mode: "edit" | "plan";
  budget_usd: number;
  max_turns: number;
  use_user_settings: boolean;
}
export function harnessWatch(onUpdate: (run: HarnessRun) => void): Promise<HarnessRun[]> {
  const channel = new Channel<HarnessRun>();
  channel.onmessage = onUpdate;
  return invoke<HarnessRun[]>("harness_watch", { onUpdate: channel });
}
export const harnessStart = (spec: RunSpec) => invoke<HarnessRun>("harness_start", { spec });
export const harnessStop = (id: string) => invoke<void>("harness_stop", { id });
export const harnessFollowup = (id: string, prompt: string) => invoke<void>("harness_followup", { id, prompt });
export const harnessDone = (id: string) => invoke<void>("harness_done", { id });
export const harnessDiscard = (id: string, force = false) => invoke<void>("harness_discard", { id, force });
/** Commitea lo que dejó el agente en su rama; false si no había nada. */
export const harnessCommit = (id: string) => invoke<boolean>("harness_commit", { id });
/** Commitea y mergea la rama de la tarea en tu rama actual; devuelve el nombre de tu rama. */
export const harnessMerge = (id: string) => invoke<string>("harness_merge", { id });
/** Commitea, sube la rama y abre un PR con gh; devuelve la URL. */
export const harnessOpenPr = (id: string) => invoke<string>("harness_open_pr", { id });
/** Lanza un revisor de solo lectura sobre la rama de la tarea; devuelve la tarea nueva. */
export const harnessReview = (id: string) => invoke<HarnessRun>("harness_review", { id });
/** Estado del PR de la tarea en GitHub; null si no hay PR o falta gh. */
export const harnessPrState = (id: string) => invoke<PullRequest["state"] | null>("harness_pr_state", { id });

// ── Último turno (checkpoints.rs) ───────────────────────────────────────────
export interface TurnFile {
  path: string;
  rel: string;
  status: string;
  added: number;
  removed: number;
}
export interface TurnDiff {
  sha: string;
  label: string;
  created_ms: number;
  files: TurnFile[];
}
export const checkpointTurn = (repo: string, project: string) =>
  invoke<TurnDiff | null>("checkpoint_turn", { repo, project });

/** Navegadores instalados para abrir links (Ajustes → Terminal). */
export const installedBrowsers = () => invoke<string[]>("installed_browsers");
