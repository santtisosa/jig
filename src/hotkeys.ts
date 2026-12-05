import { useEffect } from "react";

import { acknowledge } from "./agent";
import { orderedProjects } from "./sidebar/Sidebar";
import { useJig } from "./store";

/**
 * Atajos globales. Se escuchan en captura para ganarle a xterm y a Monaco:
 * ⌘K dentro de la terminal tiene que abrir la búsqueda, no llegar a Claude.
 */
export function useGlobalHotkeys(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const s = useJig.getState();
      const projects = s.config ? orderedProjects(s.config) : [];
      const go = (index: number) => {
        const target = projects[(index + projects.length) % projects.length];
        if (target) s.activate(target.name);
      };
      const handled = () => {
        e.preventDefault();
        e.stopPropagation();
      };

      if (e.key === "Escape" && s.route === "settings" && !s.isPaletteOpen) {
        // No robar el Esc a un input de Ajustes que lo esté usando.
        if (!(e.target instanceof HTMLInputElement)) {
          s.closeSettings();
          return handled();
        }
      }
      if (e.ctrlKey && e.key === "Tab") {
        const current = projects.findIndex((p) => p.name === s.activeProject);
        go(current + (e.shiftKey ? -1 : 1));
        return handled();
      }
      if (!e.metaKey || e.altKey || e.ctrlKey) return;

      const key = e.key.toLowerCase();
      if (key === "k" && !e.shiftKey) {
        if (s.isPaletteOpen) s.closePalette();
        else s.openPalette("all");
        return handled();
      }
      if (key === "p" && !e.shiftKey) {
        s.openPalette("files");
        return handled();
      }
      if (key === "b") {
        s.setLayout({ isSidebarOpen: !s.layout.isSidebarOpen });
        return handled();
      }
      if (key === "j") {
        s.setLayout({ isCodeOpen: !s.layout.isCodeOpen });
        return handled();
      }
      if (key === ",") {
        s.openSettings();
        return handled();
      }
      if (/^[1-9]$/.test(e.key)) {
        go(Number(e.key) - 1);
        return handled();
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  // Mirar un proyecto (o volver a la ventana sobre él) apaga su aviso de "te necesita".
  useEffect(() => {
    const clear = () => {
      const { activeProject, route } = useJig.getState();
      if (activeProject && route === "workspace" && document.hasFocus()) acknowledge(activeProject);
    };
    const unsubscribe = useJig.subscribe((s, prev) => {
      if (s.activeProject !== prev.activeProject || s.route !== prev.route) clear();
    });
    window.addEventListener("focus", clear);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", clear);
    };
  }, []);
}
