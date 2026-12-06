//! Puente con Claude Code: Jig lanza `claude --settings <archivo de Jig>` y ese
//! archivo suma hooks (UserPromptSubmit, Stop, Notification) y un statusLine.
//! No se toca `~/.claude/settings.json`: los hooks se suman a los tuyos solo en
//! las terminales de Jig, y el statusLine de Jig vuelve a llamar al tuyo.
//!
//! Los scripts escriben un archivo por terminal (`JIG_PTY`) en una carpeta 0700;
//! un watcher los lee y se los pasa al frontend ya validados.
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    Config as DebounceConfig, DebounceEventResult, Debouncer, NoCache, new_debouncer_opt,
};
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;

const DEBOUNCE: Duration = Duration::from_millis(120);
/// Un archivo de estado más grande que esto no es de Claude: se ignora.
const MAX_FILE_BYTES: u64 = 256 * 1024;

const HOOK_SH: &str = r#"#!/bin/sh
# Jig: avisa a la app qué hace Claude en esta terminal. Nunca bloquea ni imprime.
input=$(cat)
case "$JIG_PTY" in ''|*[!0-9]*) exit 0 ;; esac
[ -n "$JIG_BRIDGE_DIR" ] || exit 0
tmp="$JIG_BRIDGE_DIR/events/.$JIG_PTY.$$"
printf '{"event":"%s","ts":%s,"payload":%s}\n' "$1" "$(date +%s)" "${input:-null}" > "$tmp" 2>/dev/null \
  && mv -f "$tmp" "$JIG_BRIDGE_DIR/events/$JIG_PTY.json" 2>/dev/null
exit 0
"#;

const STATUSLINE_SH: &str = r#"#!/bin/sh
# Jig: guarda el estado de Claude (contexto, costo, límites) y muestra tu statusLine de siempre.
input=$(cat)
case "$JIG_PTY" in ''|*[!0-9]*) ;; *)
  if [ -n "$JIG_BRIDGE_DIR" ]; then
    tmp="$JIG_BRIDGE_DIR/status/.$JIG_PTY.$$"
    printf '%s' "$input" > "$tmp" 2>/dev/null && mv -f "$tmp" "$JIG_BRIDGE_DIR/status/$JIG_PTY.json" 2>/dev/null
  fi ;;
esac
user=$(jq -r '.statusLine.command // empty' "$HOME/.claude/settings.json" 2>/dev/null)
case "$user" in ''|*jig/claude/statusline.sh*) exit 0 ;; esac
printf '%s' "$input" | /bin/sh -c "$user"
"#;

/// `~/.config/jig/claude`: scripts y settings (compartidos).
pub fn bridge_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".config/jig/claude"))
}

/// `…/run/<pid>`: eventos y estados de ESTA instancia de Jig. Dos Jig abiertos
/// (el .app y el de desarrollo) numeran sus terminales desde 0: con una carpeta
/// compartida se robarían los avisos.
pub fn run_dir() -> Option<PathBuf> {
    bridge_dir().map(|d| d.join("run").join(std::process::id().to_string()))
}

fn is_alive(pid: u32) -> bool {
    std::process::Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Ruta citada para una línea de shell (`'…'` con las comillas simples escapadas).
fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

fn settings_json(dir: &Path) -> Value {
    let hook = |event: &str| {
        serde_json::json!([{ "hooks": [{
            "type": "command",
            "command": format!("/bin/sh {} {event}", shell_quote(&dir.join("hook.sh"))),
            "timeout": 5
        }]}])
    };
    serde_json::json!({
        "statusLine": {
            "type": "command",
            "command": format!("/bin/sh {}", shell_quote(&dir.join("statusline.sh")))
        },
        "hooks": {
            "SessionStart": hook("start"),
            "UserPromptSubmit": hook("prompt"),
            "Stop": hook("stop"),
            // Turno cortado por un error de la API: también terminó.
            "StopFailure": hook("stop"),
            "Notification": hook("notification"),
            "SessionEnd": hook("end")
        }
    })
}

fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("jig-tmp");
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path)
}

/// Escribe scripts y settings, prepara la carpeta de esta instancia y borra las
/// de instancias que ya no existen.
pub fn install(dir: &Path) -> std::io::Result<()> {
    install_at(dir, &dir.join("run").join(std::process::id().to_string()))
}

fn install_at(dir: &Path, run: &Path) -> std::io::Result<()> {
    for d in [dir.to_path_buf(), dir.join("run"), run.join("events"), run.join("status")] {
        fs::create_dir_all(&d)?;
        fs::set_permissions(&d, fs::Permissions::from_mode(0o700))?;
    }
    for entry in fs::read_dir(dir.join("run"))?.flatten() {
        let stale = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()).is_some_and(|pid| !is_alive(pid));
        if stale {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    // Restos de la versión anterior (carpetas compartidas).
    let _ = fs::remove_dir_all(dir.join("events"));
    let _ = fs::remove_dir_all(dir.join("status"));
    write_atomic(&dir.join("hook.sh"), HOOK_SH)?;
    write_atomic(&dir.join("statusline.sh"), STATUSLINE_SH)?;
    let settings = serde_json::to_string_pretty(&settings_json(dir)).map_err(std::io::Error::other)?;
    write_atomic(&dir.join("settings.json"), &settings)
}

/// `claude …` (o `command claude …`, que usa "Nueva conversación" para saltear
/// alias) → con `--settings '<jig>'`, solo si el archivo existe: con un
/// `--settings` inexistente Claude no arranca.
pub fn inject_settings(command: &str, settings: &Path) -> String {
    if !settings.is_file() {
        return command.to_string();
    }
    for prefix in ["command claude", "claude"] {
        if command == prefix || command.starts_with(&format!("{prefix} ")) {
            return format!("{prefix} --settings {}{}", shell_quote(settings), &command[prefix.len()..]);
        }
    }
    command.to_string()
}

/// Se llama cuando una terminal muere: su estado ya no vale.
pub fn forget(pty: u32) {
    if let Some(dir) = run_dir() {
        let _ = fs::remove_file(dir.join("events").join(format!("{pty}.json")));
        let _ = fs::remove_file(dir.join("status").join(format!("{pty}.json")));
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BridgeMsg {
    /// start | prompt | stop | notification | end
    Event { pty: u32, event: String, ts: u64, message: Option<String> },
    #[serde(rename_all = "camelCase")]
    Status {
        pty: u32,
        model: Option<String>,
        context_pct: Option<f64>,
        cost_usd: Option<f64>,
        lines_added: Option<u64>,
        lines_removed: Option<u64>,
        five_hour_pct: Option<f64>,
        five_hour_resets: Option<String>,
        seven_day_pct: Option<f64>,
        seven_day_resets: Option<String>,
    },
}

fn as_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_status(pty: u32, v: &Value) -> BridgeMsg {
    let limit = |name: &str, field: &str| v["rate_limits"][name][field].clone();
    BridgeMsg::Status {
        pty,
        model: v["model"]["display_name"].as_str().map(str::to_string),
        context_pct: v["context_window"]["used_percentage"].as_f64(),
        cost_usd: v["cost"]["total_cost_usd"].as_f64(),
        lines_added: v["cost"]["total_lines_added"].as_u64(),
        lines_removed: v["cost"]["total_lines_removed"].as_u64(),
        five_hour_pct: limit("five_hour", "used_percentage").as_f64(),
        five_hour_resets: as_text(&limit("five_hour", "resets_at")),
        seven_day_pct: limit("seven_day", "used_percentage").as_f64(),
        seven_day_resets: as_text(&limit("seven_day", "resets_at")),
    }
}

fn parse_event(pty: u32, v: &Value) -> Option<BridgeMsg> {
    let event = v["event"].as_str()?;
    if !matches!(event, "start" | "prompt" | "stop" | "notification" | "end") {
        return None;
    }
    // "Claude te espera" a los 60 s de terminar: ya avisó el Stop, no se repite.
    if event == "notification" && v["payload"]["notification_type"] == "idle_prompt" {
        return None;
    }
    Some(BridgeMsg::Event {
        pty,
        event: event.to_string(),
        ts: v["ts"].as_u64().unwrap_or(0),
        message: v["payload"]["message"].as_str().map(|m| m.chars().take(300).collect()),
    })
}

/// `…/events/12.json` o `…/status/12.json` → mensaje validado.
pub fn read_msg(path: &Path) -> Option<BridgeMsg> {
    let pty: u32 = path.file_stem()?.to_str()?.parse().ok()?;
    if path.extension()? != "json" || fs::metadata(path).ok()?.len() > MAX_FILE_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
    match path.parent()?.file_name()?.to_str()? {
        "events" => parse_event(pty, &v),
        "status" => Some(parse_status(pty, &v)),
        _ => None,
    }
}

#[derive(Default)]
pub struct BridgeState(Mutex<Option<Debouncer<RecommendedWatcher, NoCache>>>);

/// Instala el puente y empieza a mirar la carpeta. Si algo falla, Jig sigue
/// igual (sin `--settings`, con la detección por actividad de la terminal).
#[tauri::command]
pub fn claude_bridge_start(state: State<'_, BridgeState>, on_msg: Channel<BridgeMsg>) -> Result<(), String> {
    // Ya instalado en el setup (antes de las terminales). Si eso falló, no hay puente.
    let dir = run_dir().ok_or("sin home")?;
    if !dir.join("events").is_dir() {
        return Err("el puente con Claude no se pudo instalar".into());
    }
    let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
        DebounceConfig::default().with_timeout(DEBOUNCE),
        move |result: DebounceEventResult| {
            let Ok(events) = result else { return };
            let mut paths: Vec<PathBuf> = events.into_iter().flat_map(|e| e.event.paths).collect();
            paths.sort();
            paths.dedup();
            for msg in paths.iter().filter_map(|p| read_msg(p)) {
                if on_msg.send(msg).is_err() {
                    return;
                }
            }
        },
        NoCache::new(),
    )
    .map_err(|e| e.to_string())?;
    debouncer.watch(&dir, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    *state.0.lock().map_err(|e| e.to_string())? = Some(debouncer);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_only_into_claude_and_only_if_installed() {
        let dir = std::env::temp_dir().join(format!("jig-bridge-{}", std::process::id()));
        install(&dir).unwrap();
        // Carpeta de una instancia muerta: se limpia al arrancar.
        fs::create_dir_all(dir.join("run/999999/events")).unwrap();
        install(&dir).unwrap();
        assert!(!dir.join("run/999999").exists());
        assert!(dir.join(format!("run/{}/events", std::process::id())).is_dir());
        let settings = dir.join("settings.json");
        let q = shell_quote(&settings);
        assert_eq!(inject_settings("claude", &settings), format!("claude --settings {q}"));
        assert_eq!(inject_settings("claude --continue", &settings), format!("claude --settings {q} --continue"));
        assert_eq!(inject_settings("claudette", &settings), "claudette");
        assert_eq!(inject_settings("command claude", &settings), format!("command claude --settings {q}"));
        assert_eq!(inject_settings("npm run dev", &settings), "npm run dev");
        assert_eq!(inject_settings("claude", Path::new("/no/existe.json")), "claude");
        let json: Value = serde_json::from_str(&fs::read_to_string(&settings).unwrap()).unwrap();
        assert!(json["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().ends_with("stop"));
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Con un `claude` real: `cargo test -- --ignored real_claude_bridge --nocapture`.
    /// Usa los archivos generados, en una carpeta temporal (no toca ~/.config).
    #[test]
    #[ignore]
    fn real_claude_bridge() {
        let base = std::env::temp_dir().join(format!("jig-real-bridge-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        install(&base).unwrap();
        let run = base.join(format!("run/{}", std::process::id()));
        let command = inject_settings("claude -p --model haiku --no-session-persistence", &base.join("settings.json"));
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let out = std::process::Command::new(shell)
            .args(["-l", "-c", &format!("echo 'respondé solo: ok' | {command}")])
            .current_dir(std::env::temp_dir())
            .env("JIG_PTY", "42")
            .env("JIG_BRIDGE_DIR", &run)
            .output()
            .unwrap();
        println!("claude: {}", String::from_utf8_lossy(&out.stdout).trim());
        let msg = read_msg(&run.join("events/42.json"));
        println!("evento: {msg:?}");
        assert!(matches!(msg, Some(BridgeMsg::Event { pty: 42, .. })), "el hook escribió un evento válido");
        // Para probar a mano en una PTY interactiva con los mismos archivos.
        if std::env::var("JIG_KEEP").is_ok() {
            println!("settings: {}\nrun: {}\ncommand: {}", base.join("settings.json").display(), run.display(), inject_settings("claude --continue", &base.join("settings.json")));
            return;
        }
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn quotes_paths_with_spaces_and_quotes() {
        assert_eq!(shell_quote(Path::new("/a b/it's")), r"'/a b/it'\''s'");
    }

    #[test]
    fn reads_events_and_status() {
        let base = std::env::temp_dir().join(format!("jig-bridge-read-{}", std::process::id()));
        install(&base).unwrap();
        let dir = base.join(format!("run/{}", std::process::id()));
        let ev = dir.join("events/4.json");
        fs::write(&ev, r#"{"event":"notification","ts":5,"payload":{"message":"Claude needs your permission"}}"#).unwrap();
        assert_eq!(
            read_msg(&ev),
            Some(BridgeMsg::Event {
                pty: 4,
                event: "notification".into(),
                ts: 5,
                message: Some("Claude needs your permission".into())
            })
        );
        fs::write(&ev, r#"{"event":"rm -rf","ts":5,"payload":null}"#).unwrap();
        assert_eq!(read_msg(&ev), None, "eventos desconocidos se ignoran");
        fs::write(&ev, r#"{"event":"notification","ts":5,"payload":{"notification_type":"idle_prompt","message":"waiting"}}"#).unwrap();
        assert_eq!(read_msg(&ev), None, "el aviso de inactividad no se repite");
        let st = dir.join("status/4.json");
        fs::write(
            &st,
            r#"{"model":{"display_name":"Opus"},"context_window":{"used_percentage":42.5},
               "cost":{"total_cost_usd":1.25},"rate_limits":{"five_hour":{"used_percentage":30,"resets_at":1796}}}"#,
        )
        .unwrap();
        let Some(BridgeMsg::Status { context_pct, five_hour_pct, five_hour_resets, seven_day_pct, .. }) = read_msg(&st)
        else {
            panic!("status")
        };
        assert_eq!((context_pct, five_hour_pct, seven_day_pct), (Some(42.5), Some(30.0), None));
        assert_eq!(five_hour_resets.as_deref(), Some("1796"));
        assert_eq!(read_msg(&dir.join("status/x.json")), None);
        fs::remove_dir_all(&base).unwrap();
    }
}
