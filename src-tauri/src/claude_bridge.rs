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

/// `~/.config/jig/claude`.
pub fn bridge_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".config/jig/claude"))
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
            "UserPromptSubmit": hook("prompt"),
            "Stop": hook("stop"),
            "Notification": hook("notification")
        }
    })
}

fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("jig-tmp");
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path)
}

/// Escribe scripts y settings, y vacía los estados viejos (los ids de PTY
/// vuelven a empezar en cada arranque: un archivo viejo apuntaría a otra terminal).
pub fn install(dir: &Path) -> std::io::Result<()> {
    for sub in ["", "events", "status"] {
        let d = dir.join(sub);
        fs::create_dir_all(&d)?;
        fs::set_permissions(&d, fs::Permissions::from_mode(0o700))?;
    }
    for sub in ["events", "status"] {
        for entry in fs::read_dir(dir.join(sub))?.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
    write_atomic(&dir.join("hook.sh"), HOOK_SH)?;
    write_atomic(&dir.join("statusline.sh"), STATUSLINE_SH)?;
    let settings = serde_json::to_string_pretty(&settings_json(dir)).map_err(std::io::Error::other)?;
    write_atomic(&dir.join("settings.json"), &settings)
}

/// `claude …` → `claude --settings '<jig>' …`, solo si el archivo existe:
/// con un `--settings` inexistente Claude no arranca.
pub fn inject_settings(command: &str, settings: &Path) -> String {
    let is_claude = command == "claude" || command.starts_with("claude ");
    if !is_claude || !settings.is_file() {
        return command.to_string();
    }
    format!("claude --settings {}{}", shell_quote(settings), &command["claude".len()..])
}

/// Se llama cuando una terminal muere: su estado ya no vale.
pub fn forget(pty: u32) {
    if let Some(dir) = bridge_dir() {
        let _ = fs::remove_file(dir.join("events").join(format!("{pty}.json")));
        let _ = fs::remove_file(dir.join("status").join(format!("{pty}.json")));
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BridgeMsg {
    /// prompt | stop | notification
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
    if !matches!(event, "prompt" | "stop" | "notification") {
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
    let dir = bridge_dir().ok_or("sin home")?;
    if !dir.join("settings.json").is_file() {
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
        let settings = dir.join("settings.json");
        let q = shell_quote(&settings);
        assert_eq!(inject_settings("claude", &settings), format!("claude --settings {q}"));
        assert_eq!(inject_settings("claude --continue", &settings), format!("claude --settings {q} --continue"));
        assert_eq!(inject_settings("claudette", &settings), "claudette");
        assert_eq!(inject_settings("npm run dev", &settings), "npm run dev");
        assert_eq!(inject_settings("claude", Path::new("/no/existe.json")), "claude");
        let json: Value = serde_json::from_str(&fs::read_to_string(&settings).unwrap()).unwrap();
        assert!(json["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().ends_with("stop"));
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quotes_paths_with_spaces_and_quotes() {
        assert_eq!(shell_quote(Path::new("/a b/it's")), r"'/a b/it'\''s'");
    }

    #[test]
    fn reads_events_and_status() {
        let dir = std::env::temp_dir().join(format!("jig-bridge-read-{}", std::process::id()));
        install(&dir).unwrap();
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
        fs::remove_dir_all(&dir).unwrap();
    }
}
