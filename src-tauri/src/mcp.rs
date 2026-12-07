//! Servidores MCP de Claude Code: la lista sale de los archivos (rápido) y el
//! estado de `claude mcp list` (lento: prueba cada servidor, solo al pedirlo).
//! Agregar y quitar pasa por el CLI de Claude, que es el dueño de esos archivos.
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tools::{run, run_full, tool};

const CLAUDE_HINT: &str = "Instalá Claude Code (`curl -fsSL https://claude.ai/install.sh | bash`).";
const HEALTH_TIMEOUT: Duration = Duration::from_secs(90);
const EDIT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Serialize, PartialEq)]
pub struct McpServer {
    pub name: String,
    /// user | local | project
    pub scope: String,
    /// stdio | http | sse
    pub transport: String,
    /// Comando o URL.
    pub target: String,
}

fn target_of(cfg: &Value) -> (String, String) {
    let transport = cfg["type"].as_str().unwrap_or(if cfg["url"].is_string() { "http" } else { "stdio" });
    let target = match cfg["url"].as_str() {
        Some(url) => url.to_string(),
        None => {
            let args: Vec<&str> = cfg["args"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            [cfg["command"].as_str().unwrap_or("")].into_iter().chain(args).collect::<Vec<_>>().join(" ")
        }
    };
    (transport.to_string(), target)
}

fn servers_in(cfg: &Value, scope: &str) -> Vec<McpServer> {
    cfg.as_object()
        .into_iter()
        .flatten()
        .map(|(name, c)| {
            let (transport, target) = target_of(c);
            McpServer { name: name.clone(), scope: scope.into(), transport, target }
        })
        .collect()
}

fn read_json(path: &Path) -> Value {
    fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)
}

pub fn configured(home: &Path, project: &Path) -> Vec<McpServer> {
    let global = read_json(&crate::accounts::claude_json(home));
    let key = project.to_string_lossy();
    let mut out = servers_in(&global["projects"][key.as_ref()]["mcpServers"], "local");
    out.extend(servers_in(&read_json(&project.join(".mcp.json"))["mcpServers"], "project"));
    out.extend(servers_in(&global["mcpServers"], "user"));
    out
}

#[tauri::command]
pub async fn mcp_servers(roots: State<'_, Roots>, path: String) -> Result<Vec<McpServer>, String> {
    let project = roots.check(&path)?;
    blocking(move || Ok(configured(&dirs::home_dir().ok_or("sin home")?, &project))).await
}

#[derive(Debug, Serialize, PartialEq)]
pub struct McpHealth {
    pub name: String,
    pub target: String,
    /// connected | auth | failed | other
    pub status: String,
    pub detail: String,
}

/// Líneas `nombre: destino - ✔ Connected` (incluye plugins y conectores de claude.ai).
fn parse_health(raw: &str) -> Vec<McpHealth> {
    raw.lines()
        .filter_map(|line| {
            let (head, detail) = line.rsplit_once(" - ")?;
            let (name, target) = head.split_once(": ")?;
            let detail = detail.trim().to_string();
            let lower = detail.to_lowercase();
            let status = if lower.contains("connected") && !lower.contains("failed") {
                "connected"
            } else if lower.contains("auth") {
                "auth"
            } else if lower.contains("fail") || lower.contains('✗') {
                "failed"
            } else {
                "other"
            };
            Some(McpHealth { name: name.trim().into(), target: target.trim().into(), status: status.into(), detail })
        })
        .collect()
}

#[tauri::command]
pub async fn mcp_health(roots: State<'_, Roots>, path: String) -> Result<Vec<McpHealth>, String> {
    let project = roots.check(&path)?;
    blocking(move || {
        let mut cmd = tool("claude", CLAUDE_HINT)?;
        cmd.current_dir(&project).args(["mcp", "list"]);
        // Sale con 1 si algún servidor falla: igual sirve la lista.
        let out = run_full(cmd, None, HEALTH_TIMEOUT)?;
        Ok(parse_health(&out.stdout))
    })
    .await
}

fn is_server_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
}

fn check_scope(scope: &str) -> Result<(), String> {
    matches!(scope, "local" | "user" | "project").then_some(()).ok_or_else(|| "scope inválido".to_string())
}

#[tauri::command]
pub async fn mcp_remove(roots: State<'_, Roots>, path: String, name: String, scope: String) -> Result<(), String> {
    let project = roots.check(&path)?;
    if !is_server_name(&name) {
        return Err("nombre inválido".into());
    }
    check_scope(&scope)?;
    blocking(move || {
        let mut cmd = tool("claude", CLAUDE_HINT)?;
        cmd.current_dir(&project).args(["mcp", "remove", &name, "-s", &scope]);
        run(cmd, None, EDIT_TIMEOUT).map(|_| ())
    })
    .await
}

/// Argumentos del `claude mcp add`. `target`: URL (http/sse) o la línea de
/// comando (stdio), partida por espacios: no pasa por un shell.
fn add_args(name: &str, scope: &str, transport: &str, target: &str) -> Result<Vec<String>, String> {
    if !is_server_name(name) {
        return Err("Nombre: letras, números, punto, guion o guion bajo.".into());
    }
    check_scope(scope)?;
    let mut args: Vec<String> = ["mcp", "add", "-s", scope].map(String::from).to_vec();
    match transport {
        "http" | "sse" => {
            let is_url = target.starts_with("https://") || target.starts_with("http://localhost") || target.starts_with("http://127.0.0.1");
            if !is_url || target.contains(char::is_whitespace) {
                return Err("La URL tiene que ser https:// (o http://localhost).".into());
            }
            args.extend(["--transport".into(), transport.into(), name.into(), target.into()]);
        }
        "stdio" => {
            let parts: Vec<String> = target.split_whitespace().map(String::from).collect();
            if parts.is_empty() {
                return Err("Escribí el comando (ej. npx -y @upstash/context7-mcp).".into());
            }
            args.extend([name.to_string(), "--".into()]);
            args.extend(parts);
        }
        _ => return Err("transporte inválido".into()),
    }
    Ok(args)
}

#[tauri::command]
pub async fn mcp_add(
    roots: State<'_, Roots>,
    path: String,
    name: String,
    scope: String,
    transport: String,
    target: String,
) -> Result<(), String> {
    let project = roots.check(&path)?;
    let args = add_args(&name, &scope, &transport, target.trim())?;
    blocking(move || {
        let mut cmd = tool("claude", CLAUDE_HINT)?;
        cmd.current_dir(&project).args(&args);
        run(cmd, None, EDIT_TIMEOUT).map(|_| ())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mcp_list_output() {
        let raw = "Checking MCP server health…\n\nclaude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✔ Connected\nplugin:vercel:vercel: https://mcp.vercel.com (HTTP) - ! Needs authentication\nrea: npx -y rea-agents@6.4.0 mcp - ✗ Failed to connect\n";
        let h = parse_health(raw);
        assert_eq!(h.len(), 3);
        assert_eq!((h[0].name.as_str(), h[0].status.as_str()), ("claude.ai Claude Docs", "connected"));
        assert_eq!((h[1].name.as_str(), h[1].status.as_str()), ("plugin:vercel:vercel", "auth"));
        assert_eq!(h[2].status, "failed");
    }

    #[test]
    fn reads_scopes_and_builds_add_args() {
        let base = std::env::temp_dir().join(format!("jig-mcp-{}", std::process::id()));
        let (home, project) = (base.join("home"), base.join("proj"));
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let key = project.to_string_lossy();
        fs::write(
            home.join(".claude.json"),
            format!(r#"{{"mcpServers":{{"c7":{{"command":"npx","args":["-y","c7"]}}}},"projects":{{"{key}":{{"mcpServers":{{"api":{{"type":"http","url":"https://x/mcp"}}}}}}}}}}"#),
        )
        .unwrap();
        fs::write(project.join(".mcp.json"), r#"{"mcpServers":{"db":{"command":"pg-mcp"}}}"#).unwrap();
        let all = configured(&home, &project);
        let scopes: Vec<(&str, &str)> = all.iter().map(|s| (s.name.as_str(), s.scope.as_str())).collect();
        assert_eq!(scopes, vec![("api", "local"), ("db", "project"), ("c7", "user")]);
        assert_eq!(all[2].target, "npx -y c7");
        assert_eq!(
            add_args("c7", "user", "stdio", "npx -y c7").unwrap(),
            ["mcp", "add", "-s", "user", "c7", "--", "npx", "-y", "c7"]
        );
        assert!(add_args("x y", "user", "stdio", "a").is_err());
        assert!(add_args("x", "user", "http", "http://evil.com").is_err());
        assert!(add_args("x", "global", "stdio", "a").is_err());
        fs::remove_dir_all(&base).unwrap();
    }
}
