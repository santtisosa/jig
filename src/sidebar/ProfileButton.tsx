import { useEffect } from "react";

import { initialsOf, useProfile } from "../profile";
import { useJig } from "../store";

export function Avatar({ size = 26 }: { size?: number }) {
  const profile = useProfile((s) => s.profile);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden>
      {initialsOf(profile)}
    </span>
  );
}

export function ProfileButton() {
  const profile = useProfile((s) => s.profile);
  const load = useProfile((s) => s.load);
  const openSettings = useJig((s) => s.openSettings);
  useEffect(load, [load]);

  return (
    <button type="button" className="profile-btn" onClick={() => openSettings("profile")}>
      <Avatar />
      <span className="profile-text">
        <span className="profile-name truncate">{profile?.name ?? "Tu perfil"}</span>
        <span className="profile-sub truncate">{profile?.email ?? "Configurá git para verlo acá"}</span>
      </span>
    </button>
  );
}
