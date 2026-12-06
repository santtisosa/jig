import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";

import { isInside } from "../lib/paths";
import { useJig } from "../store";

export interface FileRef {
  /** Índice (0-based) en la línea donde empieza y termina (exclusivo) el texto. */
  start: number;
  end: number;
  path: string;
  line?: number;
}

/**
 * `src/a.ts:12`, `./app/main.go:3:7`, `/abs/x.rs`, `lib/x.py(10)`… Se exige una
 * extensión para no subrayar cualquier palabra; URLs las toma el addon de links.
 */
const FILE_REF = /(?<![\w/:.-])((?:\.{1,2}\/|\/)?(?:[\w@.-]+\/)*[\w@.-]+\.[A-Za-z][A-Za-z0-9]{0,9})(?:[:(](\d+)(?::\d+)?\)?)?/g;

export function parseFileRefs(text: string): FileRef[] {
  const refs: FileRef[] = [];
  for (const m of text.matchAll(FILE_REF)) {
    const start = m.index ?? 0;
    // Dominios y URLs (github.com, https://…) no son archivos.
    if (/^\w+:\/\//.test(text.slice(Math.max(0, start - 8), start + 3)) || /^[\w-]+\.(com|org|net|io|dev|uy)$/.test(m[1])) continue;
    // `palabra.ext` sola es demasiado común (versiones, dominios): se exige carpeta o línea.
    if (!m[1].includes("/") && !m[2]) continue;
    refs.push({ start, end: start + m[0].length, path: m[1], line: m[2] ? Number(m[2]) : undefined });
  }
  return refs;
}

/** Ruta del archivo (absoluta) y el proyecto que la contiene. */
function resolve(cwd: string, ref: string) {
  const abs = ref.startsWith("/") ? ref : `${cwd}/${ref.replace(/^\.\//, "")}`;
  const projects = useJig.getState().config?.projects ?? [];
  const project = projects
    .filter((p) => isInside(abs, p.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return project ? { abs, project } : null;
}

/**
 * ⌘+clic en `archivo:línea` de la salida (errores de compilación, tests, lo
 * que nombra Claude) lo abre en el editor de Jig en esa línea.
 */
export function fileLinkProvider(term: Terminal, cwd: string): ILinkProvider {
  return {
    provideLinks(bufferLine, callback) {
      const text = term.buffer.active.getLine(bufferLine - 1)?.translateToString(true) ?? "";
      const links: ILink[] = parseFileRefs(text)
        .filter((ref) => resolve(cwd, ref.path))
        .map((ref) => ({
          text: text.slice(ref.start, ref.end),
          range: { start: { x: ref.start + 1, y: bufferLine }, end: { x: ref.end, y: bufferLine } },
          decorations: { underline: true, pointerCursor: true },
          activate(event) {
            // Solo con ⌘: un clic normal sigue sirviendo para seleccionar texto.
            if (!event.metaKey) return;
            const target = resolve(cwd, ref.path);
            if (!target) return;
            const s = useJig.getState();
            s.activate(target.project.name);
            s.setLayout({ isCodeOpen: true });
            s.openTab(target.project.name, { path: target.abs, mode: "edit", line: ref.line });
          },
        }));
      callback(links.length > 0 ? links : undefined);
    },
  };
}
