import { ArrowLeft, Bot, BotMessageSquare, FolderGit2, Info, Keyboard, Paintbrush, User, type LucideIcon } from "lucide-react";

import { useJig, type SettingsSection } from "../store";
import { AboutSection, AppearanceSection, ShortcutsSection } from "./GeneralSections";
import { ClaudeSection } from "./ClaudeSection";
import { ProfileSection } from "./ProfileSection";
import { ProjectsSection } from "./ProjectsSection";
import { BotsSection } from "./BotsSection";
import "./settings.css";

const SECTIONS: Array<{ id: SettingsSection; label: string; icon: LucideIcon }> = [
  { id: "profile", label: "Perfil", icon: User },
  { id: "projects", label: "Proyectos", icon: FolderGit2 },
  { id: "bots", label: "Bots", icon: BotMessageSquare },
  { id: "claude", label: "Claude y MCP", icon: Bot },
  { id: "appearance", label: "Apariencia", icon: Paintbrush },
  { id: "shortcuts", label: "Atajos", icon: Keyboard },
  { id: "about", label: "Acerca de Jig", icon: Info },
];

export function Settings() {
  const section = useJig((s) => s.settingsSection);
  const openSettings = useJig((s) => s.openSettings);
  const closeSettings = useJig((s) => s.closeSettings);

  return (
    <section className="workspace settings" aria-label="Ajustes">
      <header className="project-header" data-tauri-drag-region>
        <button type="button" className="back-btn" onClick={closeSettings}>
          <ArrowLeft size={15} strokeWidth={1.75} aria-hidden />
          Volver
        </button>
        <h1 className="settings-title">Ajustes</h1>
      </header>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Secciones">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`settings-nav-item ${section === id ? "is-active" : ""}`}
              aria-current={section === id ? "page" : undefined}
              onClick={() => openSettings(id)}
            >
              <Icon size={15} strokeWidth={1.75} aria-hidden />
              {label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {section === "profile" && <ProfileSection />}
          {section === "projects" && <ProjectsSection />}
          {section === "bots" && <BotsSection />}
          {section === "claude" && <ClaudeSection />}
          {section === "appearance" && <AppearanceSection />}
          {section === "shortcuts" && <ShortcutsSection />}
          {section === "about" && <AboutSection />}
        </div>
      </div>
    </section>
  );
}
