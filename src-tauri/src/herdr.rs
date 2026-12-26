//! herdr como dueño de los procesos de las terminales: sobreviven a cerrar Jig.
//!
//! Cada terminal de Jig es un workspace de herdr (sesión propia `jig`) con la etiqueta
//! `jig:<key>` (`key` = proyecto + split). Jig no guarda ids: los busca por etiqueta cada
//! vez (los ids de panel son por servidor; si herdr se reinicia, los paneles murieron igual).
//! Jig lo muestra adjuntándose con `herdr agent attach <panel>` dentro de su PTY.
//!
//! La CLI responde una línea JSON (o nada, en comandos como `pane run`); los errores vienen
//! como `{"error":{code,message}}` por stdout o stderr, a veces con exit 0: se leen del JSON.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;

/// Sesión con nombre: nunca la tuya por defecto (`herdr` a secas).
const SESSION: &str = "jig";
/// Prefijo de las etiquetas: un workspace sin él no es de Jig y no se toca.
const LABEL_PREFIX: &str = "jig:";
/// Final del `key` de la terminal principal de un proyecto (`MAIN_PANE` en splitLayout.ts).
const MAIN_SUFFIX: &str = "/main";
/// Ids de `JIG_PTY` para paneles de herdr: lejos de los de una ejecución (1, 2, 3…).
const STABLE_ID_BASE: u32 = 1_000_000;
const STABLE_ID_SPAN: u32 = 1_000_000_000;
/// herdr contesta en milisegundos. Sin tope, un servidor colgado deja a todas las terminales
/// esperando: estas llamadas corren con `HERDR_LOCK` tomado.
const CLI_TIMEOUT: Duration = Duration::from_secs(10);
/// Cuánto esperar a que el servidor recién lanzado acepte comandos.
const SERVER_START_TIMEOUT: Duration = Duration::from_secs(5);
const SERVER_POLL: Duration = Duration::from_millis(100);

/// Dónde puede estar herdr. Una app abierta desde Finder no hereda el PATH de tu shell.
fn candidates(home: &Path) -> [PathBuf; 3] {
    [
        home.join(".local/bin/herdr"),
        PathBuf::from("/opt/homebrew/bin/herdr"),
        PathBuf::from("/usr/local/bin/herdr"),
    ]
}

/// Ruta de herdr, o None si no está instalado (Jig usa la PTY directa de siempre).
pub fn binary() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    candidates(&home).into_iter().find(|p| p.is_file())
}

/// Byte de control del prefijo de herdr (`ctrl+b` si no lo cambiaste en su config.toml).
/// `agent attach` retiene ese byte hasta la tecla siguiente (modo prefijo, como tmux): Ctrl+B
/// —«pasar a segundo plano» en Claude Code— no hacía nada hasta tocar otra tecla. Mandado
/// dos veces, herdr le pasa uno al programa al instante. None = prefijo que no es ctrl+letra.
pub fn prefix_byte() -> Option<u8> {
    let config = dirs::home_dir()
        .and_then(|home| std::fs::read_to_string(home.join(".config/herdr/config.toml")).ok())
        .unwrap_or_default();
    prefix_byte_of(&config)
}

fn prefix_byte_of(config: &str) -> Option<u8> {
    let table = config.parse::<toml::Table>().unwrap_or_default();
    let prefix = table.get("keys").and_then(|k| k.get("prefix")).and_then(|p| p.as_str()).unwrap_or("ctrl+b");
    match prefix.to_ascii_lowercase().strip_prefix("ctrl+")?.as_bytes() {
        // Ctrl+letra = la letra con los bits altos apagados (ctrl+b → 0x02).
        [letter] if letter.is_ascii_lowercase() => Some(letter & 0x1f),
        _ => None,
    }
}

/// `JIG_PTY` estable para un `key`: un Claude que sobrevive a Jig sigue escribiendo
/// sus hooks con el mismo id, y Jig lo reconoce al volver a abrir. FNV-1a (estable
/// entre versiones, a diferencia del hasher de std).
pub fn stable_id(key: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in key.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    STABLE_ID_BASE + hash % STABLE_ID_SPAN
}

fn label_for(key: &str) -> String {
    format!("{LABEL_PREFIX}{key}")
}

/// Corre `herdr --session jig <args>` y devuelve `result`, o el error de herdr como texto.
fn cli(bin: &Path, args: &[&str]) -> Result<Value, String> {
    let mut cmd = Command::new(bin);
    cmd.args(["--session", SESSION]).args(args);
    let output = crate::tools::run_full(cmd, None, CLI_TIMEOUT).map_err(|e| format!("no pude correr herdr: {e}"))?;
    // Las respuestas salen por stdout; algunos errores (ej. servidor apagado), por stderr.
    let stdout = output.stdout;
    let has_json = stdout.lines().any(|l| l.trim_start().starts_with('{'));
    let stderr = output.stderr;
    let has_error_json = stderr.lines().any(|l| l.trim_start().starts_with('{'));
    // Algunos comandos (report-agent, run) no imprimen nada cuando salen bien.
    if !has_json && !has_error_json && output.ok {
        return Ok(Value::Null);
    }
    parse_reply(if has_json { &stdout } else { &stderr })
}

/// Una respuesta de la CLI → `result`, o `código: mensaje` si herdr devolvió error.
fn parse_reply(stdout: &str) -> Result<Value, String> {
    let line = stdout.lines().find(|l| l.trim_start().starts_with('{')).ok_or("herdr no respondió")?;
    let mut reply: Value = serde_json::from_str(line).map_err(|e| format!("respuesta de herdr ilegible: {e}"))?;
    if let Some(error) = reply.get("error") {
        let code = error["code"].as_str().unwrap_or("error");
        let message = error["message"].as_str().unwrap_or("");
        return Err(format!("{code}: {message}"));
    }
    Ok(reply["result"].take())
}

fn is_not_running(error: &str) -> bool {
    error.starts_with("server_not_running")
}

/// Levanta el servidor de la sesión `jig` si no corre. Va en su propio grupo de procesos:
/// cerrar Jig no le manda señales, y los paneles siguen vivos.
pub fn ensure_server(bin: &Path) -> Result<(), String> {
    match cli(bin, &["workspace", "list"]) {
        Ok(_) => return Ok(()),
        Err(e) if !is_not_running(&e) => return Err(e),
        Err(_) => {}
    }
    use std::os::unix::process::CommandExt;
    Command::new(bin)
        .args(["--session", SESSION, "server"])
        // Los paneles heredan el entorno del servidor: nada de la terminal o cuenta de Jig.
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("JIG_PTY")
        .env_remove("JIG_BRIDGE_DIR")
        // Heredado de un claude con puente (ej. reiniciaste herdr desde ahí): apagaría los hooks globales.
        .env_remove("JIG_BRIDGE")
        // Sin SHELL (Jig abierto desde Finder) herdr abre /bin/sh: mismo shell que la PTY directa.
        .env("SHELL", std::env::var("SHELL").unwrap_or_else(|_| crate::pty::FALLBACK_SHELL.to_string()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|e| format!("no pude arrancar herdr: {e}"))?;
    let deadline = Instant::now() + SERVER_START_TIMEOUT;
    loop {
        match cli(bin, &["workspace", "list"]) {
            Ok(_) => return Ok(()),
            Err(e) if !is_not_running(&e) || Instant::now() > deadline => {
                return Err(format!("herdr no arrancó: {e}"));
            }
            Err(_) => std::thread::sleep(SERVER_POLL),
        }
    }
}

/// Panel de la terminal `key`, si sigue vivo.
pub fn find_pane(bin: &Path, key: &str) -> Result<Option<String>, String> {
    let workspaces = cli(bin, &["workspace", "list"])?;
    let label = label_for(key);
    let Some(workspace) = workspaces["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|w| w["label"].as_str() == Some(label.as_str()))
        .and_then(|w| w["workspace_id"].as_str())
    else {
        return Ok(None);
    };
    let panes = cli(bin, &["pane", "list"])?;
    Ok(first_pane_of(&panes, workspace))
}

fn first_pane_of(panes: &Value, workspace: &str) -> Option<String> {
    panes["panes"]
        .as_array()?
        .iter()
        .find(|p| p["workspace_id"].as_str() == Some(workspace))
        .and_then(|p| p["pane_id"].as_str())
        .map(str::to_string)
}

/// `agent attach` solo acepta agentes: se marca el panel ya, sin esperar a que herdr detecte
/// a Claude (un split con shell solo nunca se detectaría). Estado `unknown`, no `idle`: un
/// estado reportado pisa lo que herdr lee en pantalla, y con `unknown` herdr sigue usando su
/// detección (trabajando, esperando), que es lo que muestran su TUI y la app del celular.
pub fn mark_attachable(bin: &Path, pane: &str) -> Result<(), String> {
    cli(bin, &["pane", "report-agent", pane, "--source", "jig", "--agent", "jig", "--state", "unknown"]).map(|_| ())
}

/// Crea la terminal `key` en `cwd` con `env` y corre `startup` (si hay) en su shell.
/// Devuelve el id del panel. `is_marked`: ver `mark_attachable`; Codex va sin marca.
pub fn create_pane(
    bin: &Path,
    key: &str,
    cwd: &Path,
    env: &[(String, String)],
    startup: Option<&str>,
    is_marked: bool,
) -> Result<String, String> {
    let cwd = cwd.to_str().ok_or("carpeta con caracteres inválidos")?;
    let label = label_for(key);
    let env_args: Vec<String> = env.iter().map(|(k, v)| format!("{k}={v}")).collect();
    let mut args = vec!["workspace", "create", "--cwd", cwd, "--label", label.as_str(), "--no-focus"];
    for pair in &env_args {
        args.extend(["--env", pair.as_str()]);
    }
    let created = cli(bin, &args)?;
    let pane = created["root_pane"]["pane_id"].as_str().ok_or("herdr no devolvió el panel")?.to_string();
    if is_marked {
        mark_attachable(bin, &pane)?;
    }
    if let Some(command) = startup {
        cli(bin, &["pane", "run", &pane, command])?;
    }
    Ok(pane)
}

/// Lo que corre la PTY de Jig para mostrar el panel.
pub fn attach_args(pane: &str) -> Vec<String> {
    ["--session", SESSION, "agent", "attach", pane].map(str::to_string).to_vec()
}

/// Como `attach_args`, pero por terminal: no exige un agente, así que el panel no se marca. La marca
/// le tapa a herdr el estado de Codex (el de Claude no: lo informa la integración de herdr).
pub fn attach_terminal_args(bin: &Path, pane: &str) -> Result<Vec<String>, String> {
    let info = cli(bin, &["pane", "get", pane])?;
    let terminal = info["pane"]["terminal_id"].as_str().ok_or("herdr no dijo qué terminal es")?;
    Ok(["--session", SESSION, "terminal", "attach", terminal].map(str::to_string).to_vec())
}

/// Procesos en primer plano del panel. Son varios si el programa se lanza con otro (npm → node → codex).
pub fn foreground_pids(bin: &Path, pane: &str) -> Vec<u32> {
    let info = cli(bin, &["pane", "process-info", "--pane", pane]).unwrap_or_default();
    let processes = info["process_info"]["foreground_processes"].as_array().into_iter().flatten();
    processes.filter_map(|p| p["pid"].as_u64()?.try_into().ok()).collect()
}

/// Conversación que informa la integración de herdr para el agente del panel.
pub fn session_in(bin: &Path, pane: &str) -> Option<String> {
    let agents = cli(bin, &["agent", "list"]).ok()?;
    let agent = agents["agents"].as_array()?.iter().find(|a| a["pane_id"].as_str() == Some(pane))?;
    agent["agent_session"]["value"].as_str().map(str::to_string)
}

/// Cierra el panel (y con él su proceso). Si ya no existe, no es error.
pub fn close_pane(bin: &Path, pane: &str) -> Result<(), String> {
    match cli(bin, &["pane", "close", pane]) {
        Err(e) if !e.starts_with("pane_not_found") => Err(e),
        _ => Ok(()),
    }
}

/// Nombre del proceso en primer plano del panel (ej. `claude`, `zsh`).
pub fn foreground(bin: &Path, pane: &str) -> Result<Option<String>, String> {
    let info = cli(bin, &["pane", "process-info", "--pane", pane])?;
    Ok(group_leader_name(&info["process_info"]))
}

/// herdr lista todo el grupo en primer plano, hijos incluidos y sin orden fijo (Claude con
/// un servidor MCP daba `node`, o `sleep`). El que cuenta es el líder del grupo, igual que
/// en la PTY directa (`process_group_leader`). Sin líder en la lista, el primero.
fn group_leader_name(info: &Value) -> Option<String> {
    let processes = info["foreground_processes"].as_array()?;
    let leader = info["foreground_process_group_id"].as_u64();
    let found = processes.iter().find(|p| leader.is_some() && p["pid"].as_u64() == leader).or(processes.first())?;
    found["name"].as_str().map(str::to_string)
}

/// Etiquetas (`key`) de todas las terminales de Jig vivas en herdr.
pub fn keys(bin: &Path) -> Result<Vec<String>, String> {
    let workspaces = cli(bin, &["workspace", "list"])?;
    Ok(workspaces["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| w["label"].as_str()?.strip_prefix(LABEL_PREFIX).map(str::to_string))
        .collect())
}

/// Conversaciones abiertas en las terminales de `project` (su ruta tal como está en la config).
pub fn sessions(bin: &Path, project: &str) -> Result<Vec<String>, String> {
    let workspaces = match cli(bin, &["workspace", "list"]) {
        // Todavía no abriste ninguna terminal.
        Err(e) if is_not_running(&e) => return Ok(Vec::new()),
        reply => reply?,
    };
    Ok(sessions_of(&workspaces, &cli(bin, &["agent", "list"])?, project))
}

fn sessions_of(workspaces: &Value, agents: &Value, project: &str) -> Vec<String> {
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let ids: Vec<Value> = list(&workspaces["workspaces"])
        .into_iter()
        // El `key` es `<proyecto>/<terminal>`: se compara entero, para no confundir `/a` con `/a/b`.
        .filter(|w| {
            let key = w["label"].as_str().and_then(|l| l.strip_prefix(LABEL_PREFIX));
            key.and_then(|k| k.rsplit_once('/')).is_some_and(|(owner, _)| owner == project)
        })
        .map(|w| w["workspace_id"].clone())
        .collect();
    list(&agents["agents"])
        .iter()
        .filter(|a| ids.contains(&a["workspace_id"]))
        .filter_map(|a| a["agent_session"]["value"].as_str().map(str::to_string))
        .collect()
}

/// Lo que herdr lee en la pantalla de un agente.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct AgentStatus {
    /// `claude` o `codex`.
    agent: String,
    /// `idle`, `working`, `blocked` o `done`.
    status: String,
    /// Sube con cada cambio de estado: delata un turno que cupo entre dos consultas. 0 = no informa.
    seq: u64,
}

/// Estado del agente en la terminal principal de cada proyecto, por ruta. `unknown` no se
/// incluye: es no saber.
fn main_statuses(snapshot: &Value) -> HashMap<String, AgentStatus> {
    let list = |key: &str| snapshot[key].as_array().into_iter().flatten();
    let projects: HashMap<&str, &str> = list("workspaces")
        .filter_map(|w| {
            let key = w["label"].as_str()?.strip_prefix(LABEL_PREFIX)?;
            // `<proyecto>/main`: los splits y las terminales de la config no cuentan.
            Some((w["workspace_id"].as_str()?, key.strip_suffix(MAIN_SUFFIX)?))
        })
        .collect();
    list("agents")
        .filter_map(|a| {
            // Una terminal sin agente figura como `jig` (ver `mark_attachable`).
            let agent = a["agent"].as_str().filter(|name| ["claude", "codex"].contains(name))?.to_string();
            let project = projects.get(a["workspace_id"].as_str()?)?;
            let status = a["agent_status"].as_str().filter(|s| *s != "unknown")?;
            let seq = a["state_change_seq"].as_u64().unwrap_or(0);
            Some((project.to_string(), AgentStatus { agent, status: status.to_string(), seq }))
        })
        .collect()
}

/// Para los agentes que no mandan avisos a Jig (Codex y los Claude que restaura herdr). Vacío si
/// herdr no está o su servidor no corre: preguntar no lo arranca.
#[tauri::command]
pub async fn herdr_statuses() -> Result<HashMap<String, AgentStatus>, String> {
    let Some(bin) = binary() else { return Ok(HashMap::new()) };
    crate::git::blocking(move || match cli(&bin, &["api", "snapshot"]) {
        Err(e) if is_not_running(&e) => Ok(HashMap::new()),
        reply => Ok(main_statuses(&reply?["snapshot"])),
    })
    .await
}

/// «Detener todos los agentes»: para el servidor de la sesión `jig` (y todo lo que corre ahí).
pub fn stop_all(bin: &Path) -> Result<(), String> {
    let mut cmd = Command::new(bin);
    cmd.args(["session", "stop", SESSION]);
    crate::tools::run(cmd, None, CLI_TIMEOUT).map(|_| ())
}

/// «Detener todos los agentes» (menú): corta todo lo que corre en herdr.
#[tauri::command]
pub async fn herdr_stop_all() -> Result<(), String> {
    let Some(bin) = binary() else { return Ok(()) };
    crate::git::blocking(move || stop_all(&bin)).await
}

/// Cierra las terminales de herdr cuyo `key` ya no existe en Jig (split cerrado o proyecto
/// quitado con Jig cerrado). Devuelve cuántas cerró.
#[tauri::command]
pub async fn herdr_prune(keep: Vec<String>) -> Result<usize, String> {
    let Some(bin) = binary() else { return Ok(0) };
    crate::git::blocking(move || {
        let mut closed = 0;
        for key in keys(&bin)?.into_iter().filter(|k| !keep.contains(k)) {
            if let Some(pane) = find_pane(&bin, &key)? {
                close_pane(&bin, &pane)?;
                crate::claude_bridge::forget_herdr(stable_id(&key));
                closed += 1;
            }
        }
        Ok(closed)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_ids_are_deterministic_and_out_of_the_session_range() {
        assert_eq!(stable_id("Atlas/main"), stable_id("Atlas/main"));
        assert_ne!(stable_id("Atlas/main"), stable_id("Atlas/split-1"));
        assert!(stable_id("x") >= STABLE_ID_BASE);
    }

    #[test]
    fn prefix_is_read_from_the_config_with_ctrl_b_as_default() {
        assert_eq!(prefix_byte_of(""), Some(0x02));
        assert_eq!(prefix_byte_of("[keys]\nprefix = \"ctrl+a\""), Some(0x01));
        assert_eq!(prefix_byte_of("[keys]\nprefix = \"alt+space\""), None);
        assert_eq!(prefix_byte_of("no es toml ["), Some(0x02));
    }

    #[test]
    fn replies_and_errors_are_read_from_the_json() {
        let ok = r#"{"id":"cli:pane:close","result":{"type":"ok"}}"#;
        assert_eq!(parse_reply(ok).unwrap()["type"], "ok");
        let missing = r#"{"error":{"code":"pane_not_found","message":"pane w9:p9 not found"},"id":"cli:pane:get"}"#;
        assert_eq!(parse_reply(missing).unwrap_err(), "pane_not_found: pane w9:p9 not found");
        assert!(parse_reply("").is_err());
    }

    #[test]
    fn foreground_is_the_group_leader_not_its_children() {
        let info: Value = serde_json::from_str(
            r#"{"foreground_process_group_id":78136,"foreground_processes":[{"pid":78137,"name":"sleep"},{"pid":78136,"name":"claude.exe"}]}"#,
        )
        .unwrap();
        assert_eq!(group_leader_name(&info).as_deref(), Some("claude.exe"));
        let alone: Value = serde_json::from_str(r#"{"foreground_processes":[{"pid":1,"name":"zsh"}]}"#).unwrap();
        assert_eq!(group_leader_name(&alone).as_deref(), Some("zsh"));
        assert_eq!(group_leader_name(&Value::Null), None);
    }

    #[test]
    fn panes_are_found_by_workspace() {
        let panes: Value = serde_json::from_str(
            r#"{"panes":[{"pane_id":"w1:p1","workspace_id":"w1"},{"pane_id":"w2:p1","workspace_id":"w2"}]}"#,
        )
        .unwrap();
        assert_eq!(first_pane_of(&panes, "w2").as_deref(), Some("w2:p1"));
        assert_eq!(first_pane_of(&panes, "w3"), None);
    }

    #[test]
    fn sessions_belong_to_the_exact_project() {
        let workspaces = serde_json::json!({ "workspaces": [
            { "label": "jig:/x/a/main", "workspace_id": "w1" },
            { "label": "jig:/x/a/b/main", "workspace_id": "w2" },
            { "label": "a mano", "workspace_id": "w3" }
        ]});
        let agents = serde_json::json!({ "agents": [
            { "workspace_id": "w1", "agent_session": { "value": "uno" } },
            { "workspace_id": "w2", "agent_session": { "value": "dos" } },
            { "workspace_id": "w1", "agent_session": null },
            { "workspace_id": "w3", "agent_session": { "value": "tres" } }
        ]});
        assert_eq!(sessions_of(&workspaces, &agents, "/x/a"), ["uno"]);
        assert_eq!(sessions_of(&workspaces, &agents, "/x/a/b"), ["dos"]);
        assert!(sessions_of(&workspaces, &Value::Null, "/x/a").is_empty());
    }

    #[test]
    fn statuses_come_only_from_agents_in_the_main_terminal() {
        let snapshot = serde_json::json!({
            "workspaces": [
                { "label": "jig:/x/a/main", "workspace_id": "w1" },
                { "label": "jig:/x/a/b/main", "workspace_id": "w2" },
                { "label": "jig:/x/a/split:1", "workspace_id": "w3" },
                { "label": "jig:/x/shell/main", "workspace_id": "w4" },
                { "label": "jig:/x/raro/main", "workspace_id": "w5" },
                { "label": "/x/ajeno/main", "workspace_id": "w6" },
                { "label": "jig:/x/codex/main", "workspace_id": "w7" }
            ],
            "agents": [
                { "workspace_id": "w1", "agent": "claude", "agent_status": "idle", "state_change_seq": 43 },
                // Un herdr que no informa el número de cambio.
                { "workspace_id": "w2", "agent": "claude", "agent_status": "working" },
                { "workspace_id": "w3", "agent": "claude", "agent_status": "blocked" },
                { "workspace_id": "w4", "agent": "jig", "agent_status": "idle" },
                { "workspace_id": "w5", "agent": "claude", "agent_status": "unknown" },
                { "workspace_id": "w6", "agent": "claude", "agent_status": "done" },
                { "workspace_id": "w7", "agent": "codex", "agent_status": "blocked", "state_change_seq": 12 }
            ]
        });
        let expected = [("/x/a", "claude", "idle", 43), ("/x/a/b", "claude", "working", 0), ("/x/codex", "codex", "blocked", 12)]
            .map(|(path, agent, status, seq)| {
                (path.to_string(), AgentStatus { agent: agent.to_string(), status: status.to_string(), seq })
            });
        assert_eq!(main_statuses(&snapshot), HashMap::from(expected));
        assert!(main_statuses(&Value::Null).is_empty());
    }

    /// Solo lee: `cargo test -- --ignored statuses_of_the_real_herdr --nocapture`.
    #[test]
    #[ignore]
    fn statuses_of_the_real_herdr() {
        let bin = binary().expect("herdr instalado");
        let statuses = main_statuses(&cli(&bin, &["api", "snapshot"]).unwrap()["snapshot"]);
        // Sin rutas: son proyectos de verdad.
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for claude in statuses.values() {
            *counts.entry(&claude.status).or_default() += 1;
        }
        eprintln!("{counts:?}");
        assert!(!statuses.is_empty());
        assert!(statuses.values().any(|claude| claude.seq > 0), "herdr dejó de informar state_change_seq");
    }

    /// Contra un herdr real (sesión `jig`): `cargo test -- --ignored herdr_roundtrip`.
    #[test]
    #[ignore]
    fn herdr_roundtrip() {
        let bin = binary().expect("herdr instalado");
        // La sesión `jig` es la de verdad: si ya corre (Jig abierto), no se toca.
        if cli(&bin, &["workspace", "list"]).is_ok() {
            eprintln!("herdr_roundtrip: la sesión jig está en uso; cerrá Jig y `herdr session stop jig` para correrlo");
            return;
        }
        ensure_server(&bin).unwrap();
        let key = format!("test/{}", std::process::id());
        let env = [("JIG_PTY".to_string(), stable_id(&key).to_string())];
        let pane = create_pane(&bin, &key, &std::env::temp_dir(), &env, Some("sleep 30"), true).unwrap();
        assert_eq!(find_pane(&bin, &key).unwrap().as_deref(), Some(pane.as_str()));
        assert!(keys(&bin).unwrap().contains(&key));
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(foreground(&bin, &pane).unwrap().as_deref(), Some("sleep"));
        close_pane(&bin, &pane).unwrap();
        assert_eq!(find_pane(&bin, &key).unwrap(), None);
        close_pane(&bin, &pane).unwrap(); // ya cerrado: no es error
    }
}
