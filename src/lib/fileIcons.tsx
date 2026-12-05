import {
  Braces,
  Database,
  File,
  FileCode2,
  FileImage,
  FileJson,
  FileLock2,
  FileTerminal,
  FileText,
  FileType2,
  Folder,
  FolderGit2,
  FolderOpen,
  Package,
  Palette,
  Settings2,
  type LucideIcon,
} from "lucide-react";

interface IconSpec {
  icon: LucideIcon;
  /** Tono OKLCH (hue); el brillo y la saturación son fijos para que todos convivan. */
  hue: number | null;
}

const BY_NAME: Record<string, IconSpec> = {
  "package.json": { icon: Package, hue: 25 },
  "package-lock.json": { icon: FileLock2, hue: null },
  "pnpm-lock.yaml": { icon: FileLock2, hue: null },
  "yarn.lock": { icon: FileLock2, hue: null },
  "cargo.lock": { icon: FileLock2, hue: null },
  "cargo.toml": { icon: Package, hue: 45 },
  dockerfile: { icon: FileTerminal, hue: 235 },
  makefile: { icon: FileTerminal, hue: 60 },
  ".env": { icon: Settings2, hue: 85 },
  ".gitignore": { icon: Settings2, hue: 30 },
};

const BY_EXT: Record<string, IconSpec> = {
  ts: { icon: FileCode2, hue: 240 },
  tsx: { icon: FileCode2, hue: 215 },
  js: { icon: FileCode2, hue: 95 },
  jsx: { icon: FileCode2, hue: 215 },
  mjs: { icon: FileCode2, hue: 95 },
  rs: { icon: FileCode2, hue: 40 },
  go: { icon: FileCode2, hue: 205 },
  py: { icon: FileCode2, hue: 250 },
  cs: { icon: FileCode2, hue: 295 },
  java: { icon: FileCode2, hue: 30 },
  php: { icon: FileCode2, hue: 280 },
  rb: { icon: FileCode2, hue: 20 },
  swift: { icon: FileCode2, hue: 35 },
  sh: { icon: FileTerminal, hue: 140 },
  zsh: { icon: FileTerminal, hue: 140 },
  json: { icon: FileJson, hue: 85 },
  yaml: { icon: Braces, hue: 0 },
  yml: { icon: Braces, hue: 0 },
  toml: { icon: Braces, hue: 45 },
  css: { icon: Palette, hue: 260 },
  scss: { icon: Palette, hue: 340 },
  html: { icon: FileCode2, hue: 35 },
  md: { icon: FileText, hue: 230 },
  mdx: { icon: FileText, hue: 230 },
  txt: { icon: FileText, hue: null },
  sql: { icon: Database, hue: 200 },
  prisma: { icon: Database, hue: 190 },
  png: { icon: FileImage, hue: 150 },
  jpg: { icon: FileImage, hue: 150 },
  jpeg: { icon: FileImage, hue: 150 },
  gif: { icon: FileImage, hue: 150 },
  svg: { icon: FileImage, hue: 60 },
  webp: { icon: FileImage, hue: 150 },
  ico: { icon: FileImage, hue: 150 },
  woff: { icon: FileType2, hue: null },
  woff2: { icon: FileType2, hue: null },
  ttf: { icon: FileType2, hue: null },
  lock: { icon: FileLock2, hue: null },
};

const DEFAULT: IconSpec = { icon: File, hue: null };

function specFor(name: string): IconSpec {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (lower.startsWith(".env")) return BY_NAME[".env"];
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  return BY_EXT[ext] ?? DEFAULT;
}

const colorOf = (hue: number | null) => (hue === null ? "var(--text-3)" : `oklch(0.74 0.11 ${hue})`);

interface FileIconProps {
  name: string;
  size?: number;
}

export function FileIcon({ name, size = 15 }: FileIconProps) {
  const { icon: Icon, hue } = specFor(name);
  return <Icon size={size} strokeWidth={1.75} color={colorOf(hue)} aria-hidden />;
}

interface FolderIconProps {
  isOpen: boolean;
  isRepo?: boolean;
  size?: number;
}

export function FolderIcon({ isOpen, isRepo = false, size = 15 }: FolderIconProps) {
  const Icon = isRepo ? FolderGit2 : isOpen ? FolderOpen : Folder;
  return <Icon size={size} strokeWidth={1.75} color="var(--accent-text)" aria-hidden />;
}
