/**
 * Íconos por lenguaje y por carpeta, como en VS Code: usa el manifiesto y los
 * SVG de Material Icon Theme (MIT) con la misma resolución que el editor:
 * nombre exacto → extensión más larga (`test.ts` antes que `ts`) → genérico.
 */
import manifest from "material-icon-theme/dist/material-icons.json";

interface Manifest {
  iconDefinitions: Record<string, { iconPath: string }>;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  folderNamesExpanded: Record<string, string>;
  file: string;
  folder: string;
  folderExpanded: string;
}

const icons = manifest as unknown as Manifest;

/** Todas las URLs de los SVG (Vite los copia al build; se cargan al usarse). */
const SVG_URLS = import.meta.glob("/node_modules/material-icon-theme/icons/*.svg", {
  // `no-inline`: sin esto Vite mete ~1200 SVG como data URI en el bundle principal.
  query: "?no-inline",
  import: "default",
  eager: true,
}) as Record<string, string>;

function urlOf(iconId: string): string | undefined {
  // iconPath es "./../icons/<archivo>.svg"; a veces el archivo no se llama como el id.
  const file = icons.iconDefinitions[iconId]?.iconPath.split("/").pop();
  return file ? SVG_URLS[`/node_modules/material-icon-theme/icons/${file}`] : undefined;
}

const fileCache = new Map<string, string>();

export function fileIconId(name: string): string {
  const lower = name.toLowerCase();
  const cached = fileCache.get(lower);
  if (cached) return cached;
  let id = icons.fileNames[lower];
  // `a.test.tsx` prueba "test.tsx" y después "tsx".
  for (let dot = lower.indexOf("."); !id && dot !== -1; dot = lower.indexOf(".", dot + 1)) {
    id = icons.fileExtensions[lower.slice(dot + 1)];
  }
  const resolved = id && icons.iconDefinitions[id] ? id : icons.file;
  fileCache.set(lower, resolved);
  return resolved;
}

export function folderIconId(name: string, isOpen: boolean): string {
  const lower = name.toLowerCase();
  const id = isOpen ? icons.folderNamesExpanded[lower] : icons.folderNames[lower];
  return id && icons.iconDefinitions[id] ? id : isOpen ? icons.folderExpanded : icons.folder;
}

function Icon({ id, size }: { id: string; size: number }) {
  const url = urlOf(id);
  if (!url) return <span className="file-icon" style={{ width: size, height: size }} aria-hidden />;
  return <img className="file-icon" src={url} width={size} height={size} alt="" draggable={false} />;
}

interface FileIconProps {
  /** Nombre o ruta relativa; se usa el último segmento. */
  name: string;
  size?: number;
}

export function FileIcon({ name, size = 16 }: FileIconProps) {
  return <Icon id={fileIconId(name.slice(name.lastIndexOf("/") + 1))} size={size} />;
}

interface FolderIconProps {
  name: string;
  isOpen: boolean;
  /** Raíz de un repo git: ícono de git en vez del genérico. */
  isRepo?: boolean;
  size?: number;
}

export function FolderIcon({ name, isOpen, isRepo = false, size = 16 }: FolderIconProps) {
  const byName = folderIconId(name, isOpen);
  const isGeneric = byName === icons.folder || byName === icons.folderExpanded;
  const id = isRepo && isGeneric ? (isOpen ? "folder-git-open" : "folder-git") : byName;
  return <Icon id={id} size={size} />;
}
