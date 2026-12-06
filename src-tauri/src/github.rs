//! Tu cuenta de GitHub vía el CLI `gh`: el token lo maneja `gh` (keychain),
//! Jig nunca lo lee ni lo guarda. Una consulta GraphQL trae perfil, calendario
//! de contribuciones y PRs de la semana.
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::blocking;

/// Dónde suele estar `gh`; la app abierta desde el Dock no hereda el PATH.
const GH_CANDIDATES: [&str; 3] = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];

const QUERY: &str = r#"query($opened: String!, $merged: String!, $reviewed: String!) {
  viewer {
    login name avatarUrl url
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
  opened: search(query: $opened, type: ISSUE) { issueCount }
  merged: search(query: $merged, type: ISSUE) { issueCount }
  reviewed: search(query: $reviewed, type: ISSUE) { issueCount }
}"#;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContributionDay {
    pub date: String,
    pub count: u32,
    /// 0 (nada) a 4 (cuartil más alto), como el calendario de GitHub.
    pub level: u8,
}

#[derive(Debug, Serialize)]
pub struct GithubSummary {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
    pub url: String,
    pub total_contributions: u32,
    /// Semanas de domingo a sábado; la última es la actual.
    pub weeks: Vec<Vec<ContributionDay>>,
    pub prs_opened_week: u32,
    pub prs_merged_week: u32,
    pub reviews_week: u32,
}

/// Se cachea solo cuando se encuentra: si no estaba, "reintentar" después de
/// `brew install gh` tiene que poder encontrarlo sin reiniciar Jig.
pub fn find_gh() -> Option<PathBuf> {
    static GH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    if let Some(found) = GH.get() {
        return Some(found.clone());
    }
    let found = (|| {
        if let Some(found) = GH_CANDIDATES.iter().map(PathBuf::from).find(|p| p.is_file()) {
            return Some(found);
        }
        // Último recurso: el shell interactivo (mise/asdf agregan al PATH en .zshrc).
        // Solo la última línea: un .zprofile que imprime texto no la contamina.
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let out = Command::new(shell).args(["-l", "-i", "-c", "command -v gh"]).output().ok()?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let path = PathBuf::from(stdout.lines().rev().find(|l| !l.trim().is_empty())?.trim());
        path.is_file().then_some(path)
    })()?;
    Some(GH.get_or_init(|| found).clone())
}

/// `YYYY-MM-DD` estricto: va adentro de una consulta de búsqueda de GitHub.
fn is_iso_date(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn level_of(name: &str) -> u8 {
    match name {
        "FIRST_QUARTILE" => 1,
        "SECOND_QUARTILE" => 2,
        "THIRD_QUARTILE" => 3,
        "FOURTH_QUARTILE" => 4,
        _ => 0,
    }
}

fn parse_day(d: &Value) -> ContributionDay {
    ContributionDay {
        date: d["date"].as_str().unwrap_or_default().to_string(),
        count: u32::try_from(d["contributionCount"].as_u64().unwrap_or(0)).unwrap_or(u32::MAX),
        level: level_of(d["contributionLevel"].as_str().unwrap_or("")),
    }
}

fn parse(raw: &[u8]) -> Result<GithubSummary, String> {
    let json: Value =
        serde_json::from_slice(raw).map_err(|e| format!("respuesta de GitHub inválida: {e}"))?;
    let data = json.get("data").ok_or("GitHub no devolvió datos")?;
    let viewer = &data["viewer"];
    let calendar = &viewer["contributionsCollection"]["contributionCalendar"];
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let count = |v: &Value| u32::try_from(v.as_u64().unwrap_or(0)).unwrap_or(u32::MAX);
    let weeks = calendar["weeks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|w| w["contributionDays"].as_array().into_iter().flatten().map(parse_day).collect())
        .collect();
    Ok(GithubSummary {
        login: text(&viewer["login"]),
        name: viewer["name"].as_str().map(str::to_string),
        avatar_url: text(&viewer["avatarUrl"]),
        url: text(&viewer["url"]),
        total_contributions: count(&calendar["totalContributions"]),
        weeks,
        prs_opened_week: count(&data["opened"]["issueCount"]),
        prs_merged_week: count(&data["merged"]["issueCount"]),
        reviews_week: count(&data["reviewed"]["issueCount"]),
    })
}

fn summary(gh: &Path, week_start: &str) -> Result<GithubSummary, String> {
    let out = Command::new(gh)
        .args(["api", "graphql", "-f"])
        .arg(format!("query={QUERY}"))
        .arg("-f")
        .arg(format!("opened=is:pr author:@me created:>={week_start}"))
        .arg("-f")
        .arg(format!("merged=is:pr author:@me merged:>={week_start}"))
        .arg("-f")
        .arg(format!("reviewed=is:pr reviewed-by:@me -author:@me updated:>={week_start}"))
        .output()
        .map_err(|e| format!("no pude correr gh: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("auth login") || stderr.contains("not logged") {
            return Err("gh-no-auth".into());
        }
        return Err(stderr.trim().to_string());
    }
    parse(&out.stdout)
}

/// `week_start`: lunes de esta semana (lo calcula el frontend en tu zona horaria).
/// Errores conocidos: `gh-missing` (no está instalado) y `gh-no-auth` (sin sesión).
#[tauri::command]
pub async fn github_summary(week_start: String) -> Result<GithubSummary, String> {
    if !is_iso_date(&week_start) {
        return Err("fecha inválida".into());
    }
    blocking(move || {
        let gh = find_gh().ok_or("gh-missing")?;
        summary(&gh, &week_start)
    })
    .await
}

#[derive(Debug, Serialize, PartialEq)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// OPEN, MERGED o CLOSED.
    pub state: String,
    pub is_draft: bool,
    /// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED o vacío.
    pub review: String,
    /// passing, failing, pending o none.
    pub checks: String,
}

/// Resume los checks: alcanza uno fallido para "failing"; uno en curso, "pending".
fn checks_state(rollup: &[Value]) -> &'static str {
    if rollup.is_empty() {
        return "none";
    }
    let outcome = |c: &Value| {
        // CheckRun usa status/conclusion; StatusContext usa state.
        let conclusion = c["conclusion"].as_str().or_else(|| c["state"].as_str()).unwrap_or("");
        let status = c["status"].as_str().unwrap_or("COMPLETED");
        match (status, conclusion) {
            (_, "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE") => {
                "failing"
            }
            (_, "STALE" | "PENDING" | "EXPECTED") => "pending",
            ("COMPLETED", _) => "passing",
            _ => "pending",
        }
    };
    let states: Vec<&str> = rollup.iter().map(outcome).collect();
    if states.contains(&"failing") {
        "failing"
    } else if states.contains(&"pending") {
        "pending"
    } else {
        "passing"
    }
}

fn parse_pr(raw: &[u8]) -> Result<PullRequest, String> {
    let v: Value = serde_json::from_slice(raw).map_err(|e| format!("respuesta de gh inválida: {e}"))?;
    let text = |key: &str| v[key].as_str().unwrap_or_default().to_string();
    Ok(PullRequest {
        number: v["number"].as_u64().ok_or("PR sin número")?,
        title: text("title"),
        url: text("url"),
        state: text("state"),
        is_draft: v["isDraft"].as_bool().unwrap_or(false),
        review: text("reviewDecision"),
        checks: checks_state(v["statusCheckRollup"].as_array().map_or(&[], Vec::as_slice)).into(),
    })
}

/// PR de la rama actual del repo en `path`, o `None` si la rama no tiene PR
/// (o el repo no está en GitHub / no hay `gh`): no es un error para la UI.
#[tauri::command]
pub async fn github_pr(
    roots: tauri::State<'_, crate::roots::Roots>,
    path: String,
) -> Result<Option<PullRequest>, String> {
    let dir = roots.check(&path)?;
    blocking(move || {
        let Some(gh) = find_gh() else { return Ok(None) };
        let out = Command::new(gh)
            .current_dir(&dir)
            .args(["pr", "view", "--json", "number,title,url,state,isDraft,reviewDecision,statusCheckRollup"])
            .output()
            .map_err(|e| format!("no pude correr gh: {e}"))?;
        if !out.status.success() {
            return Ok(None);
        }
        parse_pr(&out.stdout).map(Some)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_dates_strictly() {
        assert!(is_iso_date("2026-11-30"));
        assert!(!is_iso_date("2026-11-30 author:x"));
        assert!(!is_iso_date("20261130xx"));
    }

    #[test]
    fn parses_graphql_response() {
        let raw = br#"{"data":{"viewer":{"login":"ana","name":null,"avatarUrl":"https://a/x.png","url":"https://github.com/ana",
          "contributionsCollection":{"contributionCalendar":{"totalContributions":12,
          "weeks":[{"contributionDays":[{"date":"2026-11-30","contributionCount":5,"contributionLevel":"SECOND_QUARTILE"}]}]}}},
          "opened":{"issueCount":3},"merged":{"issueCount":2},"reviewed":{"issueCount":1}}}"#;
        let s = parse(raw).unwrap();
        assert_eq!(s.login, "ana");
        assert_eq!(s.total_contributions, 12);
        assert_eq!(s.weeks[0][0].level, 2);
        assert_eq!((s.prs_opened_week, s.prs_merged_week, s.reviews_week), (3, 2, 1));
    }

    #[test]
    fn summarizes_checks() {
        let run = |status: &str, conclusion: &str| serde_json::json!({"__typename":"CheckRun","status":status,"conclusion":conclusion});
        let ctx = |state: &str| serde_json::json!({"__typename":"StatusContext","state":state});
        assert_eq!(checks_state(&[]), "none");
        assert_eq!(checks_state(&[run("COMPLETED", "SUCCESS"), ctx("SUCCESS")]), "passing");
        assert_eq!(checks_state(&[run("IN_PROGRESS", ""), run("COMPLETED", "SUCCESS")]), "pending");
        assert_eq!(checks_state(&[run("COMPLETED", "FAILURE"), run("IN_PROGRESS", "")]), "failing");
        assert_eq!(checks_state(&[ctx("PENDING")]), "pending");
        assert_eq!(checks_state(&[run("COMPLETED", "SKIPPED"), run("COMPLETED", "NEUTRAL")]), "passing");
        assert_eq!(checks_state(&[run("COMPLETED", "STARTUP_FAILURE")]), "failing");
        assert_eq!(checks_state(&[run("COMPLETED", "STALE")]), "pending");
    }
}
