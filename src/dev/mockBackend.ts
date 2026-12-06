/**
 * Backend simulado para abrir la UI en un navegador (`npm run dev`) y sacarle
 * capturas. Solo se carga en desarrollo y fuera de Tauri (ver main.tsx).
 * Los datos son inventados.
 */
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";

import type { Config, DirEntry, RepoChanges } from "../api";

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
    { name: "Notes", path: `${ROOT}/notes`, color: "white" },
  ],
};

/** Árbol: carpeta → hijos [nombre, esCarpeta]. Las rutas sin entrada son carpetas vacías. */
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

function changesFor(path: string): RepoChanges[] {
  if (path === `${ROOT}/notes`) return [];
  const branch = { head: "main", upstream: "origin/main", ahead: 0, behind: 0 };
  if (path !== `${ROOT}/atlas`) return [{ root: path, branch, files: [] }];
  const f = (rel: string, status: string, added: number | null, removed: number | null, isStaged = false) => ({
    path: `${path}/${rel}`,
    rel,
    status,
    added,
    removed,
    is_staged: isStaged,
    is_unstaged: !isStaged,
  });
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

let nextPty = 1;
const DELETED: Record<string, true> = {};

declare global {
  interface Window {
    /** Solo dev: simula que alguien (Claude) escribió un archivo y avisa al watcher. */
    __jigWriteFile?: (path: string, text: string | null) => void;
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

export function installMockBackend(): void {
  mockIPC(async (cmd, payload) => {
    const args = (payload ?? {}) as Record<string, unknown>;
    const path = args.path as string;
    switch (cmd) {
      case "load_config":
        return CONFIG;
      case "save_config":
        return args.config;
      case "config_file_path":
        return `${HOME}/.config/jig/proyectos.toml`;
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
      case "pty_spawn": {
        const channel = args.onData as Channel<ArrayBuffer>;
        const startup = args.startup as string;
        const text = startup === "claude" ? BANNER.replace("CWD", args.cwd as string) : `$ ${startup}\r\n`;
        setTimeout(() => channel.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer), 150);
        return nextPty++;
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
          { label: "CLAUDE.md del proyecto", path: `${path}/CLAUDE.md`, group: "proyecto", exists: false },
          { label: "CLAUDE.md global", path: `${HOME}/.claude/CLAUDE.md`, group: "global", exists: true },
          { label: "ecc/common/coding-style.md", path: `${HOME}/.claude/rules/ecc/common/coding-style.md`, group: "reglas", exists: true },
          { label: "MEMORY.md", path: `${HOME}/.claude/projects/x/memory/MEMORY.md`, group: "memoria", exists: true },
        ];
      case "checkpoint_list":
        return [
          { sha: "a".repeat(40), created_ms: Date.now() - 600_000, label: "Antes del turno de Claude · 20:14", changed_files: 4 },
          { sha: "b".repeat(40), created_ms: Date.now() - 7_200_000, label: "Antes del turno de Claude · 18:40", changed_files: 9 },
        ];
      case "checkpoint_create":
        return "c".repeat(40);
      case "project_stacks": {
        const markers = ["vite.config.ts", "go.mod", "next.config.js", "Cargo.toml", "package.json", null];
        return Object.fromEntries((args.paths as string[]).map((p, i) => [p, markers[i % markers.length]]));
      }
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
      default:
        // pty_write, pty_resize, pty_kill, watch_start, log_frontend, opener, notify: sin efecto.
        return null;
    }
  });
}
