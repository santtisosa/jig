//! GitHub Actions de la rama vía `gh`: últimas corridas, el log de lo que falló
//! (para leerlo o pasárselo a Claude) y reintentar solo los jobs fallidos.
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tools::{run, tail_chars, tool};

const GH_HINT: &str = "Instalalo con `brew install gh` y después `gh auth login`.";
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
const LOG_TIMEOUT: Duration = Duration::from_secs(90);
/// Los logs de CI pueden ser enormes: alcanza con el final, donde está el error.
const MAX_LOG_CHARS: usize = 120_000;
const RUNS_LIMIT: &str = "8";

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiRun {
    pub database_id: u64,
    pub workflow_name: String,
    pub display_title: String,
    /// queued | in_progress | completed …
    pub status: String,
    /// success | failure | cancelled | … (vacío mientras corre)
    pub conclusion: String,
    pub head_sha: String,
    pub url: String,
    pub created_at: String,
    pub event: String,
}

fn gh(repo: &Path, args: &[&str], timeout: Duration) -> Result<String, String> {
    let mut cmd = tool("gh", GH_HINT)?;
    cmd.args(args).current_dir(repo);
    run(cmd, None, timeout)
}

/// Nombre de rama que se puede pasar a gh tal cual.
fn is_branch_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
}

fn parse_runs(raw: &str) -> Result<Vec<CiRun>, String> {
    serde_json::from_str(raw).map_err(|e| format!("respuesta rara de gh: {e}"))
}

#[tauri::command]
pub async fn ci_runs(roots: State<'_, Roots>, repo: String, branch: String) -> Result<Vec<CiRun>, String> {
    let repo = roots.check(&repo)?;
    if !is_branch_name(&branch) {
        return Err("rama inválida".into());
    }
    blocking(move || {
        let raw = gh(
            &repo,
            &[
                "run", "list", "--branch", &branch, "--limit", RUNS_LIMIT, "--json",
                "databaseId,workflowName,displayTitle,status,conclusion,headSha,url,createdAt,event",
            ],
            LIST_TIMEOUT,
        )?;
        parse_runs(&raw)
    })
    .await
}

/// `2026-12-05T10:00:00.1234567Z texto` → `texto` (gh antepone la hora a cada línea).
fn strip_timestamp(line: &str) -> &str {
    // La primera línea de cada paso puede traer un BOM antes de la hora.
    let line = line.trim_start_matches('\u{feff}');
    let b = line.as_bytes();
    let looks_like = b.len() > 20 && b[4] == b'-' && b[7] == b'-' && b[10] == b'T' && b[..4].iter().all(u8::is_ascii_digit);
    match (looks_like, line.find("Z ")) {
        (true, Some(z)) if z < 40 => &line[z + 2..],
        _ => line,
    }
}

/// `job\tpaso\thora texto` por línea → un título por paso y el texto limpio:
/// se lee mejor y le cuesta menos contexto a Claude.
fn tidy_log(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut current = String::new();
    for line in raw.lines() {
        let mut parts = line.splitn(3, '\t');
        let (Some(job), Some(step), Some(text)) = (parts.next(), parts.next(), parts.next()) else {
            out.push_str(line);
            out.push('\n');
            continue;
        };
        let header = format!("{job} › {step}");
        if header != current {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&format!("▸ {header}\n"));
            current = header;
        }
        out.push_str(strip_timestamp(text));
        out.push('\n');
    }
    out
}

/// Líneas antes y después de cada error que se conservan al recortar.
const CONTEXT_BEFORE: usize = 60;
const CONTEXT_AFTER: usize = 15;

fn is_error_line(line: &str) -> bool {
    let l = line.trim_start();
    l.starts_with("##[error]") || l.starts_with("FAIL") || l.starts_with("--- FAIL") || l.starts_with("panic:")
        || l.contains("Error:") || l.contains("error[E")
}

/// Un log enorme termina con la limpieza del runner: lo que importa está
/// alrededor de los errores. Se queda con esas ventanas (y, si no hay, el final).
fn focus_errors(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let lines: Vec<&str> = text.lines().collect();
    let hits: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| is_error_line(l)).map(|(i, _)| i).collect();
    if hits.is_empty() {
        return tail_chars(text, max);
    }
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for i in hits {
        let (start, end) = (i.saturating_sub(CONTEXT_BEFORE), (i + CONTEXT_AFTER + 1).min(lines.len()));
        match ranges.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => ranges.push((start, end)),
        }
    }
    let picked: Vec<String> = ranges.iter().map(|(a, b)| lines[*a..*b].join("\n")).collect();
    // Si aun así es mucho, ganan los últimos errores (suelen ser la causa final).
    tail_chars(&picked.join("\n…\n"), max)
}

/// Log de los pasos que fallaron (`--log-failed`), ordenado y recortado alrededor de los errores.
#[tauri::command]
pub async fn ci_failed_log(roots: State<'_, Roots>, repo: String, run_id: u64) -> Result<String, String> {
    let repo = roots.check(&repo)?;
    blocking(move || {
        let log = gh(&repo, &["run", "view", &run_id.to_string(), "--log-failed"], LOG_TIMEOUT)?;
        if log.trim().is_empty() {
            return Err("GitHub no devolvió log de pasos fallidos (puede que todavía no esté listo).".into());
        }
        Ok(focus_errors(&tidy_log(&log), MAX_LOG_CHARS))
    })
    .await
}

#[tauri::command]
pub async fn ci_rerun_failed(roots: State<'_, Roots>, repo: String, run_id: u64) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    blocking(move || gh(&repo, &["run", "rerun", &run_id.to_string(), "--failed"], LIST_TIMEOUT).map(|_| ())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_runs_and_validates_branch() {
        let raw = r#"[{"databaseId":7,"workflowName":"CI","displayTitle":"fix","status":"completed",
            "conclusion":"failure","headSha":"abc","url":"https://x","createdAt":"2026-12-05T10:00:00Z","event":"push"}]"#;
        let runs = parse_runs(raw).unwrap();
        assert_eq!(runs[0].database_id, 7);
        assert_eq!(runs[0].conclusion, "failure");
        assert!(is_branch_name("feat/login-2"));
        assert!(!is_branch_name("--help"));
        assert!(!is_branch_name("a;b"));
    }

    /// `cargo test -- --ignored real_failed_log --nocapture` (JIG_REPO=<repo> JIG_RUN=<id>)
    #[test]
    #[ignore]
    fn real_failed_log() {
        let repo = std::env::var("JIG_REPO").unwrap();
        let run = std::env::var("JIG_RUN").unwrap();
        let log = gh(Path::new(&repo), &["run", "view", &run, "--log-failed"], LOG_TIMEOUT).unwrap();
        let tidy = tidy_log(&log);
        let focused = focus_errors(&tidy, 4000);
        println!("{} → {} → {} chars\n{}", log.len(), tidy.len(), focused.len(), focused);
    }

    #[test]
    fn tidies_failed_logs() {
        let raw = "test\tRun npm test\t2026-12-05T10:00:00.1234567Z > vitest run\ntest\tRun npm test\t2026-12-05T10:00:01.0000000Z FAIL a.test.ts\nbuild\tSetup\tok\n";
        assert_eq!(tidy_log(raw), "▸ test › Run npm test\n> vitest run\nFAIL a.test.ts\n\n▸ build › Setup\nok\n");
        assert_eq!(strip_timestamp("sin hora"), "sin hora");
        let noisy = format!("{}##[error]boom\n{}", "ruido\n".repeat(200), "limpieza\n".repeat(200));
        let focused = focus_errors(&noisy, 900);
        assert!(focused.contains("##[error]boom"), "el error sobrevive al recorte");
        assert_eq!(strip_timestamp("\u{feff}2026-11-30T07:16:47.5846466Z Current runner"), "Current runner");
    }
}
