/**
 * Backend simulado para abrir la UI en un navegador (`npm run dev`) y sacarle
 * capturas. Solo se carga en desarrollo y fuera de Tauri (ver main.tsx).
 * Los datos son inventados.
 */
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";

import type { AccountsState, Config, DirEntry, FileChange, Followed, HerdrClaude, RepoChanges } from "../api";

const HOME = "/Users/demo";
const ROOT = `${HOME}/code`;

const CONFIG: Config = {
  groups: [
    { name: "Studio", color: "yellow" },
    { name: "Platform", color: "blue" },
  ],
  projects: [
    { name: "Atlas", group: "Studio", path: `${ROOT}/atlas`, color: "violet" },
    {
      name: "Atlas Factory",
      group: "Studio",
      path: `${ROOT}/atlas-factory`,
      color: "red",
      extra_panes: ["./factory web --open & ./factory run"],
    },
    { name: "Marketing", group: "Studio", path: `${ROOT}/marketing`, color: "magenta" },
    { name: "Nimbus API", group: "Platform", path: `${ROOT}/nimbus`, color: "blue" },
    { name: "Nimbus App", group: "Platform", path: `${ROOT}/nimbus-app`, color: "cyan" },
    // Peor caso de la fila: nombre largo + rama larga + cambios + PR + puerto + tiempo.
    { name: "Nimbus Design System", group: "Platform", path: `${ROOT}/nimbus-design`, color: "orange" },
    { name: "Notes", path: `${ROOT}/notes`, color: "white" },
    { name: "Revisor", path: `${HOME}/.config/jig/bots/Revisor`, bot: true, icon: "scan-search" },
    { name: "Builder", path: `${HOME}/.config/jig/bots/Builder`, bot: true },
    { name: "Marketer", path: `${HOME}/.config/jig/bots/Marketer`, bot: true },
  ],
};

/** Árbol: carpeta → hijos [nombre, esCarpeta]. Las rutas sin entrada son carpetas vacías. */
/** PTYs sin comando de arranque: en primer plano corre el shell. */
const shells = new Set<number>();
/** Carpetas con Codex en la terminal principal → cuándo se abrió. */
const codexSince = new Map<string, number>();
/** Terminales de Codex. */
const codexPtys = new Set<number>();

const TREE: Record<string, Array<[string, boolean]>> = {
  [`${ROOT}/atlas`]: [
    ["docs", true],
    ["src", true],
    [".env.example", false],
    ["package.json", false],
    ["README.md", false],
    ["tsconfig.json", false],
  ],
  [`${ROOT}/atlas/src`]: [
    ["components", true],
    ["lib", true],
    ["App.tsx", false],
    ["main.tsx", false],
    ["styles.css", false],
  ],
  [`${ROOT}/atlas/src/components`]: [
    ["Button.tsx", false],
    ["Sidebar.tsx", false],
    ["Table.tsx", false],
  ],
  [`${ROOT}/atlas/src/lib`]: [
    ["api.ts", false],
    ["format.test.ts", false],
    ["format.ts", false],
  ],
  [`${ROOT}/atlas/docs`]: [
    ["architecture.md", false],
    ["logo.svg", false],
  ],
};

const FILES: Record<string, string> = {
  [`${ROOT}/atlas/src/lib/format.ts`]: [
    'export function money(value: number, currency = "UYU"): string {',
    '  return new Intl.NumberFormat("es-UY", {',
    '    style: "currency",',
    "    currency,",
    "    maximumFractionDigits: 0,",
    "  }).format(value);",
    "}",
    "",
    "export function percent(value: number): string {",
    "  return `${Math.round(value * 100)}%`;",
    "}",
    "",
  ].join("\n"),
  [`${ROOT}/atlas/src/App.tsx`]: [
    'import { Sidebar } from "./components/Sidebar";',
    'import { Table } from "./components/Table";',
    "",
    "export function App() {",
    "  return (",
    '    <main className="app">',
    "      <Sidebar />",
    "      <Table rows={[]} />",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n"),
};

const HEAD: Record<string, string> = {
  [`${ROOT}/atlas/src/lib/format.ts`]: [
    "export function money(value: number): string {",
    '  return "$" + value.toFixed(2);',
    "}",
    "",
  ].join("\n"),
  [`${ROOT}/atlas/src/App.tsx`]: FILES[`${ROOT}/atlas/src/App.tsx`].replace("      <Table rows={[]} />\n", ""),
};

/** Un cambio de mentira, con los campos que `git.rs` calcula del resto. */
function fakeChange(root: string, rel: string, status: string, added: number | null, removed: number | null, isStaged = false): FileChange {
  const none = { added: null, removed: null };
  const path = `${root}/${rel}`;
  return {
    path,
    rel,
    status,
    added,
    removed,
    orig_path: null,
    staged: isStaged ? { added, removed } : none,
    unstaged: isStaged ? none : { added, removed },
    is_binary: added === null,
    is_staged: isStaged,
    is_unstaged: !isStaged,
    version: String((FILES[path] ?? "").length),
  };
}

function changesFor(path: string): RepoChanges[] {
  if (path === `${ROOT}/notes`) return [];
  const branch = { head: "main", upstream: "origin/main", ahead: 0, behind: 0 };
  if (path === `${ROOT}/nimbus-design`) {
    const files = Array.from({ length: 128 }, (_, i) => fakeChange(path, `icons/${i}.svg`, "M", 1, 1));
    return [{ root: path, branch: { ...branch, head: "feat/rediseno-completo-de-botones" }, files }];
  }
  if (path !== `${ROOT}/atlas`) return [{ root: path, branch, files: [] }];
  const f = (rel: string, status: string, added: number | null, removed: number | null, isStaged = false) =>
    fakeChange(path, rel, status, added, removed, isStaged);
  return [
    {
      root: path,
      branch: { head: "feat/precios-en-pesos", upstream: "origin/feat/precios-en-pesos", ahead: 3, behind: 1 },
      files: [
        f("src/lib/format.ts", "M", 9, 2),
        f("src/App.tsx", "M", 1, 0, true),
        f("src/components/Table.tsx", "?", 64, 0),
        f("docs/logo.svg", "A", null, null),
        f("src/styles.css", "D", 0, 31),
      ],
    },
  ];
}

/** Atlas trabaja en un worktree de afuera; notes (sin git), en ninguno que se conozca. */
function followedFor(path: string): Followed {
  const nothing: Followed = { is_known: path !== `${ROOT}/notes`, repos: [], committed: [], without_git: [], skipped: [], fingerprint: path };
  if (path !== `${ROOT}/atlas`) return nothing;
  const root = `${ROOT}/worktrees/atlas-pagos`;
  const branch = { head: "feat/pagos", upstream: null, ahead: 2, behind: 0 };
  const files = [fakeChange(root, "src/pagos/cuotas.ts", "M", 28, 9), fakeChange(root, "src/pagos/cuotas.test.ts", "?", 41, 0)];
  const done = { path: `${root}/src/pagos/api.ts`, rel: "src/pagos/api.ts", status: "M", added: 15, removed: 3 };
  return {
    ...nothing,
    repos: [{ root, branch, files, is_partial: false }],
    committed: [{ root, base: "b".repeat(40), files: [done] }],
    without_git: [`${HOME}/borradores/ideas.md`],
  };
}

const BANNER = [
  "\x1b[38;2;180;161;252m✻\x1b[0m \x1b[1mWelcome to Claude Code\x1b[0m",
  "",
  "  \x1b[2m/help for help, /status for your current setup\x1b[0m",
  "",
  "  \x1b[2mcwd:\x1b[0m CWD",
  "",
  "\x1b[38;2;180;161;252m●\x1b[0m Listo. Cambié \x1b[1mformat.ts\x1b[0m para mostrar precios en pesos uruguayos",
  "  y agregué el componente \x1b[1mTable\x1b[0m. Faltan los tests de \x1b[36mpercent()\x1b[0m.",
  "",
  "\x1b[2m> \x1b[0m",
].join("\r\n");

/** `?dialog`: Notes arranca con el menú de cuenta de Claude (prueba del estado "esperando tu respuesta"). */
const ACCOUNT_DIALOG = [
  "\x1b[1mClaude Code\x1b[0m v2.1.337",
  "",
  "─".repeat(60),
  "\x1b[33mThis session belongs to another account\x1b[0m",
  "",
  "Started as    alex@studio.dev (Studio)",
  "Logged in as  alex@example.com",
  "",
  "\x1b[36m❯ Exit Claude Code\x1b[0m",
  "  Change login",
  "",
  "\x1b[2mEnter to confirm · Esc to exit\x1b[0m",
].join("\r\n");

let nextPty = 1;
const DELETED: Record<string, true> = {};

declare global {
  interface Window {
    /** Solo dev: simula que alguien (Claude) escribió un archivo y avisa al watcher. */
    __jigWriteFile?: (path: string, text: string | null) => void;
    /** Simula un mensaje del puente con Claude (hooks / statusLine). */
    __jigBridge?: (msg: unknown) => void;
  }
}

/** Calendario inventado: 53 semanas que terminan hoy, con un patrón determinístico. */
function mockCalendar() {
  const today = new Date();
  const start = new Date(today);
  start.setDate(today.getDate() - today.getDay() - 52 * 7);
  const weeks = [];
  for (let w = 0; w < 53; w++) {
    const days = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start);
      date.setDate(start.getDate() + w * 7 + d);
      if (date > today) break;
      const count = (w * 7 + d) % 11 === 0 || d === 0 ? 0 : ((w * 13 + d * 7) % 23) + (w > 30 ? 8 : 0);
      const level = count === 0 ? 0 : Math.min(4, Math.ceil(count / 8));
      days.push({ date: date.toISOString().slice(0, 10), count, level });
    }
    weeks.push(days);
  }
  return weeks;
}

function listFilesUnder(root: string): string[] {
  return Object.entries(TREE)
    .flatMap(([dir, kids]) => kids.filter(([, isDir]) => !isDir).map(([name]) => `${dir}/${name}`))
    .filter((p) => p.startsWith(`${root}/`))
    .map((p) => p.slice(root.length + 1));
}

let harnessChannel: Channel<unknown> | null = null;
let mockGlobalHooks = false;

/** Un proyecto por estado; Nimbus API alterna para ver terminar un turno. Notes no figura: "Sin señal". */
function herdrStatusesNow(): Record<string, HerdrClaude> {
  const turn = Math.floor(Date.now() / 10_000);
  const codex = [...codexSince].filter(([, since]) => Date.now() - since > 2_500);
  return {
    ...Object.fromEntries(Object.entries(claudeStatuses(turn)).map(([path, seen]) => [path, { ...seen, agent: "claude" }])),
    ...Object.fromEntries(codex.map(([path]) => [path, { agent: "codex", status: "idle", seq: 1 }])),
  };
}
function claudeStatuses(turn: number): Record<string, HerdrClaude> {
  return {
    [`${ROOT}/atlas`]: { status: "idle", seq: 1 },
    [`${ROOT}/marketing`]: { status: "working", seq: 2 },
    [`${ROOT}/nimbus`]: { status: turn % 2 === 0 ? "working" : "idle", seq: turn },
    [`${ROOT}/nimbus-app`]: { status: "blocked", seq: 3 },
    [`${ROOT}/nimbus-design`]: { status: "done", seq: 4 },
  };
}
let mockAccounts: AccountsState = {
  active: null,
  principal_email: "alex@example.com",
  accounts: [{ name: "Trabajo", slug: "trabajo", email: "alex@empresa.com" }],
  diverged: [],
};
const HARNESS_RUNS: Array<Record<string, unknown>> = [
  {
    id: "a1", title: "Tests para el formato de precios", prompt: "Escribí tests…", project_name: "Atlas", project_path: `${ROOT}/atlas`,
    repo_root: `${ROOT}/atlas`, cwd: `${HOME}/.jig-worktrees/atlas/jig-tests-a1`, worktree: `${HOME}/.jig-worktrees/atlas/jig-tests-a1`,
    branch: "jig/tests-para-el-formato-a1", model: "sonnet", mode: "edit", budget_usd: 2, max_turns: 40, use_user_settings: false,
    status: "review", created_ms: Date.now() - 3_600_000, started_ms: Date.now() - 3_600_000, finished_ms: Date.now() - 3_300_000,
    session_id: "s-a1", cost_usd: 0.42, turns: 11, activity: null,
    summary: "Agregué 9 tests en src/lib/format.test.ts (pesos, dólares, redondeo, negativos). Encontré un bug: percent(0.333) devolvía 33%; lo dejé marcado sin arreglar. npm test: 57 pasan.",
    error: null, diff_stat: "+84 −0 · 1 archivo",
    closing: {
      summary: "Agregué 9 tests en src/lib/format.test.ts (pesos, dólares, redondeo, negativos). Encontré un bug: percent(0.333) devolvía 33%; lo dejé marcado sin arreglar.",
      risks: ["percent() redondea hacia abajo: puede afectar reportes"],
      tests: "npm test: 57 pasan",
      next_steps: ["Decidir si percent() redondea o trunca", "Arreglarlo en un PR aparte"],
    },
    attempts: [
      { started_ms: Date.now() - 900_000, finished_ms: Date.now() - 640_000, cost_usd: 0.3, ok: false, line: "Llegó al tope de 30 turnos." },
      { started_ms: Date.now() - 420_000, finished_ms: Date.now() - 300_000, cost_usd: 0.12, ok: true, line: "Agregué 9 tests en src/lib/format.test.ts" },
    ],
    events: [
      { ts: 1, kind: "user", text: "Escribí tests para el formato de precios" },
      { ts: 2, kind: "tool", text: "Read · src/lib/format.ts" },
      { ts: 3, kind: "text", text: "Voy a cubrir pesos, dólares y redondeo." },
      { ts: 4, kind: "tool", text: "Write · src/lib/format.test.ts" },
      { ts: 5, kind: "tool", text: "Bash · npm test -- format" },
      { ts: 6, kind: "result", text: "Terminó" },
    ],
  },
  {
    id: "b2", title: "Revisión de los cambios", prompt: "Revisá…", project_name: "Nimbus API", project_path: `${ROOT}/nimbus`,
    repo_root: `${ROOT}/nimbus`, cwd: `${ROOT}/nimbus`, worktree: null, branch: null, model: "opus", mode: "plan", budget_usd: 2,
    max_turns: 40, use_user_settings: false, status: "failed", created_ms: Date.now() - 7_200_000, started_ms: Date.now() - 7_200_000,
    finished_ms: Date.now() - 7_000_000, session_id: "s-b2", cost_usd: 2.0, turns: 22, activity: null, summary: null,
    error: "Llegó al presupuesto de US$ 2,00.", diff_stat: null, events: [{ ts: 1, kind: "user", text: "Revisá los cambios" }],
  },
  {
    id: "r4", title: "Revisión: Tests para el formato de precios", prompt: "Revisá…", project_name: "Atlas", project_path: `${ROOT}/atlas`,
    repo_root: `${HOME}/.jig-worktrees/atlas/jig-tests-a1`, cwd: `${HOME}/.jig-worktrees/atlas/jig-tests-a1`, worktree: null, branch: null,
    model: "sonnet", mode: "plan", budget_usd: 1, max_turns: 30, use_user_settings: false, status: "review", review_of: "a1",
    created_ms: Date.now() - 1_200_000, started_ms: Date.now() - 1_200_000, finished_ms: Date.now() - 1_000_000,
    session_id: "s-r4", cost_usd: 0.18, turns: 7, activity: null,
    summary: "Los tests cubren bien los casos felices; hay dos problemas reales y uno menor.",
    error: null, diff_stat: null,
    closing: {
      summary: "Los tests cubren bien los casos felices; hay dos problemas reales y uno menor.",
      risks: [
        "P3 src/lib/format.test.ts:12 — nombres de test en inglés y español mezclados — unificar en español",
        "P1 src/lib/format.ts:41 — percent(0.333) da 33% y debería ser 33,3% — usar toFixed(1)",
        "P2 src/lib/format.test.ts:30 — falta el caso de números negativos en dólares — agregar un test",
      ],
      tests: "No corrí nada (solo lectura).",
      next_steps: [],
    },
    events: [{ ts: 1, kind: "user", text: "Revisá los cambios de esta rama" }],
  },
  {
    id: "c3", title: "Limpiar lint", prompt: "Lint", project_name: "Marketing", project_path: `${ROOT}/marketing`, repo_root: `${ROOT}/marketing`,
    cwd: "", worktree: "x", branch: "jig/limpiar-lint-c3", model: "haiku", mode: "edit", budget_usd: 0.5, max_turns: 40,
    use_user_settings: false, status: "done", created_ms: Date.now() - 90_000_000, started_ms: Date.now() - 90_000_000,
    finished_ms: Date.now() - 89_000_000, session_id: "s-c3", cost_usd: 0.08, turns: 5, activity: null, summary: "Sin errores de lint.",
    error: null, diff_stat: "+3 −5 · 2 archivos", events: [], pr_url: "https://github.com/demo/marketing/pull/12",
  },
];

/** Hace cuánto terminó Claude en cada proyecto: sin esto la barra nunca muestra filas llenas. */
function seedLastTurns(): void {
  const ago = (min: number) => Date.now() - min * 60_000;
  void import("../agent").then(({ useAgent }) =>
    useAgent.setState({
      lastTurnEnd: {
        Atlas: ago(4), "Atlas Factory": ago(300), Marketing: ago(1500), "Nimbus App": ago(120), "Nimbus Design System": ago(59), Revisor: ago(12),
      },
    }),
  );
}

export function installMockBackend(): void {
  seedLastTurns();
  mockIPC(async (cmd, payload) => {
    const args = (payload ?? {}) as Record<string, unknown>;
    const path = args.path as string;
    switch (cmd) {
      case "load_config":
        // ?slowboot: deja ver la pantalla de arranque (logo + textura) unos segundos.
        if (location.search.includes("slowboot")) await new Promise((r) => setTimeout(r, 4000));
        return CONFIG;
      case "save_config":
        return args.config;
      case "config_file_path":
        return `${HOME}/.config/jig/proyectos.toml`;
      case "accounts_list":
        return mockAccounts;
      case "accounts_add": {
        const name = String(args.name ?? "").trim();
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        if (!slug) throw new Error("el nombre necesita al menos una letra o número");
        mockAccounts = { ...mockAccounts, accounts: [...mockAccounts.accounts, { name, slug, email: null }] };
        return mockAccounts;
      }
      case "accounts_set_active":
        mockAccounts = { ...mockAccounts, active: (args.slug as string | null) ?? null };
        return mockAccounts;
      case "clipboard_file_paths":
        return [];
      case "bot_load":
        return {
          role: args.name ? "Sos el revisor de código del equipo." : "",
          plugins: args.name ? ["caveman@caveman"] : [],
          installed: ["caveman@caveman", "ponytail@ponytail", "superpowers@claude-plugins-official"],
        };
      case "bot_save":
        return `${HOME}/.config/jig/bots/${String(args.name)}`;
      case "bot_duplicate": {
        const name = `${String(args.from)} 2`;
        return { name, path: `${HOME}/.config/jig/bots/${name}` };
      }
      case "get_profile":
        return {
          name: "Alex Rivera",
          email: "alex@example.com",
          claude_version: "2.4.1 (Claude Code)",
          shell: "/bin/zsh",
          home: HOME,
        };
      case "git_status":
        return changesFor(path);
      case "git_followed":
        return args.seen === path ? null : followedFor(path);
      case "git_index_file":
        return FILES[path] ?? "";
      case "git_head_file":
        return HEAD[path] ?? "";
      case "list_dir": {
        const entries: DirEntry[] = (TREE[path] ?? []).map(([name, isDir]) => ({
          name,
          path: `${path}/${name}`,
          is_dir: isDir,
        }));
        return entries;
      }
      case "list_files":
        return listFilesUnder(path);
      case "read_file":
        if (path.endsWith("/deleted.ts") || (path in DELETED)) throw new Error("no pude leer: No such file");
        return FILES[path] ?? `// ${path}\n`;
      case "write_file":
        FILES[path] = args.text as string;
        return null;
      case "create_path":
      case "rename_path":
      case "trash_path": {
        const from = (args.from ?? path) as string;
        const [dir, name] = [from.slice(0, from.lastIndexOf("/")), from.slice(from.lastIndexOf("/") + 1)];
        const siblings = TREE[dir] ?? [];
        if (cmd === "create_path") {
          if (siblings.some(([n]) => n === name)) throw new Error("ya existe algo con ese nombre");
          TREE[dir] = [...siblings, [name, args.isDir as boolean]];
        } else if (cmd === "trash_path") {
          TREE[dir] = siblings.filter(([n]) => n !== name);
        } else {
          const to = (args.to as string).slice(dir.length + 1);
          if (siblings.some(([n]) => n === to)) throw new Error("ya existe algo con ese nombre");
          TREE[dir] = siblings.map(([n, isDir]) => [n === name ? to : n, isDir]);
          if (from in FILES) FILES[args.to as string] = FILES[from];
        }
        return null;
      }
      case "pty_spawn": {
        const channel = args.onData as Channel<ArrayBuffer>;
        // Sin startup (splits) = shell solo.
        const startup = (args.startup as string | undefined) ?? "";
        const isDialog = location.search.includes("dialog") && String(args.cwd).endsWith("/notes");
        const text =
          startup === "claude"
            ? isDialog
              ? ACCOUNT_DIALOG
              : BANNER.replace("CWD", args.cwd as string)
            : startup
              ? `$ ${startup}\r\n`
              : "$ ";
        setTimeout(() => channel.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer), 150);
        const id = nextPty++;
        if (!startup) shells.add(id);
        else if (startup.startsWith("codex")) {
          codexSince.set(args.cwd as string, Date.now());
          codexPtys.add(id);
        } else codexSince.delete(args.cwd as string);
        // `?sinavisos`: como los Claude que restaura herdr, sin hooks ni statusline.
        if (startup.startsWith("claude") && !location.search.includes("sinavisos")) {
          setTimeout(
            () =>
              window.__jigBridge?.({
                kind: "status",
                pty: id,
                model: "Opus 5.5",
                contextPct: 34 + (id % 4) * 17,
                costUsd: 1.84,
                linesAdded: 212,
                linesRemoved: 48,
                fiveHourPct: 41,
                fiveHourResets: String(Math.floor(Date.now() / 1000) + 2 * 3600),
                sevenDayPct: 63,
                sevenDayResets: String(Math.floor(Date.now() / 1000) + 3 * 86400),
              }),
            900,
          );
        }
        return { id, agentId: id };
      }
      case "watch_start": {
        const channel = args.onChange as Channel<string[]>;
        window.__jigWriteFile = (file, text) => {
          if (text === null) {
            delete FILES[file];
            DELETED[file] = true;
          } else {
            FILES[file] = text;
            delete DELETED[file];
          }
          channel.onmessage([file]);
        };
        return null;
      }
      case "search_text": {
        const q = String(args.query).toLowerCase();
        const files = Object.entries(FILES)
          .filter(([file]) => file.startsWith(`${path}/`))
          .map(([file, text]) => ({
            path: file,
            rel: file.slice(path.length + 1),
            matches: text
              .split("\n")
              .map((line, i) => ({ line: i + 1, text: line, column: line.toLowerCase().indexOf(q), length: q.length }))
              .filter((m) => m.column >= 0),
          }))
          .filter((f) => f.matches.length > 0);
        return { files, is_truncated: false };
      }
      case "git_worktree_add":
        return `${ROOT}/.jig-worktrees/atlas/${String(args.branch).replace(/\//g, "-")}`;
      case "claude_memory":
        return [
          { label: "CLAUDE.md del proyecto", path: `${path}/CLAUDE.md`, group: "proyecto", exists: false, bytes: 0 },
          { label: "CLAUDE.md global", path: `${HOME}/.claude/CLAUDE.md`, group: "global", exists: true, bytes: 2183 },
          { label: "ecc/common/coding-style.md", path: `${HOME}/.claude/rules/ecc/common/coding-style.md`, group: "reglas", exists: true, bytes: 3026 },
          { label: "MEMORY.md", path: `${HOME}/.claude/projects/x/memory/MEMORY.md`, group: "memoria", exists: true, bytes: 640 },
        ];
      case "checkpoint_list":
        return [
          { sha: "a".repeat(40), created_ms: Date.now() - 600_000, label: "Antes del turno de Claude · 20:14", changed_files: 4 },
          { sha: "b".repeat(40), created_ms: Date.now() - 7_200_000, label: "Antes del turno de Claude · 18:40", changed_files: 9 },
        ];
      case "checkpoint_create":
        return "c".repeat(40);
      case "claude_stats": {
        const hours: Record<string, unknown> = {};
        const now = Date.now();
        for (let h = 0; h < 24 * 30; h++) {
          const d = new Date(now - h * 3_600_000);
          const local = d.getHours();
          const isWork = local >= 9 && local <= 23 && d.getDay() !== 0;
          if (!isWork || (h * 7919) % 5 === 0) continue;
          const m = 4 + ((h * 31) % 37);
          hours[d.toISOString().slice(0, 13)] = { input: m * 20, output: m * 1800, cache_read: m * 300_000, cache_write: m * 4000, cost: m * 0.21, messages: m };
        }
        const tok = (cost: number, messages: number) => ({ input: 0, output: messages * 1500, cache_read: 0, cache_write: 0, cost, messages });
        return {
          account: { name: "Alex Rivera", email: "alex@example.com", organization: "Studio", plan: "claude_max", rate_tier: "default_claude_max_20x", member_since: "2026-03-18T00:00:00Z", startups: 1383 },
          version: "2.1.337 (Claude Code)",
          total: { input: 9e5, output: 58e6, cache_read: 9e9, cache_write: 1e8, cost: 6500, messages: 62000 },
          hours,
          models: { "claude-opus-5-5": tok(4335, 49963), "claude-fable-5-2": tok(856, 4554), "claude-sonnet-5-5": tok(109, 3478), "claude-haiku-5-5": tok(3, 283) },
          projects: [
            { cwd: `${ROOT}/atlas`, tokens: tok(2100, 20000), sessions: 120, last: new Date().toISOString() },
            { cwd: `${ROOT}/nimbus`, tokens: tok(1300, 12000), sessions: 80, last: new Date().toISOString() },
            { cwd: `${ROOT}/marketing`, tokens: tok(400, 3000), sessions: 20, last: new Date().toISOString() },
          ],
          skills_used: { diseno: 27, "claude-in-chrome": 17, feature: 16, spec: 14, "code-review": 14, "workflow-authoring": 13 },
          agents_used: { "general-purpose": 859, "ecc:code-reviewer": 258, "security-reviewer": 162, Explore: 125, researcher: 98 },
          tools_used: { Bash: 21000, Read: 15000, Edit: 9000, Grep: 4000, Write: 2500, Agent: 1500, Skill: 120 },
          sessions: 430,
          subagent_runs: 2113,
          first: "2026-06-08T15:48:37Z",
          installed: [
            { name: "spec", source: "usuario", description: "Spec-first workflow antes de tocar un archivo grande" },
            { name: "diseno", source: "usuario", description: "Diseño del enfoque" },
            { name: "code-review", source: "skill", description: "Revisión de código por niveles" },
            { name: "vercel:deploy", source: "vercel", description: "Deploy a Vercel" },
            { name: "find-docs", source: "skill", description: "Documentación actualizada de librerías" },
          ],
          plugins: ["caveman@x", "ecc@x", "vercel@x"],
          scanned: 0,
        };
      }
      case "claude_agents":
        return [
          { id: "70a82c92", name: "Migrar tests a vitest 5", cwd: `${ROOT}/nimbus`, kind: "background", state: "running", started_ms: Date.now() - 1_800_000, session_id: "s1" },
          { id: "9d38b064", name: "Revisar PR #41", cwd: `${ROOT}/atlas`, kind: "background", state: "blocked", started_ms: Date.now() - 86_400_000, session_id: "s2" },
        ];
      case "harness_watch": {
        harnessChannel = args.onUpdate as Channel<unknown>;
        return HARNESS_RUNS;
      }
      case "harness_start": {
        const spec = args.spec as Record<string, unknown>;
        const run = {
          ...HARNESS_RUNS[0],
          id: `r${Date.now() % 100000}`,
          title: (spec.title as string) || (spec.prompt as string).slice(0, 50),
          prompt: spec.prompt,
          project_name: spec.project_name,
          model: spec.model,
          mode: spec.mode,
          budget_usd: spec.budget_usd,
          status: "running",
          created_ms: Date.now(),
          started_ms: Date.now(),
          finished_ms: null,
          cost_usd: 0,
          turns: 0,
          activity: ["Read", "src/lib/format.ts"],
          summary: null,
          error: null,
          diff_stat: null,
          events: [{ ts: Date.now(), kind: "user", text: spec.prompt }],
        };
        HARNESS_RUNS.unshift(run);
        const steps: Array<[number, Record<string, unknown>]> = [
          [1200, { activity: ["Bash", "npm test -- format"], cost_usd: 0.04, turns: 2 }],
          [2600, { activity: ["Edit", "src/lib/format.ts"], cost_usd: 0.09, turns: 4 }],
          [4200, { status: "review", activity: null, cost_usd: 0.14, turns: 6, diff_stat: "+12 −3 · 2 archivos", summary: "Arreglé percent() para redondear a un decimal y agregué 3 casos de test. Corrí npm test: 48 pasan." }],
        ];
        for (const [ms, patch] of steps) {
          setTimeout(() => {
            Object.assign(run, patch);
            harnessChannel?.onmessage({ ...run });
          }, ms);
        }
        return run;
      }
      case "harness_stop":
      case "harness_followup":
      case "harness_review": {
        // Como en la app: la revisión arranca corriendo y el cierre llega después.
        const done = HARNESS_RUNS.find((r) => r.id === "r4") ?? {};
        const run = { ...done, id: `rv${Date.now() % 100000}`, status: "running", closing: null, summary: null, finished_ms: null };
        HARNESS_RUNS.unshift(run);
        setTimeout(() => {
          Object.assign(run, { status: "review", closing: done.closing, summary: done.summary, finished_ms: Date.now() });
          harnessChannel?.onmessage({ ...run });
        }, 1500);
        return run;
      }
      case "harness_pr_state":
        return "OPEN";
      case "harness_commit":
        return true;
      case "harness_merge":
        return "main";
      case "harness_open_pr":
        return "https://github.com/demo/atlas/pull/33";
      case "harness_done":
      case "harness_discard":
        return null;
      case "checkpoint_turn":
        return {
          sha: "a".repeat(40),
          label: "Antes del turno de Claude · 22:41",
          created_ms: Date.now() - 600_000,
          files: [
            { path: `${args.project}/src/lib/format.ts`, rel: "src/lib/format.ts", status: "M", added: 9, removed: 2 },
            { path: `${args.project}/src/components/Table.tsx`, rel: "src/components/Table.tsx", status: "A", added: 64, removed: 0 },
          ],
        };
      case "claude_chats":
        return [
          { id: "c1", title: "Precios en pesos y tabla de productos", updated_ms: Date.now() - 3_600_000, messages: null, prompts: 12 },
          { id: "c2", title: "Migrar auth a sesiones con cookies", updated_ms: Date.now() - 86_400_000 * 2, messages: null, prompts: 7 },
        ];
      case "pty_foreground":
        return shells.has(args.id as number) ? "zsh" : codexPtys.has(args.id as number) ? "codex" : "claude";
      // `?sincodex`: el CLI no está instalado.
      case "codex_installed":
        return !location.search.includes("sincodex");
      case "codex_logged_in":
        return true;
      case "agent_conversation":
        return args.isCodex
          ? { id: "01a2ae68-3ef5-7040-b4df-48d0ef0eb7df", last_prompt: "Revisá el cálculo del IVA" }
          : { id: "2bc2918d-778f-4090-9b83-50a5c16aa73a", last_prompt: "Pasá los precios a pesos uruguayos" };
      case "agent_conversation_exists":
        return true;
      case "claude_bridge_start": {
        const channel = args.onMsg as Channel<unknown>;
        window.__jigBridge = (msg) => channel.onmessage(msg);
        return null;
      }
      case "listening_ports":
        return [
          { port: 5173, pid: 4211, command: "node", cwd: `${ROOT}/atlas` },
          { port: 8080, pid: 4388, command: "air", cwd: `${ROOT}/atlas/api` },
          { port: 3000, pid: 5120, command: "node", cwd: `${ROOT}/nimbus-app` },
          { port: 3100, pid: 5121, command: "node", cwd: `${ROOT}/nimbus-design` },
          { port: 64073, pid: 6162, command: "claude", cwd: `${ROOT}/atlas` },
        ];
      case "kill_port":
        return null;
      case "port_screenshot":
        return `${(args as { project: string }).project}/.jig/shots/puerto-${(args as { port: number }).port}-1.png`;
      case "otel_summary":
        return {
          port: 54123,
          events: 184,
          since_ms: Date.now() - 2_400_000,
          by_skill: [{ name: "spec", cost_usd: 0.84, requests: 12 }, { name: "code-review", cost_usd: 0.41, requests: 6 }],
          by_agent: [{ name: "repl_main_thread", cost_usd: 2.1, requests: 40 }, { name: "Explore", cost_usd: 0.62, requests: 14 }],
          by_mcp: [{ name: "context7", cost_usd: 0.12, requests: 3 }],
          by_model: [{ name: "claude-opus-5-5", cost_usd: 2.5, requests: 44 }],
          tools: [
            { name: "Bash", count: 31, failures: 2, total_ms: 96_000, max_ms: 41_000 },
            { name: "Read", count: 52, failures: 0, total_ms: 3_100, max_ms: 210 },
            { name: "Edit", count: 18, failures: 1, total_ms: 2_400, max_ms: 400 },
          ],
        };
      case "tunnel_start":
        return { port: (args as { port: number }).port, url: "https://demo-1234.ngrok-free.app" };
      case "tunnel_stop":
        return null;
      case "tunnel_list":
        return [];
      case "docker_containers":
        return [
          { id: "ef438029cfe7", name: "atlas-db-1", image: "mysql:8.4", state: "running", status: "Up 6 hours", ports: "127.0.0.1:3317->3306/tcp", compose_dir: null, compose_service: "db" },
          { id: "3e1087e2d94f", name: "atlas-redis-1", image: "redis:7", state: "exited", status: "Exited (0) 2 days ago", ports: "", compose_dir: null, compose_service: "redis" },
        ];
      case "docker_action":
        return null;
      case "docker_logs":
        return "2026-12-06T03:10:00Z [Note] mysqld: ready for connections.\n2026-12-06T03:12:44Z [Warning] Aborted connection 12 to db: 'atlas'";
      case "ci_runs": {
        const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
        return [
          { databaseId: 3, workflowName: "CI", displayTitle: "feat: precios en pesos", status: "completed", conclusion: "failure", headSha: "a1b2c3d4e5", url: "https://github.com", createdAt: ago(12), event: "push" },
          { databaseId: 2, workflowName: "Deploy preview", displayTitle: "feat: precios en pesos", status: "in_progress", conclusion: "", headSha: "a1b2c3d4e5", url: "https://github.com", createdAt: ago(12), event: "push" },
          { databaseId: 1, workflowName: "CI", displayTitle: "fix: tabla", status: "completed", conclusion: "success", headSha: "9f8e7d6c5b", url: "https://github.com", createdAt: ago(190), event: "push" },
        ];
      }
      case "ci_failed_log":
        return "test\tRun npm test\t> vitest run\ntest\tRun npm test\t FAIL  src/lib/format.test.ts > percent > redondea\ntest\tRun npm test\tAssertionError: expected '33%' to be '33.3%'\ntest\tRun npm test\t ❯ src/lib/format.test.ts:14:22\ntest\tRun npm test\tTest Files  1 failed | 11 passed (12)\ntest\tRun npm test\t##[error]Process completed with exit code 1.";
      case "ci_rerun_failed":
        return null;
      case "github_issues":
        return [
          { number: 41, title: "Los precios en dólares no muestran decimales", url: "https://github.com", body: "En la tabla de productos…", labels: [{ name: "bug", color: "d73a4a" }], updatedAt: new Date(Date.now() - 3_600_000).toISOString() },
          { number: 38, title: "Exportar pedidos a CSV", url: "https://github.com", body: "", labels: [{ name: "feature", color: "a2eeef" }, { name: "p2", color: "fbca04" }], updatedAt: new Date(Date.now() - 86_400_000 * 2).toISOString() },
        ];
      case "deps_outdated":
        await new Promise((r) => setTimeout(r, 700));
        return [
          { dir: "", path: `${path}`, ecosystem: "pnpm", error: null, packages: [
            { name: "react", current: "18.3.1", latest: "19.0.0", bump: "major" },
            { name: "vite", current: "6.0.1", latest: "6.2.0", bump: "minor" },
            { name: "@tauri-apps/api", current: "2.1.0", latest: "2.1.1", bump: "patch" },
          ] },
          { dir: "api", path: `${path}/api`, ecosystem: "go", error: null, packages: [
            { name: "github.com/jackc/pgx/v5", current: "v5.6.0", latest: "v5.7.1", bump: "minor" },
          ] },
        ];
      case "deps_audit":
        return "found 0 vulnerabilities";
      case "cloudrun_targets":
        return path.endsWith("/atlas")
          ? [
              { source: "cloudbuild.yaml", service: "atlas-web", region: "southamerica-east1", project: "atlas-prod" },
              { source: "api/cloudbuild.yaml", service: "atlas-api", region: "southamerica-east1", project: null },
            ]
          : [];
      case "cloudrun_status":
        await new Promise((r) => setTimeout(r, 500));
        return { url: "https://atlas-web-xyz.a.run.app", is_ready: true, message: null, revision: `${args.service}-00042-kq7`, is_rolling_out: false, updated_at: new Date(Date.now() - 5_400_000).toISOString() };
      case "cloudrun_logs":
        return "2026-12-05 10:01:02 GET 200 /api/precios 12ms\n2026-12-05 10:01:09 ERROR pq: duplicate key value violates unique constraint \"orders_pkey\"";
      case "gcloud_projects":
        return ["atlas-prod", "atlas-staging", "personal-lab"];
      case "mcp_servers":
        return [
          { name: "context7", scope: "user", transport: "stdio", target: "npx -y @upstash/context7-mcp" },
          { name: "playwright", scope: "user", transport: "stdio", target: "npx -y @playwright/mcp" },
          { name: "postgres", scope: "project", transport: "stdio", target: "pg-mcp --readonly" },
          { name: "sentry", scope: "local", transport: "http", target: "https://mcp.sentry.dev/mcp" },
        ];
      case "mcp_health":
        await new Promise((r) => setTimeout(r, 900));
        return [
          { name: "context7", target: "npx -y @upstash/context7-mcp", status: "connected", detail: "✔ Connected" },
          { name: "playwright", target: "npx -y @playwright/mcp", status: "connected", detail: "✔ Connected" },
          { name: "postgres", target: "pg-mcp --readonly", status: "failed", detail: "✗ Failed to connect" },
          { name: "sentry", target: "https://mcp.sentry.dev/mcp (HTTP)", status: "auth", detail: "! Needs authentication" },
          { name: "plugin:vercel:vercel", target: "https://mcp.vercel.com (HTTP)", status: "auth", detail: "! Needs authentication" },
        ];
      case "mcp_remove":
      case "mcp_add":
        return null;
      case "detect_tasks":
        return [
          { label: "pnpm: dev", command: "pnpm dev", cwd: path, kind: "npm" },
          { label: "pnpm: test", command: "pnpm test", cwd: path, kind: "npm" },
          { label: "backend · go test ./...", command: "go test ./...", cwd: `${path}/backend`, kind: "go" },
        ];
      case "claude_sessions":
        return [
          { id: "2bc2918d-778f-4090-9b83-50a5c16aa73a", title: "Precios en pesos uruguayos", updated_ms: Date.now() - 3_600_000, messages: 84 },
          { id: "db6d4c85-b8e3-4dc5-aa47-04f8ed36820c", title: "Tabla de productos con filtros", updated_ms: Date.now() - 86_400_000 * 2, messages: 211 },
        ];
      case "claude_commands":
        return [
          { name: "spec", description: "Spec corta antes de tocar código", argument_hint: "<feature>", source: "usuario", path: "" },
          { name: "review", description: "Revisar el diff actual", argument_hint: null, source: "proyecto", path: "" },
          { name: "vercel:deploy", description: "Deploy a Vercel", argument_hint: null, source: "vercel", path: "" },
        ];
      case "ai_commit_message":
        await new Promise((r) => setTimeout(r, 900));
        return "feat: precios en pesos uruguayos y tabla de productos";
      case "git_branches":
        return [
          { name: "feat/precios-en-pesos", is_current: true, is_remote: false, relative_date: "hace 2 horas", subject: "feat: precios" },
          { name: "main", is_current: false, is_remote: false, relative_date: "hace 1 día", subject: "chore: deps" },
          { name: "origin/fix/login", is_current: false, is_remote: true, relative_date: "hace 3 días", subject: "fix: login" },
        ];
      case "git_file_log":
        return [
          { sha: "a1b2c3d4e5f6", author: "Alex Rivera", relative_date: "hace 2 horas", subject: "feat: precios en pesos" },
          { sha: "b2c3d4e5f6a1", author: "Claude", relative_date: "hace 3 días", subject: "refactor: format" },
        ];
      case "git_file_at":
        return HEAD[path] ?? "";
      case "github_summary":
        return {
          login: "alexrivera",
          name: "Alex Rivera",
          avatar_url: "",
          url: "https://github.com/",
          total_contributions: 4213,
          weeks: mockCalendar(),
          prs_opened_week: 12,
          prs_merged_week: 9,
          reviews_week: 4,
        };
      case "github_pr":
        return path === `${ROOT}/atlas`
          ? { number: 32, title: "Precios en pesos", url: "https://github.com/", state: "OPEN", is_draft: false, review: "APPROVED", checks: "passing" }
          : null;
      case "plugin:notification|is_permission_granted":
        return true;
      case "plugin:app|version":
        return "0.1.0";
      case "plugin:dialog|open":
        return `${ROOT}/nuevo-proyecto`;
      case "installed_browsers":
        return ["Dia", "Google Chrome", "Safari"];
      case "herdr_prune":
        return 0;
      case "herdr_statuses":
        return herdrStatusesNow();
      case "bridge_replay":
        return [];
      case "global_hooks_status":
        return mockGlobalHooks;
      case "global_hooks_install":
      case "global_hooks_uninstall":
        mockGlobalHooks = cmd === "global_hooks_install";
        return null;
      default:
        // pty_write, pty_resize, pty_kill, herdr_stop_all, watch_start, log_frontend, opener, notify: sin efecto.
        return null;
    }
  });
}
