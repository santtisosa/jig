import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { errorText, type Project } from "../api";
import { basename, dirname } from "../lib/paths";
import { fileActions } from "../palette/itemActions";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { createEntry, draftsInside, nameProblem, renameEntry, trashEntry } from "./fileOps";

export type FileMenuMode = "menu" | "new-file" | "new-dir" | "rename" | "trash";

export interface FileMenuState {
  x: number;
  y: number;
  /** Sobre qué se abrió; la raíz del proyecto solo permite crear. */
  path: string;
  isDir: boolean;
  mode: FileMenuMode;
}

const WIDTH = 232;
/** Alto del menú más largo: cerca del borde de abajo se corre para arriba. */
const MAX_HEIGHT = 250;
const EDGE = 8;

/** Menú del árbol: crear, renombrar, Papelera y las acciones de archivo de ⌘K. */
export function FileMenu({ project, menu, onClose }: { project: Project; menu: FileMenuState; onClose: () => void }) {
  const [mode, setMode] = useState(menu.mode);
  const ref = useRef<HTMLDivElement>(null);
  const isRoot = menu.path === project.path;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("mousedown", onDown);
      // Si el foco ya se fue a otro lado (la paleta, la terminal), no se lo saca.
      if (document.activeElement === document.body && previous?.isConnected) previous.focus();
    };
  }, [onClose]);
  // Cada paso arranca con el foco en lo primero (el campo, o la primera opción).
  useEffect(() => ref.current?.querySelector<HTMLElement>("input, button")?.focus(), [mode]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1);
    items[(at + items.length) % items.length]?.focus();
  };

  // ⌘K con el menú abierto: el foco pasa a la paleta y el menú se cierra.
  const onBlur = (e: React.FocusEvent) => {
    if (e.relatedTarget && !ref.current?.contains(e.relatedTarget)) onClose();
  };

  const style = {
    position: "fixed" as const,
    width: WIDTH,
    left: Math.max(EDGE, Math.min(menu.x, window.innerWidth - WIDTH - EDGE)),
    top: Math.max(EDGE, Math.min(menu.y, window.innerHeight - MAX_HEIGHT - EDGE)),
  };
  // Portal: la lista del árbol recorta lo que sobresale.
  return createPortal(
    <div ref={ref} className="popover file-menu" style={style} role="menu" aria-label={`Acciones de ${basename(menu.path)}`} onKeyDown={onKeyDown} onBlur={onBlur} onContextMenu={(e) => e.preventDefault()}>
      {mode === "menu" && (
        <div className="bot-menu">
          <Item onClick={() => setMode("new-file")}>Nuevo archivo…</Item>
          <Item onClick={() => setMode("new-dir")}>Nueva carpeta…</Item>
          {!isRoot && <Item onClick={() => setMode("rename")} keys="F2">Cambiar nombre…</Item>}
          <hr />
          {fileActions(menu.path)
            .filter((a) => !isRoot || a.id !== "mention")
            .map((a) => (
              <Item key={a.id} onClick={() => { onClose(); a.run(); }}>{a.label}</Item>
            ))}
          {!isRoot && (
            <>
              <hr />
              <Item onClick={() => setMode("trash")} isDanger keys="⌘⌫">Mandar a la Papelera…</Item>
            </>
          )}
        </div>
      )}
      {mode === "trash" && <ConfirmTrash path={menu.path} onClose={onClose} />}
      {(mode === "new-file" || mode === "new-dir" || mode === "rename") && (
        <NameForm project={project} menu={menu} mode={mode} onClose={onClose} />
      )}
    </div>,
    document.body,
  );
}

function Item({ children, onClick, isDanger, keys }: { children: string; onClick: () => void; isDanger?: boolean; keys?: string }) {
  return (
    <button type="button" role="menuitem" className={`bot-menu-item ${isDanger ? "is-danger" : ""}`} onClick={onClick}>
      {children}
      {keys && <kbd className="kbd">{keys}</kbd>}
    </button>
  );
}

function ConfirmTrash({ path, onClose }: { path: string; onClose: () => void }) {
  const name = basename(path);
  const unsaved = draftsInside(path).length;
  const confirm = () => {
    onClose();
    trashEntry(path)
      .then(() => toast.ok(`${name} está en la Papelera`, "Lo recuperás desde Finder."))
      .catch((e: unknown) => toast.error(`No pude borrar ${name}`, errorText(e)));
  };
  return (
    <div className="bot-menu">
      <p className="bot-menu-note">
        ¿Mandar {name} a la Papelera?
        {unsaved > 0 && ` Se pierden los cambios sin guardar de ${unsaved === 1 ? "un archivo" : `${unsaved} archivos`}.`}
      </p>
      {/* Cancelar primero: es lo que recibe el foco. */}
      <Item onClick={onClose}>Cancelar</Item>
      <Item onClick={confirm} isDanger>Mandar a la Papelera</Item>
    </div>
  );
}

interface NameFormProps {
  project: Project;
  menu: FileMenuState;
  mode: "new-file" | "new-dir" | "rename";
  onClose: () => void;
}

const FORM_LABEL = { "new-file": "Nuevo archivo", "new-dir": "Nueva carpeta", rename: "Nombre nuevo" };

function NameForm({ project, menu, mode, onClose }: NameFormProps) {
  const isRename = mode === "rename";
  const current = basename(menu.path);
  const [name, setName] = useState(isRename ? current : "");
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Crear sobre un archivo = al lado de él.
  const dir = isRename || !menu.isDir ? dirname(menu.path) : menu.path;

  useEffect(() => {
    // Renombrar un archivo: queda elegido el nombre sin la extensión, como en Finder.
    const dot = current.lastIndexOf(".");
    if (isRename) inputRef.current?.setSelectionRange(0, !menu.isDir && dot > 0 ? dot : current.length);
  }, [isRename, current, menu.isDir]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    const problem = nameProblem(clean, !isRename);
    if (problem) return setError(problem);
    if (isRename && clean === current) return onClose();
    const target = `${dir}/${clean}`;
    setIsBusy(true);
    try {
      if (isRename) await renameEntry(menu.path, target);
      else {
        await createEntry(target, mode === "new-dir");
        const s = useJig.getState();
        if (dir !== project.path) s.toggleDir(project.name, dir, true);
        if (mode === "new-file") s.openTab(project.name, { path: target, mode: "edit" });
        else s.toggleDir(project.name, target, true);
      }
      onClose();
    } catch (err) {
      setError(errorText(err));
      setIsBusy(false);
    }
  };

  return (
    <form className="file-menu-form" onSubmit={(e) => void submit(e)}>
      <label>
        {FORM_LABEL[mode]}
        {!isRename && <span className="truncate"> en {dir === project.path ? project.name : basename(dir)}</span>}
        <input
          ref={inputRef}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          placeholder={mode === "new-dir" ? "componentes" : "src/nuevo.ts"}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error !== null}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary is-small" disabled={isBusy}>
        {isRename ? "Cambiar nombre" : "Crear"} <kbd className="kbd">↵</kbd>
      </button>
    </form>
  );
}
