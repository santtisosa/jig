import { useEffect, useState } from "react";

import { useGithub } from "../github";
import { initialsOf, useProfile } from "../profile";
import { Popover } from "../ui/Popover";
import { AccountMenu } from "./AccountMenu";

/** Foto de GitHub si hay sesión con `gh`; si no (o si no carga), las iniciales. */
export function Avatar({ size = 26 }: { size?: number }) {
  const profile = useProfile((s) => s.profile);
  const avatarUrl = useGithub((s) => s.summary?.avatar_url);
  // Recuerda qué URL falló: una URL nueva (otra cuenta, otro tamaño) se vuelve a intentar.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const hasFailed = failedUrl === avatarUrl;
  const style = { width: size, height: size, fontSize: size * 0.4 };
  if (avatarUrl && !hasFailed) {
    return (
      <img
        className="avatar is-photo"
        style={style}
        src={`${avatarUrl}${avatarUrl.includes("?") ? "&" : "?"}s=${size * 2}`}
        alt=""
        onError={() => setFailedUrl(avatarUrl)}
      />
    );
  }
  return (
    <span className="avatar" style={style} aria-hidden>
      {initialsOf(profile)}
    </span>
  );
}

export function ProfileButton() {
  const profile = useProfile((s) => s.profile);
  const load = useProfile((s) => s.load);
  const github = useGithub((s) => s.summary);
  const loadGithub = useGithub((s) => s.loadSummary);
  useEffect(load, [load]);
  useEffect(() => loadGithub(), [loadGithub]);

  return (
    <div className="account-menu">
      <Popover
        label="Cuenta de Claude y ajustes"
        width={260}
        trigger={({ isOpen, toggle }) => (
          <button
            type="button"
            className="profile-btn"
            onClick={toggle}
            title="Cuenta de Claude y ajustes"
            aria-label="Cuenta de Claude y ajustes"
            aria-haspopup="menu"
            aria-expanded={isOpen}
          >
            <Avatar />
            <span className="profile-text">
              <span className="profile-name truncate">{github?.name ?? profile?.name ?? "Tu perfil"}</span>
              <span className="profile-sub truncate">
                {github ? `@${github.login}` : (profile?.email ?? "Configurá git para verlo acá")}
              </span>
            </span>
          </button>
        )}
      >
        {(close) => <AccountMenu onClose={close} />}
      </Popover>
    </div>
  );
}
