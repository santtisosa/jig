import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Columns2, FileText, Folder, SquarePen } from "lucide-react";

import { AGENT_NAME, agentOf } from "../agentKind";
import { errorText, type Project } from "../api";
import { useJig } from "../store";
import { AgentPicker } from "./AgentPicker";
import { Kbd } from "../ui/primitives";
import { toast } from "../ui/toast";
import { mentionText, sendToClaude } from "./registry";
import { leafIds, MAX_SPLITS } from "./splitLayout";

/**
 * Barra de jig debajo de la terminal principal: elegir archivos o una carpeta
 * escribe su ruta absoluta en el input de Claude (sin Enter), y abre el compositor.
 */
export function ClaudeBar({ project }: { project: Project }) {
  const isComposerOpen = useJig((s) => s.isComposerOpen);
  const setComposerOpen = useJig((s) => s.setComposerOpen);
  const openSplit = useJig((s) => s.openSplit);
  const splitCount = useJig((s) => (s.splits[project.name] ? leafIds(s.splits[project.name]).length - 1 : 0));
  const isSplitFull = splitCount >= MAX_SPLITS;
  const agent = AGENT_NAME[agentOf(project)];

  const pick = async (directory: boolean) => {
    try {
      const picked = await openDialog({
        directory,
        multiple: !directory,
        defaultPath: project.path,
        title: directory ? `Elegí una carpeta para ${agent}` : `Elegí archivos para ${agent}`,
      });
      if (picked === null) return; // canceló
      const paths = Array.isArray(picked) ? picked : [picked];
      // mentionText pone comillas si la ruta tiene espacios y deja un espacio al final.
      if (!sendToClaude(project.path, paths.map((p) => mentionText(p)).join(""))) {
        toast.error("La terminal todavía no está lista", "Esperá a que arranque y probá de nuevo.");
      }
    } catch (e) {
      toast.error("No se pudo abrir el selector", errorText(e));
    }
  };

  return (
    <div className="claude-bar" role="toolbar" aria-label={`Agregar a ${agent}`}>
      <AgentPicker project={project} />
      <button type="button" className="btn btn-ghost is-small" onClick={() => void pick(false)} title={`Escribe la ruta en el chat de ${agent}`}>
        <FileText size={12} strokeWidth={2} aria-hidden />
        Archivo
      </button>
      <button type="button" className="btn btn-ghost is-small" onClick={() => void pick(true)} title={`Escribe la ruta en el chat de ${agent}`}>
        <Folder size={12} strokeWidth={2} aria-hidden />
        Carpeta
      </button>
      <button
        type="button"
        className="btn btn-ghost is-small"
        onClick={() => setComposerOpen(!isComposerOpen)}
        aria-pressed={isComposerOpen}
      >
        <SquarePen size={12} strokeWidth={2} aria-hidden />
        Compositor <Kbd>⌘L</Kbd>
      </button>
      <button
        type="button"
        className="btn btn-ghost is-small"
        onClick={() => openSplit(project.name)}
        disabled={isSplitFull}
        title={isSplitFull ? `Máximo ${MAX_SPLITS} splits` : "Shell nuevo al lado de la terminal con foco"}
      >
        <Columns2 size={12} strokeWidth={2} aria-hidden />
        Split <Kbd>⌘D</Kbd>
      </button>
    </div>
  );
}
