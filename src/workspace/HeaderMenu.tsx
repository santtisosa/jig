import { useCallback, useEffect, useRef, useState } from "react";
import { ArchiveRestore, Copy, FolderOpen, MessagesSquare, MoreHorizontal, RotateCw, type LucideIcon } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { agentOf } from "../agentKind";
import { errorText, type Project } from "../api";
import { useGit } from "../gitStore";
import { guardRestart } from "../lib/guardRestart";
import { portsOf, usePorts } from "../ports";
import { useJig } from "../store";
import { IconButton } from "../ui/primitives";
import { SectionTitle } from "../ui/SectionTitle";
import { toast } from "../ui/toast";
import { CheckpointPicker } from "./CheckpointPicker";
import { PortRow } from "./HeaderIndicators";
import { SessionPicker } from "./SessionPicker";

type View = "menu" | "sessions" | "checkpoints";

interface MenuItem {
  label: string;
  icon: LucideIcon;
  run: () => void;
  /** Lleva a otra lista en vez de hacer algo y cerrar. */
  isNested?: boolean;
}

/** Todo lo del proyecto que se usa de a ratos. El punto en el botón = hay un servidor local corriendo. */
export function HeaderMenu({ project }: { project: Project }) {
  const [openView, setView] = useState<View | null>(null);
  // Con Codex, elegir una conversación de Claude relanzaría Codex: esa lista no se muestra.
  const view = openView === "sessions" && agentOf(project) === "codex" ? null : openView;
  const anchorRef = useRef<HTMLSpanElement>(null);
  // El foco entra en lo que se abre y, al cerrar, vuelve al botón ⋯ (si seguía adentro).
  useEffect(() => {
    if (view) anchorRef.current?.querySelector<HTMLElement>(".branch-picker button")?.focus();
  }, [view]);
  const close = useCallback(() => {
    if (anchorRef.current?.contains(document.activeElement)) anchorRef.current.querySelector("button")?.focus();
    setView(null);
  }, []);
  const repos = useGit((s) => s.byProject[project.name]?.repos);
  const [chosen, setChosen] = useState<string | null>(null);
  // Varios repos: por defecto el que tiene cambios; en la lista se elige otro.
  const repo = repos?.find((r) => r.root === chosen) ?? repos?.find((r) => r.files.length > 0) ?? repos?.[0];
  const ports = portsOf(usePorts((s) => s.all), project.path);
  return (
    <span ref={anchorRef} className="branch-anchor header-menu">
      <IconButton
        icon={MoreHorizontal}
        label={ports.length > 0 ? `Más del proyecto (${ports.length} ${ports.length === 1 ? "servidor" : "servidores"} corriendo)` : "Más del proyecto"}
        isActive={view !== null}
        onClick={() => setView(view ? null : "menu")}
      />
      {ports.length > 0 && <span className="header-menu-live" aria-hidden />}
      {view === "menu" && <Menu project={project} hasRepo={repo !== undefined} onView={setView} onClose={close} />}
      {view === "sessions" && <SessionPicker project={project} onClose={close} />}
      {view === "checkpoints" && repo && repos && (
        <CheckpointPicker
          key={repo.root}
          project={project}
          repoRoot={repo.root}
          repos={repos.map((r) => r.root)}
          onChooseRepo={setChosen}
          onClose={close}
        />
      )}
    </span>
  );
}

interface MenuProps {
  project: Project;
  hasRepo: boolean;
  onView: (view: View) => void;
  onClose: () => void;
}

function Menu({ project, hasRepo, onView, onClose }: MenuProps) {
  const restartProject = useJig((s) => s.restartProject);
  const ports = portsOf(usePorts((s) => s.all), project.path);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".header-menu")) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const items: MenuItem[] = [
    // Con Codex, elegir una abriría Claude en su terminal.
    ...(agentOf(project) === "claude"
      ? [{ label: "Conversaciones de Claude…", icon: MessagesSquare, run: () => onView("sessions"), isNested: true }]
      : []),
    ...(hasRepo ? [{ label: "Checkpoints…", icon: ArchiveRestore, run: () => onView("checkpoints"), isNested: true }] : []),
    {
      label: "Mostrar en Finder",
      icon: FolderOpen,
      run: () => void revealItemInDir(project.path).catch((e: unknown) => toast.error("No pude abrir Finder", errorText(e))),
    },
    {
      label: "Copiar ruta",
      icon: Copy,
      run: () =>
        void navigator.clipboard
          .writeText(project.path)
          .then(() => toast.ok("Ruta copiada", project.path))
          .catch((e: unknown) => toast.error("No pude copiar la ruta", errorText(e))),
    },
    {
      label: "Relanzar las terminales",
      icon: RotateCw,
      run: () => guardRestart(project.name, () => restartProject(project.name)),
    },
  ];
  return (
    <div className="branch-picker header-menu-pop" role="dialog" aria-label={`Más de ${project.name}`}>
      {items.map(({ label, icon: Icon, run, isNested }) => (
        <button
          key={label}
          type="button"
          className="bot-menu-item has-icon"
          onClick={() => {
            if (!isNested) onClose();
            run();
          }}
        >
          <Icon size={14} strokeWidth={1.75} aria-hidden />
          <span>{label}</span>
        </button>
      ))}
      {ports.length > 0 && (
        <div className="header-menu-ports">
          <SectionTitle count={ports.length}>Servidores locales</SectionTitle>
          {ports.map((p) => (
            <PortRow key={`${p.pid}:${p.port}`} port={p} project={project} />
          ))}
        </div>
      )}
    </div>
  );
}
