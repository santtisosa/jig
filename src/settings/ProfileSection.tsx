import { useEffect } from "react";

import { useGit, workRepos } from "../gitStore";
import { allFiles } from "../lib/gitStatus";
import { useProfile } from "../profile";
import { Avatar } from "../sidebar/ProfileButton";
import { useGithub } from "../github";
import { GithubCard } from "./GithubCard";
import { useJig } from "../store";

function Fact({ label, value, isMono = false }: { label: string; value: string | null; isMono?: boolean }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd className={isMono ? "mono" : undefined}>{value ?? <span className="muted">No configurado</span>}</dd>
    </div>
  );
}

export function ProfileSection() {
  const profile = useProfile((s) => s.profile);
  const error = useProfile((s) => s.error);
  const load = useProfile((s) => s.load);
  const config = useJig((s) => s.config);
  const byProject = useGit((s) => s.byProject);
  const github = useGithub((s) => s.summary);
  useEffect(load, [load]);

  const projects = config?.projects ?? [];
  const withChanges = projects.filter((p) => allFiles(workRepos(byProject[p.name])).length > 0);
  // "Todo commiteado" solo si se pudo leer git en al menos un proyecto y en ninguno falló.
  const readRepos = projects.filter((p) => (byProject[p.name]?.repos?.length ?? 0) > 0).length;
  const failed = projects.filter(({ name }) => {
    const git = byProject[name];
    return git?.error || git?.followedError || workRepos(git).some((r) => r.error);
  }).length;
  // Sin repetir: dos proyectos pueden estar trabajando en el mismo worktree.
  const pendingFiles = new Set(projects.flatMap((p) => allFiles(workRepos(byProject[p.name])).map((f) => f.path))).size;

  return (
    <div className="settings-page">
      <div className="profile-hero">
        <Avatar size={64} />
        <div>
          <h2>{github?.name ?? profile?.name ?? "Sin nombre"}</h2>
          <p className="muted">
            {[github && `@${github.login}`, profile?.email].filter(Boolean).join(" · ") || "Sin email"}
          </p>
        </div>
      </div>
      {error && <p className="form-error">No pude leer tu perfil: {error}</p>}

      <p className="profile-summary">
        {projects.length} {projects.length === 1 ? "proyecto" : "proyectos"} en {config?.groups.length ?? 0}{" "}
        {config?.groups.length === 1 ? "grupo" : "grupos"}.{" "}
        {withChanges.length > 0
          ? `${withChanges.length} con cambios sin commitear (${pendingFiles} ${pendingFiles === 1 ? "archivo" : "archivos"}).`
          : readRepos > 0 && failed === 0
            ? "Todo commiteado."
            : ""}
        {failed > 0 && ` En ${failed} no pude leer git.`}
      </p>

      <h3 className="settings-h3">GitHub</h3>
      <GithubCard />

      <h3 className="settings-h3">Identidad y entorno</h3>
      <dl className="facts">
        <Fact label="Nombre (git)" value={profile?.name ?? null} />
        <Fact label="Email (git)" value={profile?.email ?? null} />
        <Fact label="Claude Code" value={profile?.claude_version ?? null} isMono />
        <Fact label="Shell" value={profile?.shell ?? null} isMono />
        <Fact label="Carpeta personal" value={profile?.home ?? null} isMono />
      </dl>
      <p className="settings-help">
        Jig no tiene cuentas: tu nombre y email salen de <code>git config --global user.name</code> y{" "}
        <code>user.email</code>. Cambialos ahí y reabrí Jig.
      </p>
    </div>
  );
}
