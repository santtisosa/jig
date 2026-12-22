import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AtSign,
  Copy,
  FolderOpen,
  GitFork,
  MessageSquarePlus,
  RotateCw,
  Settings2,
  SquarePen,
  CopyPlus,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import type { Project } from "../api";
import { duplicateBot, removeBot } from "../bots/actions";
import { mentionInClaude } from "../code/mention";
import { guardRestart } from "../lib/guardRestart";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { isJigWorktree, removeWorktreeAgent } from "../workspace/worktrees";

/**
 * Acción de un ítem de la paleta (el Action Panel de Raycast: ⌘K sobre lo elegido).
 * La primera es la secundaria (⌘↵); la primaria es abrir el ítem (↵).
 */
export interface ItemAction {
  id: string;
  /** «Verbo sustantivo», como en Raycast: «Copiar ruta», «Mostrar en Finder». */
  label: string;
  icon: LucideIcon;
  /** Atajo que la ejecuta con el panel abierto. Los mismos en todos los ítems (ver ACTION_KEYS). */
  shortcut?: string;
  /** Va en la sección «Peligro» y pide confirmar con un segundo ↵. */
  isDanger?: boolean;
  run: () => void;
}

/** Atajos comunes del panel de acciones, iguales en todo Jig (convención de Raycast). */
export const ACTION_KEYS = {
  copyPath: "⌘⇧C",
  reveal: "⌘⇧O",
  edit: "⌘E",
  duplicate: "⌘⇧D",
  refresh: "⌘R",
  remove: "⌃X",
} as const;

const copy = (text: string, what: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.ok(`${what} copiada`, text))
    .catch((e: unknown) => toast.error(`No pude copiar la ${what.toLowerCase()}`, String(e)));

const reveal = (path: string) =>
  void revealItemInDir(path).catch((e: unknown) => toast.error("No pude mostrarlo en Finder", String(e)));

/** Defer: la acción abre otra paleta o vista, y la paleta actual se está cerrando. */
const later = (fn: () => void) => () => setTimeout(fn, 0);

export function projectActions(project: Project): ItemAction[] {
  const s = useJig.getState();
  if (project.bot) return botActions(project);
  const actions: ItemAction[] = [
    {
      id: "new-worktree",
      label: "Nuevo agente en worktree…",
      icon: GitFork,
      run: later(() => {
        useJig.getState().activate(project.name);
        useJig.getState().openPalette("worktree");
      }),
    },
    { id: "copy-path", label: "Copiar ruta", icon: Copy, shortcut: ACTION_KEYS.copyPath, run: () => copy(project.path, "Ruta") },
    { id: "reveal", label: "Mostrar en Finder", icon: FolderOpen, shortcut: ACTION_KEYS.reveal, run: () => reveal(project.path) },
    {
      id: "restart",
      label: "Relanzar terminales",
      icon: RotateCw,
      shortcut: ACTION_KEYS.refresh,
      run: () => guardRestart(project.name, () => s.restartProject(project.name)),
    },
    { id: "edit", label: "Editar proyectos", icon: Settings2, shortcut: ACTION_KEYS.edit, run: () => s.openSettings("projects") },
  ];
  if (isJigWorktree(project)) {
    actions.push({
      id: "remove-worktree",
      label: "Quitar worktree",
      icon: Trash2,
      shortcut: ACTION_KEYS.remove,
      isDanger: true,
      run: () => void removeWorktreeAgent(project),
    });
  }
  return actions;
}

function botActions(bot: Project): ItemAction[] {
  const s = useJig.getState();
  return [
    {
      id: "new-chat",
      label: "Nueva conversación",
      icon: MessageSquarePlus,
      run: () => {
        s.activate(bot.name);
        guardRestart(bot.name, () => s.restartClaude(bot.name));
      },
    },
    { id: "edit", label: "Configurar bot", icon: SquarePen, shortcut: ACTION_KEYS.edit, run: () => s.openBot(bot.name, "config") },
    {
      id: "duplicate",
      label: "Duplicar bot",
      icon: CopyPlus,
      shortcut: ACTION_KEYS.duplicate,
      run: () =>
        void duplicateBot(bot)
          .then((name) => useJig.getState().openBot(name, "config"))
          .catch((e: unknown) => toast.error(`No pude duplicar ${bot.name}`, String(e))),
    },
    { id: "reveal", label: "Mostrar carpeta en Finder", icon: FolderOpen, shortcut: ACTION_KEYS.reveal, run: () => reveal(bot.path) },
    {
      id: "remove",
      label: "Quitar de Jig",
      icon: Trash2,
      shortcut: ACTION_KEYS.remove,
      isDanger: true,
      run: () => void removeBot(bot.name).catch((e: unknown) => toast.error(`No pude quitar ${bot.name}`, String(e))),
    },
  ];
}

export function fileActions(absolutePath: string): ItemAction[] {
  return [
    { id: "mention", label: "Mencionar en Claude", icon: AtSign, run: later(() => mentionInClaude(absolutePath)) },
    { id: "copy-path", label: "Copiar ruta", icon: Copy, shortcut: ACTION_KEYS.copyPath, run: () => copy(absolutePath, "Ruta") },
    { id: "reveal", label: "Mostrar en Finder", icon: FolderOpen, shortcut: ACTION_KEYS.reveal, run: () => reveal(absolutePath) },
  ];
}

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "shiftKey" | "altKey" | "ctrlKey">;
type Modifier = Exclude<keyof KeyLike, "key">;

const KEY_GLYPHS: Record<string, Modifier> = { "⌘": "metaKey", "⇧": "shiftKey", "⌥": "altKey", "⌃": "ctrlKey" };

/** ¿El evento es este atajo («⌘⇧C», «⌃X»)? Los modificadores tienen que coincidir exactos. */
export function matchesShortcut(e: KeyLike, shortcut: string): boolean {
  const glyphs = [...shortcut];
  const key = glyphs.filter((g) => !(g in KEY_GLYPHS)).join("");
  const wanted = new Set(glyphs.filter((g) => g in KEY_GLYPHS));
  const modifiersMatch = Object.entries(KEY_GLYPHS).every(([glyph, prop]) => Boolean(e[prop]) === wanted.has(glyph));
  return modifiersMatch && e.key.toLowerCase() === key.toLowerCase();
}
