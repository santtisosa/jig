//! Sesiones de Claude Code en segundo plano (las de `claude --bg` y la vista de
//! agentes de Claude), vía `claude agents --json`. El formato no está
//! documentado: se lee de forma tolerante, campo por campo.
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::git::blocking;
use crate::tools::{run, tool};

const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Serialize, PartialEq)]
pub struct BackgroundAgent {
    pub id: String,
    pub name: Option<String>,
    pub cwd: Option<String>,
    pub kind: Option<String>,
    /// running, blocked, … (ausente en algunas versiones).
    pub state: Option<String>,
    pub started_ms: Option<u64>,
    pub session_id: Option<String>,
}

fn parse(raw: &str) -> Result<Vec<BackgroundAgent>, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| format!("respuesta rara de claude: {e}"))?;
    let items = v.as_array().or_else(|| v["agents"].as_array()).cloned().unwrap_or_default();
    let text = |a: &Value, k: &str| a[k].as_str().map(|s| s.chars().take(200).collect::<String>());
    let mut out: Vec<BackgroundAgent> = items
        .iter()
        .filter_map(|a| {
            Some(BackgroundAgent {
                id: text(a, "id")?,
                name: text(a, "name"),
                cwd: text(a, "cwd"),
                kind: text(a, "kind"),
                state: text(a, "state"),
                started_ms: a["startedAt"].as_u64(),
                session_id: text(a, "sessionId"),
            })
        })
        .collect();
    out.sort_by_key(|a| std::cmp::Reverse(a.started_ms));
    Ok(out)
}

#[tauri::command]
pub async fn claude_agents() -> Result<Vec<BackgroundAgent>, String> {
    blocking(|| {
        let mut cmd = tool("claude", "Instalá Claude Code.")?;
        cmd.args(["agents", "--json"]).current_dir(std::env::temp_dir());
        parse(&run(cmd, None, TIMEOUT)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tolerantly() {
        let raw = r#"[{"id":"a1","cwd":"/p","kind":"background","startedAt":5,"sessionId":"s","name":"fix","state":"blocked"},
                      {"id":"a2","startedAt":9},{"name":"sin id"}]"#;
        let list = parse(raw).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "a2", "los más nuevos primero");
        assert_eq!(list[1].state.as_deref(), Some("blocked"));
        assert!(parse("no json").is_err());
        assert_eq!(parse(r#"{"agents":[{"id":"x"}]}"#).unwrap().len(), 1);
    }
}
