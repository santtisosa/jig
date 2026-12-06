//! Salud de dependencias con las herramientas que ya tenés: `npm/pnpm outdated`
//! y `go list -m -u` (desactualizadas), y `npm audit` / `govulncheck`
//! (vulnerabilidades) solo cuando lo pedís. Nada se manda a servicios de Jig.
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tasks::{package_manager, project_dirs};
use crate::tools::{run_full, tail_chars, tool};

const NPM_HINT: &str = "Instalá Node (incluye npm).";
const GO_HINT: &str = "Instalá Go desde go.dev o con `brew install go`.";
const OUTDATED_TIMEOUT: Duration = Duration::from_secs(120);
const AUDIT_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_AUDIT_CHARS: usize = 60_000;

#[derive(Debug, Serialize, PartialEq)]
pub struct Outdated {
    pub name: String,
    pub current: String,
    pub latest: String,
    /// major | minor | patch | other
    pub bump: String,
}

#[derive(Debug, Serialize)]
pub struct DepGroup {
    /// Subcarpeta ("" = raíz del proyecto).
    pub dir: String,
    pub path: String,
    /// npm | pnpm | yarn | bun | go
    pub ecosystem: String,
    pub packages: Vec<Outdated>,
    pub error: Option<String>,
}

fn version_parts(v: &str) -> Vec<u64> {
    v.trim_start_matches(['v', '^', '~', '='])
        .split(['.', '-', '+'])
        .take(3)
        .map(|p| p.parse().unwrap_or(0))
        .collect()
}

/// Qué tan grande es el salto (un major puede romper cosas).
pub fn bump_of(current: &str, latest: &str) -> &'static str {
    let (a, b) = (version_parts(current), version_parts(latest));
    match (a.as_slice(), b.as_slice()) {
        ([ma, ..], [mb, ..]) if ma != mb => "major",
        ([_, na, ..], [_, nb, ..]) if na != nb => "minor",
        ([_, _, pa], [_, _, pb]) if pa != pb => "patch",
        _ => "other",
    }
}

/// `npm outdated --json` / `pnpm outdated --format json`: `{ nombre: { current, latest } }`.
fn parse_js_outdated(raw: &str) -> Result<Vec<Outdated>, String> {
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let json: Value = serde_json::from_str(raw).map_err(|e| format!("salida rara: {e}"))?;
    let mut out: Vec<Outdated> = json
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, info)| {
            // En un workspace npm devuelve una lista por paquete: alcanza con el primero.
            let info = if info.is_array() { info.get(0)? } else { info };
            let latest = info["latest"].as_str()?.to_string();
            let current = info["current"].as_str().unwrap_or("sin instalar").to_string();
            (current != latest).then(|| Outdated { bump: bump_of(&current, &latest).into(), name: name.clone(), current, latest })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// `go list -m -u -json all`: objetos JSON seguidos (no un array). Solo directas.
fn parse_go_outdated(raw: &str) -> Vec<Outdated> {
    serde_json::Deserializer::from_str(raw)
        .into_iter::<Value>()
        .filter_map(Result::ok)
        .filter(|m| !m["Main"].as_bool().unwrap_or(false) && !m["Indirect"].as_bool().unwrap_or(false))
        .filter_map(|m| {
            let latest = m["Update"]["Version"].as_str()?.to_string();
            let current = m["Version"].as_str()?.to_string();
            Some(Outdated { bump: bump_of(&current, &latest).into(), name: m["Path"].as_str()?.to_string(), current, latest })
        })
        .collect()
}

fn js_outdated(dir: &Path, pm: &str) -> Result<Vec<Outdated>, String> {
    let mut cmd = tool(pm, NPM_HINT)?;
    cmd.current_dir(dir);
    match pm {
        "pnpm" => cmd.args(["outdated", "--format", "json"]),
        "npm" => cmd.args(["outdated", "--json"]),
        _ => return Err(format!("{pm} no tiene un formato JSON estable para outdated")),
    };
    let out = run_full(cmd, None, OUTDATED_TIMEOUT)?;
    // Sale con 1 si hay algo desactualizado: se mira el JSON, no el código.
    parse_js_outdated(&out.stdout).map_err(|e| if out.stderr.trim().is_empty() { e } else { out.stderr.trim().to_string() })
}

fn go_outdated(dir: &Path) -> Result<Vec<Outdated>, String> {
    let mut cmd = tool("go", GO_HINT)?;
    cmd.current_dir(dir).args(["list", "-m", "-u", "-json", "all"]);
    let out = run_full(cmd, None, OUTDATED_TIMEOUT)?;
    if !out.ok && out.stdout.trim().is_empty() {
        return Err(out.stderr.trim().to_string());
    }
    Ok(parse_go_outdated(&out.stdout))
}

pub fn report(root: &Path) -> Vec<DepGroup> {
    let mut groups = Vec::new();
    for (name, dir) in project_dirs(root) {
        let path = dir.to_string_lossy().into_owned();
        if dir.join("package.json").is_file() {
            let pm = package_manager(&dir);
            let result = js_outdated(&dir, pm);
            groups.push(DepGroup {
                dir: name.clone(),
                path: path.clone(),
                ecosystem: pm.into(),
                error: result.as_ref().err().cloned(),
                packages: result.unwrap_or_default(),
            });
        }
        if dir.join("go.mod").is_file() {
            let result = go_outdated(&dir);
            groups.push(DepGroup {
                dir: name,
                path,
                ecosystem: "go".into(),
                error: result.as_ref().err().cloned(),
                packages: result.unwrap_or_default(),
            });
        }
    }
    groups
}

#[tauri::command]
pub async fn deps_outdated(roots: State<'_, Roots>, path: String) -> Result<Vec<DepGroup>, String> {
    let root = roots.check(&path)?;
    blocking(move || Ok(report(&root))).await
}

/// Auditoría de seguridad de una carpeta (texto para leer o pasarle a Claude).
/// `npm audit` consulta el registro de npm (lo mismo que `npm install`);
/// `govulncheck` usa la base de Go. Solo corre si la herramienta está instalada.
#[tauri::command]
pub async fn deps_audit(roots: State<'_, Roots>, path: String, ecosystem: String) -> Result<String, String> {
    let dir = roots.check(&path)?;
    blocking(move || {
        let mut cmd = match ecosystem.as_str() {
            "npm" | "pnpm" => {
                let mut cmd = tool(&ecosystem, NPM_HINT)?;
                cmd.arg("audit");
                cmd
            }
            "go" => {
                let mut cmd = tool(
                    "govulncheck",
                    "Instalalo con `go install golang.org/x/vuln/cmd/govulncheck@latest`.",
                )?;
                cmd.arg("./...");
                cmd
            }
            other => return Err(format!("no sé auditar {other}")),
        };
        cmd.current_dir(&dir);
        let out = run_full(cmd, None, AUDIT_TIMEOUT)?;
        let text = format!("{}{}", out.stdout, out.stderr);
        if text.trim().is_empty() {
            return Ok("Sin hallazgos.".into());
        }
        Ok(tail_chars(text.trim(), MAX_AUDIT_CHARS))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_bumps() {
        assert_eq!(bump_of("1.64.0", "1.65.2"), "minor");
        assert_eq!(bump_of("v0.25.2", "v0.26.0"), "minor");
        assert_eq!(bump_of("4.3.3", "4.3.5"), "patch");
        assert_eq!(bump_of("18.3.1", "19.0.0"), "major");
        assert_eq!(bump_of("sin instalar", "1.0.0"), "major");
    }

    #[test]
    fn parses_npm_and_go() {
        let npm = r#"{"react":{"current":"18.3.1","wanted":"18.3.1","latest":"19.0.0"},
                      "vite":[{"current":"5.0.0","latest":"5.1.0"}],
                      "same":{"current":"1.0.0","latest":"1.0.0"}}"#;
        let pkgs = parse_js_outdated(npm).unwrap();
        assert_eq!(pkgs.len(), 2);
        assert_eq!(pkgs[0].name, "react");
        assert_eq!(pkgs[0].bump, "major");
        assert!(parse_js_outdated("").unwrap().is_empty());
        let go = r#"{"Path":"x","Main":true}
{"Path":"cel.dev/expr","Version":"v0.25.2","Update":{"Version":"v0.26.0"},"Indirect":true}
{"Path":"github.com/a/b","Version":"v1.2.0","Update":{"Version":"v2.0.0"}}
{"Path":"github.com/c/d","Version":"v1.0.0"}"#;
        let pkgs = parse_go_outdated(go);
        assert_eq!(pkgs, vec![Outdated { name: "github.com/a/b".into(), current: "v1.2.0".into(), latest: "v2.0.0".into(), bump: "major".into() }]);
    }
}

#[cfg(test)]
mod real {
    /// `cargo test -- --ignored real_integrations --nocapture` (JIG_PROJECT=<carpeta>)
    #[test]
    #[ignore]
    fn real_integrations() {
        let dir = std::path::PathBuf::from(std::env::var("JIG_PROJECT").unwrap());
        let home = dirs::home_dir().unwrap();
        for g in super::report(&dir) {
            println!("deps {} {} → {} desactualizadas, error {:?}", g.dir, g.ecosystem, g.packages.len(), g.error);
            for p in g.packages.iter().take(3) {
                println!("   {} {} → {} ({})", p.name, p.current, p.latest, p.bump);
            }
        }
        println!("cloudrun {:?}", crate::cloudrun::detect(&dir));
        println!("mcp {:?}", crate::mcp::configured(&home, &dir));
    }
}
