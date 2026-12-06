//! Contenedores de Docker del proyecto: estado, puertos, logs y arrancar,
//! frenar o reiniciar. Sin clave: usa el `docker` local.
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::blocking;
use crate::tools::{run, run_full, tail_chars, tool};

const DOCKER_HINT: &str = "Instalá Docker Desktop (o colima) y abrilo.";
const LIST_TIMEOUT: Duration = Duration::from_secs(15);
const ACTION_TIMEOUT: Duration = Duration::from_secs(60);
const LOG_LINES: &str = "300";
const MAX_LOG_CHARS: usize = 60_000;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    /// running | exited | paused | restarting | created | dead
    pub state: String,
    /// "Up 6 hours", "Exited (0) 2 days ago"
    pub status: String,
    pub ports: String,
    /// Carpeta del docker-compose que lo levantó (si vino de compose).
    pub compose_dir: Option<String>,
    pub compose_service: Option<String>,
}

/// `a=1,b=2` → valor de `key` (las etiquetas de `docker ps` vienen así).
fn label(labels: &str, key: &str) -> Option<String> {
    labels.split(',').find_map(|kv| kv.split_once('=').filter(|(k, _)| *k == key).map(|(_, v)| v.to_string()))
}

/// Una línea de `docker ps --format '{{json .}}'`.
pub fn parse_line(line: &str) -> Option<Container> {
    let v: Value = serde_json::from_str(line).ok()?;
    let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let labels = s("Labels");
    Some(Container {
        id: s("ID"),
        name: s("Names"),
        image: s("Image"),
        state: s("State"),
        status: s("Status"),
        ports: s("Ports"),
        compose_dir: label(&labels, "com.docker.compose.project.working_dir"),
        compose_service: label(&labels, "com.docker.compose.service"),
    })
}

/// Id de contenedor que se puede pasar a docker tal cual (hex corto o largo).
fn is_container_id(id: &str) -> bool {
    (12..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit())
}

fn docker(args: &[&str], timeout: Duration) -> Result<String, String> {
    let mut cmd = tool("docker", DOCKER_HINT)?;
    cmd.args(args);
    run(cmd, None, timeout).map_err(|e| {
        if e.contains("Cannot connect to the Docker daemon") || e.contains("Is the docker daemon running") {
            "Docker no está corriendo: abrí Docker Desktop.".to_string()
        } else {
            e
        }
    })
}

/// Todos los contenedores (también los frenados): la UI elige los del proyecto.
#[tauri::command]
pub async fn docker_containers() -> Result<Vec<Container>, String> {
    blocking(|| {
        let raw = docker(&["ps", "-a", "--format", "{{json .}}"], LIST_TIMEOUT)?;
        Ok(raw.lines().filter_map(parse_line).collect())
    })
    .await
}

#[tauri::command]
pub async fn docker_action(id: String, action: String) -> Result<(), String> {
    if !is_container_id(&id) {
        return Err("Id de contenedor inválido.".into());
    }
    if !matches!(action.as_str(), "start" | "stop" | "restart") {
        return Err("Acción desconocida.".into());
    }
    blocking(move || docker(&[&action, &id], ACTION_TIMEOUT).map(|_| ())).await
}

#[tauri::command]
pub async fn docker_logs(id: String) -> Result<String, String> {
    if !is_container_id(&id) {
        return Err("Id de contenedor inválido.".into());
    }
    blocking(move || {
        // docker logs repite cada stream del contenedor tal cual: mysql (y muchos) escriben todo en stderr.
        let mut cmd = tool("docker", DOCKER_HINT)?;
        cmd.args(["logs", "--tail", LOG_LINES, "--timestamps", &id]);
        let out = run_full(cmd, None, LIST_TIMEOUT)?;
        if !out.ok && out.stdout.trim().is_empty() {
            return Err(out.stderr.trim().to_string());
        }
        // --timestamps antepone la hora: ordenar junta los dos streams en orden cronológico.
        let mut lines: Vec<&str> = out.stdout.lines().chain(out.stderr.lines()).collect();
        lines.sort_unstable();
        Ok(tail_chars(&lines.join("\n"), MAX_LOG_CHARS))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ps_lines_with_compose_labels() {
        let line = r#"{"ID":"ef438029cfe7","Image":"mysql:8.4","Labels":"com.docker.compose.project.working_dir=/Users/x/api,com.docker.compose.service=db,desktop.docker.io/ports.scheme=v2","Names":"api-db-1","Ports":"127.0.0.1:3317->3306/tcp","State":"running","Status":"Up 6 hours"}"#;
        let c = parse_line(line).unwrap();
        assert_eq!(c.name, "api-db-1");
        assert_eq!(c.compose_dir.as_deref(), Some("/Users/x/api"));
        assert_eq!(c.compose_service.as_deref(), Some("db"));
        assert_eq!(c.state, "running");
        let bare = parse_line(r#"{"ID":"3e1087e2d94f","Labels":"","Names":"feedlot-dev","State":"exited"}"#).unwrap();
        assert_eq!(bare.compose_dir, None);
        assert!(parse_line("no es json").is_none());
    }

    #[test]
    fn validates_ids() {
        assert!(is_container_id("ef438029cfe7"));
        assert!(!is_container_id("--help"));
        assert!(!is_container_id("abc"));
        assert!(!is_container_id("ef438029cfe7; rm"));
    }

    #[test]
    #[ignore = "necesita Docker corriendo"]
    fn real_docker_logs() {
        let raw = docker(&["ps", "-q"], LIST_TIMEOUT).unwrap();
        let Some(id) = raw.lines().next() else { return };
        let mut cmd = tool("docker", DOCKER_HINT).unwrap();
        cmd.args(["logs", "--tail", "5", "--timestamps", id]);
        let out = run_full(cmd, None, LIST_TIMEOUT).unwrap();
        assert!(!(out.stdout.trim().is_empty() && out.stderr.trim().is_empty()), "logs en algún stream");
    }

    #[test]
    #[ignore = "necesita Docker corriendo"]
    fn real_docker_ps() {
        let raw = docker(&["ps", "-a", "--format", "{{json .}}"], LIST_TIMEOUT).unwrap();
        let all: Vec<Container> = raw.lines().filter_map(parse_line).collect();
        println!("{all:#?}");
    }
}
