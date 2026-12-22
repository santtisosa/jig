import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CircleAlert, CircleCheck, FolderPlus } from "lucide-react";

import { errorText } from "../api";
import { updateProjects } from "../bots/actions";
import { openLink } from "../lib/openLink";
import { basename } from "../lib/paths";
import { useProfile } from "../profile";
import { AsciiLogo } from "../ui/AsciiLogo";
import { Kbd, Spinner } from "../ui/primitives";
import { toast } from "../ui/toast";
import "./welcome.css";

const CLAUDE_INSTALL_URL = "https://code.claude.com/docs/en/setup";

/** `api`, y si ya hay uno, `api 2`: el nombre identifica al proyecto en Jig. */
function freeName(path: string, taken: readonly string[]): string {
  const base = basename(path);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base} ${n}`)) return `${base} ${n}`;
}

/** Primer arranque: si falta Claude Code lo dice, y el resto es elegir carpetas. */
export function Welcome() {
  const profile = useProfile((s) => s.profile);
  const load = useProfile((s) => s.load);
  const [isAdding, setIsAdding] = useState(false);
  useEffect(load, [load]);

  const add = async () => {
    setIsAdding(true);
    try {
      const picked = await openDialog({ directory: true, multiple: true, title: "Elegí las carpetas de tus proyectos" });
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (paths.length === 0) return;
      await updateProjects((list) =>
        paths.reduce(
          (all, path) => (all.some((p) => p.path === path) ? all : [...all, { name: freeName(path, all.map((p) => p.name)), path }]),
          list,
        ),
      );
    } catch (e) {
      toast.error("No pude agregar los proyectos", errorText(e));
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <section className="workspace welcome" data-tauri-drag-region>
      <div className="welcome-body">
        <AsciiLogo />
        <h1>Agregá tus proyectos</h1>
        <p className="welcome-lead">
          Cada carpeta abre su propia terminal con Claude, y Jig te muestra en qué está cada una y qué cambió. No hace falta
          cuenta: usa el Claude Code que ya tenés.
        </p>
        <p className="welcome-check" role="status">
          {!profile ? (
            <>
              <Spinner size={13} /> Buscando Claude Code…
            </>
          ) : profile.claude_version ? (
            <>
              <CircleCheck size={15} strokeWidth={1.75} className="is-ok" aria-hidden /> Claude Code {profile.claude_version.split(" ")[0]}
            </>
          ) : (
            <>
              <CircleAlert size={15} strokeWidth={1.75} className="is-missing" aria-hidden /> No encontré Claude Code.
              <button type="button" onClick={() => openLink(CLAUDE_INSTALL_URL)}>
                Cómo instalarlo
              </button>
            </>
          )}
        </p>
        <button type="button" className="btn btn-primary welcome-add" onClick={() => void add()} disabled={isAdding} autoFocus>
          <FolderPlus size={15} strokeWidth={1.75} aria-hidden />
          Elegir carpetas…
        </button>
        <p className="welcome-hint">
          Podés elegir varias a la vez. Después, <Kbd>⌘K</Kbd> busca proyectos, archivos y acciones.
        </p>
      </div>
    </section>
  );
}
