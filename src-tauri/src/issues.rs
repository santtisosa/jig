//! Tus issues abiertos del repo (asignados a vos) vía `gh`. "Empezar" lo arma el
//! frontend: rama nueva + el issue como primer mensaje para Claude.
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tools::{run, tool};

const GH_HINT: &str = "Instalalo con `brew install gh` y después `gh auth login`.";
const TIMEOUT: Duration = Duration::from_secs(30);
/// El cuerpo va como contexto para Claude: los muy largos se cortan.
const MAX_BODY_CHARS: usize = 6_000;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Label {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub labels: Vec<Label>,
    pub updated_at: String,
}

fn parse(raw: &str) -> Result<Vec<Issue>, String> {
    let mut issues: Vec<Issue> = serde_json::from_str(raw).map_err(|e| format!("respuesta rara de gh: {e}"))?;
    for issue in &mut issues {
        if issue.body.chars().count() > MAX_BODY_CHARS {
            issue.body = issue.body.chars().take(MAX_BODY_CHARS).collect::<String>() + "\n…";
        }
    }
    Ok(issues)
}

/// `mine`: asignados a vos; si no, todos los abiertos.
#[tauri::command]
pub async fn github_issues(roots: State<'_, Roots>, repo: String, mine: bool) -> Result<Vec<Issue>, String> {
    let repo = roots.check_repo(&repo)?;
    blocking(move || {
        let mut cmd = tool("gh", GH_HINT)?;
        cmd.current_dir(&repo).args([
            "issue", "list", "--state", "open", "--limit", "40", "--json", "number,title,url,body,labels,updatedAt",
        ]);
        if mine {
            cmd.args(["--assignee", "@me"]);
        }
        parse(&run(cmd, None, TIMEOUT)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_trims_bodies() {
        let long = "x".repeat(MAX_BODY_CHARS + 50);
        let raw = format!(
            r#"[{{"number":3,"title":"Login roto","url":"https://x","body":"{long}","labels":[{{"name":"bug","color":"d73a4a","id":"a","description":""}}],"updatedAt":"2026-12-01T00:00:00Z"}}]"#
        );
        let issues = parse(&raw).unwrap();
        assert_eq!(issues[0].labels[0].name, "bug");
        assert!(issues[0].body.ends_with('…'));
    }
}
