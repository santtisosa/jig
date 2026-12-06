//! Dev servers escuchando: `lsof` lista los puertos TCP en LISTEN de tus procesos
//! y la carpeta (cwd) de cada uno; el frontend los asocia a cada proyecto.
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tools::{run, tool};

const LSOF_TIMEOUT: Duration = Duration::from_secs(8);
const LSOF_HINT: &str = "Viene con macOS en /usr/sbin/lsof.";

#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct ListeningPort {
    pub port: u16,
    pub pid: u32,
    pub command: String,
    /// Carpeta del proceso (para saber de qué proyecto es). `None` si no se pudo leer.
    pub cwd: Option<String>,
}

/// Salida de `lsof -F pcn`: líneas `p<pid>`, `c<comando>`, `n<dir:puerto>`.
fn parse_listen(raw: &str) -> Vec<(u32, String, u16)> {
    let mut out = BTreeSet::new();
    let (mut pid, mut command) = (None, String::new());
    for line in raw.lines() {
        let (tag, value) = line.split_at(line.len().min(1));
        match tag {
            "p" => pid = value.parse().ok(),
            "c" => command = value.to_string(),
            "n" => {
                let port = value.rsplit_once(':').and_then(|(_, p)| p.parse::<u16>().ok());
                if let (Some(pid), Some(port)) = (pid, port) {
                    // IPv4 e IPv6 del mismo proceso y puerto son uno solo.
                    out.insert((pid, command.clone(), port));
                }
            }
            _ => {}
        }
    }
    out.into_iter().collect()
}

/// Salida de `lsof -a -d cwd -F n -p …`: pid → carpeta.
fn parse_cwds(raw: &str) -> BTreeMap<u32, String> {
    let mut out = BTreeMap::new();
    let mut pid = None;
    for line in raw.lines() {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse().ok();
        } else if let (Some(path), Some(p)) = (line.strip_prefix('n'), pid) {
            out.insert(p, path.to_string());
        }
    }
    out
}

fn lsof(args: &[&str]) -> Result<String, String> {
    let mut cmd = tool("lsof", LSOF_HINT)?;
    cmd.args(args);
    // lsof sale con 1 si no encontró nada: no es un error.
    match run(cmd, None, LSOF_TIMEOUT) {
        Ok(out) => Ok(out),
        Err(e) if e.trim().is_empty() => Ok(String::new()),
        Err(e) => Err(e),
    }
}

pub fn listening() -> Result<Vec<ListeningPort>, String> {
    let ports = parse_listen(&lsof(&["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"])?);
    if ports.is_empty() {
        return Ok(Vec::new());
    }
    let pids: BTreeSet<String> = ports.iter().map(|(pid, ..)| pid.to_string()).collect();
    let list = pids.into_iter().collect::<Vec<_>>().join(",");
    let cwds = parse_cwds(&lsof(&["-a", "-d", "cwd", "-F", "n", "-p", &list]).unwrap_or_default());
    Ok(ports
        .into_iter()
        .map(|(pid, command, port)| ListeningPort { port, pid, command, cwd: cwds.get(&pid).cloned() })
        .collect())
}

#[tauri::command]
pub async fn listening_ports() -> Result<Vec<ListeningPort>, String> {
    blocking(listening).await
}

/// Corta el proceso que escucha en `port`. Se vuelve a mirar justo antes: el
/// pid tiene que seguir escuchando ahí y su carpeta tiene que ser de un proyecto
/// tuyo (nunca se mata algo de afuera, ni un pid que el sistema reutilizó).
#[tauri::command]
pub async fn kill_port(roots: State<'_, Roots>, pid: u32, port: u16) -> Result<(), String> {
    let current = blocking(listening).await?;
    let target = current
        .into_iter()
        .find(|p| p.pid == pid && p.port == port)
        .ok_or("ese proceso ya no está escuchando en ese puerto")?;
    let cwd = target.cwd.ok_or("no pude ver de qué carpeta es el proceso")?;
    roots.check(&cwd).map_err(|_| "el proceso no es de uno de tus proyectos: no lo corto".to_string())?;
    if !Path::new(&cwd).is_dir() {
        return Err("la carpeta del proceso ya no existe".into());
    }
    let status = std::process::Command::new("/bin/kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("no pude cortar el proceso {pid}")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lsof_field_output() {
        let raw = "p685\ncnode\nf9\nn*:3000\nf10\nn[::1]:3000\nf11\nn127.0.0.1:5173\np700\ncgo\nf3\nn*:8080\n";
        assert_eq!(
            parse_listen(raw),
            vec![(685, "node".into(), 3000), (685, "node".into(), 5173), (700, "go".into(), 8080)]
        );
        let cwds = parse_cwds("p685\nfcwd\nn/Users/a/web\np700\nfcwd\nn/Users/a/api\n");
        assert_eq!(cwds.get(&700).map(String::as_str), Some("/Users/a/api"));
    }

    /// `cargo test -- --ignored real_ports --nocapture`
    #[test]
    #[ignore]
    fn real_ports() {
        for p in listening().unwrap() {
            println!("{p:?}");
        }
    }
}
