//! Compartir un servidor local con un link público (ngrok, con la cuenta que
//! ya tenga configurada). Un túnel por puerto; se cortan al cerrar Jig.
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Child, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::tools::tool;

const NGROK_HINT: &str = "Instalalo con `brew install ngrok` y conectá tu cuenta con `ngrok config add-authtoken`.";
/// ngrok tarda un par de segundos en publicar el túnel.
const START_TIMEOUT: Duration = Duration::from_secs(20);

/// Pids de los ngrok que lanzó Jig: si Jig muere sin cerrar (pkill, crash),
/// al volver a abrir se cortan, así ningún puerto queda público sin que lo veas.
fn pid_file() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| h.join(".config/jig/tunnels.pid"))
}

fn save_pids(tunnels: &HashMap<u16, (Child, String)>) {
    if let Some(path) = pid_file() {
        let text: String = tunnels.values().map(|(c, _)| format!("{}\n", c.id())).collect();
        let _ = std::fs::write(path, text);
    }
}

/// Al arrancar: corta los ngrok de una sesión anterior de Jig (solo si el pid sigue siendo ngrok).
pub fn reap_orphans() {
    let Some(path) = pid_file() else { return };
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    for pid in text.lines().filter_map(|l| l.trim().parse::<u32>().ok()) {
        let comm = std::process::Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output();
        let is_ngrok = comm.is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim().ends_with("ngrok"));
        if is_ngrok {
            let _ = std::process::Command::new("/bin/kill").arg(pid.to_string()).status();
        }
    }
    let _ = std::fs::remove_file(path);
}

#[derive(Default)]
pub struct TunnelState {
    tunnels: Mutex<HashMap<u16, (Child, String)>>,
}

pub type Tunnels = std::sync::Arc<TunnelState>;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Tunnel {
    pub port: u16,
    pub url: String,
}

/// Qué dice una línea del log JSON de ngrok: la URL pública, un error o nada.
#[derive(Debug, PartialEq)]
pub enum LogLine {
    Url(String),
    Error(String),
    Other,
}

pub fn parse_log(line: &str) -> LogLine {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return LogLine::Other };
    if let Some(url) = v["url"].as_str().filter(|u| u.starts_with("https://")) {
        return LogLine::Url(url.to_string());
    }
    if v["lvl"] == "eror" || v["lvl"] == "crit" {
        let err = v["err"].as_str().or_else(|| v["msg"].as_str()).unwrap_or("ngrok falló");
        return LogLine::Error(err.lines().next().unwrap_or(err).to_string());
    }
    LogLine::Other
}

impl TunnelState {
    pub fn kill_all(&self) {
        if let Ok(mut tunnels) = self.tunnels.lock() {
            for (_, (mut child, _)) in tunnels.drain() {
                let _ = child.kill();
                let _ = child.wait();
            }
            save_pids(&tunnels);
        }
    }
}

fn start(state: &TunnelState, port: u16) -> Result<Tunnel, String> {
    if let Some((_, url)) = state.tunnels.lock().map_err(|e| e.to_string())?.get(&port) {
        return Ok(Tunnel { port, url: url.clone() });
    }
    let mut cmd = tool("ngrok", NGROK_HINT)?;
    cmd.args(["http", &port.to_string(), "--log", "stdout", "--log-format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("no pude lanzar ngrok: {e}"))?;
    let stdout = child.stdout.take().ok_or("ngrok sin salida")?;
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    // El lector sigue vivo mientras viva ngrok (si no, se llena el pipe y ngrok se traba).
    std::thread::spawn(move || {
        let mut sent = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if sent {
                continue;
            }
            match parse_log(&line) {
                LogLine::Url(url) => {
                    sent = true;
                    let _ = tx.send(Ok(url));
                }
                LogLine::Error(err) => {
                    sent = true;
                    let _ = tx.send(Err(err));
                }
                LogLine::Other => {}
            }
        }
    });
    let outcome = rx.recv_timeout(START_TIMEOUT).unwrap_or_else(|_| Err("ngrok no publicó el túnel a tiempo.".into()));
    match outcome {
        Ok(url) => {
            let mut tunnels = state.tunnels.lock().map_err(|e| e.to_string())?;
            tunnels.insert(port, (child, url.clone()));
            save_pids(&tunnels);
            Ok(Tunnel { port, url })
        }
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            // La cuenta gratis permite una sola sesión: el error de ngrok lo dice con su código.
            Err(if e.contains("ERR_NGROK_108") { "Tu cuenta de ngrok ya tiene un túnel abierto en otro lado: cerralo y probá de nuevo.".into() } else { e })
        }
    }
}

#[tauri::command]
pub async fn tunnel_start(state: State<'_, Tunnels>, port: u16) -> Result<Tunnel, String> {
    let state = std::sync::Arc::clone(&state);
    blocking(move || start(&state, port)).await
}

#[tauri::command]
pub async fn tunnel_stop(state: State<'_, Tunnels>, port: u16) -> Result<(), String> {
    let removed = {
        let mut tunnels = state.tunnels.lock().map_err(|e| e.to_string())?;
        let removed = tunnels.remove(&port);
        save_pids(&tunnels);
        removed
    };
    if let Some((mut child, _)) = removed {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

#[tauri::command]
pub fn tunnel_list(state: State<'_, Tunnels>) -> Result<Vec<Tunnel>, String> {
    let mut tunnels = state.tunnels.lock().map_err(|e| e.to_string())?;
    // Los que murieron solos (red, cuenta) se sacan.
    tunnels.retain(|_, (child, _)| matches!(child.try_wait(), Ok(None)));
    Ok(tunnels.iter().map(|(port, (_, url))| Tunnel { port: *port, url: url.clone() }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ngrok_json_log() {
        let started = r#"{"addr":"http://localhost:5173","lvl":"info","msg":"started tunnel","name":"command_line","obj":"tunnels","t":"2026-12-06T01:00:00-03:00","url":"https://abcd-1-2-3-4.ngrok-free.app"}"#;
        assert_eq!(parse_log(started), LogLine::Url("https://abcd-1-2-3-4.ngrok-free.app".into()));
        let failed = r#"{"err":"authentication failed: ERR_NGROK_108\nmore","lvl":"eror","msg":"session closing"}"#;
        assert_eq!(parse_log(failed), LogLine::Error("authentication failed: ERR_NGROK_108".into()));
        assert_eq!(parse_log(r#"{"lvl":"info","msg":"open config file"}"#), LogLine::Other);
        assert_eq!(parse_log("no es json"), LogLine::Other);
    }
}
