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
  const f = (rel: string, status: string, added: number | null, removed: number | null) => ({
    path: `${path}/${rel}`,
    rel,
    status,
    added,
    removed,
  });
  return [
    {
      root: path,
      branch: { head: "feat/precios-en-pesos", upstream: "origin/feat/precios-en-pesos", ahead: 3, behind: 1 },
      files: [
        f("src/lib/format.ts", "M", 9, 2),
        f("src/App.tsx", "M", 1, 0),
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
