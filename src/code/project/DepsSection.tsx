import { useState } from "react";
import { PackageSearch, ShieldCheck, Wand2 } from "lucide-react";

import { depsAudit, depsOutdated, errorText, type DepGroup, type Project } from "../../api";
import { askClaude } from "../../lib/askClaude";
import { LogViewer } from "../../ui/LogViewer";
import { Spinner } from "../../ui/primitives";
import { clip, Note, Section } from "./shared";

const BUMP_LABEL = { major: "mayor", minor: "menor", patch: "parche", other: "otra" } as const;

function groupName(g: DepGroup): string {
  return `${g.dir || "raíz"} · ${g.ecosystem}`;
}

/** Dependencias desactualizadas y auditoría de seguridad, con las herramientas que ya tenés. */
export function DepsSection({ project }: { project: Project }) {
  const [groups, setGroups] = useState<DepGroup[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<DepGroup | null>(null);

  const check = () => {
    setIsLoading(true);
    setError(null);
    depsOutdated(project.path)
      .then(setGroups)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setIsLoading(false));
  };

  const updateWithClaude = (g: DepGroup) => {
    const list = g.packages.map((p) => `- ${p.name}: ${p.current} → ${p.latest} (${BUMP_LABEL[p.bump]})`).join("\n");
    askClaude(
      project,
      `En ${g.path} hay dependencias de ${g.ecosystem} desactualizadas:\n\n${list}\n\nActualizá primero las de parche y menores, corré los tests y el build. Para las versiones mayores, revisá los breaking changes y proponeme un plan antes de tocarlas.`,
    );
  };

  const outdated = groups?.reduce((n, g) => n + g.packages.length, 0) ?? 0;
  return (
    <Section
      title="Dependencias"
      badge={groups ? <span className={`pv-badge tabular ${outdated > 0 ? "is-warn" : ""}`}>{outdated} para actualizar</span> : null}
      isInitiallyOpen={false}
      actions={
        <button type="button" className="btn is-small btn-ghost" onClick={check} disabled={isLoading}>
          {isLoading ? <Spinner size={11} /> : <PackageSearch size={12} aria-hidden />}
          {groups ? "Volver a revisar" : "Revisar"}
        </button>
      }
    >
      {!groups && !isLoading && !error && (
        <Note>Corre `npm outdated` / `go list -m -u` en el proyecto y sus subcarpetas. Puede tardar un rato.</Note>
      )}
      {isLoading && <Note>Revisando… (go consulta el proxy de módulos)</Note>}
      {error && <Note tone="error">{error}</Note>}
      {groups?.length === 0 && <Note>No encontré package.json ni go.mod.</Note>}
      {groups?.map((g) => (
        <div key={`${g.path}:${g.ecosystem}`} className="deps-group">
          <div className="deps-head">
            <span className="deps-name">{groupName(g)}</span>
            <span className="pv-sub tabular">{g.packages.length === 0 && !g.error ? "al día" : `${g.packages.length}`}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Auditoría de seguridad"
              title={g.ecosystem === "go" ? "govulncheck (si está instalado)" : `${g.ecosystem} audit`}
              onClick={() => setAudit(g)}
            >
              <ShieldCheck size={14} strokeWidth={1.75} aria-hidden />
            </button>
            {g.packages.length > 0 && (
              <button type="button" className="icon-btn" aria-label="Pedirle a Claude que actualice" title="Pedirle a Claude que actualice" onClick={() => updateWithClaude(g)}>
                <Wand2 size={14} strokeWidth={1.75} aria-hidden />
              </button>
            )}
          </div>
          {g.error && <Note tone="error">{g.error}</Note>}
          {g.packages.map((p) => (
            <div key={p.name} className="dep-row">
              <span className="mono truncate" title={p.name}>
                {p.name}
              </span>
              <span className="mono pv-sub tabular">
                {p.current} → {p.latest}
              </span>
              <span className={`bump is-${p.bump}`}>{BUMP_LABEL[p.bump]}</span>
            </div>
          ))}
        </div>
      ))}
      {audit && (
        <LogViewer
          title={`Auditoría · ${groupName(audit)}`}
          subtitle={audit.path}
          load={() => depsAudit(audit.path, audit.ecosystem)}
          onSend={(report) => {
            void askClaude(project, `Resultado de la auditoría de seguridad de ${audit.ecosystem} en ${audit.path}:\n\n\`\`\`\n${clip(report)}\n\`\`\`\n\nPriorizá lo que afecta al código de verdad y proponé cómo arreglarlo.`).then((ok) => ok && setAudit(null));
          }}
          onClose={() => setAudit(null)}
        />
      )}
    </Section>
  );
}
