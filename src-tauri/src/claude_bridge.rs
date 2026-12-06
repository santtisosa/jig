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
# Sesión que empieza o termina: no quedan herramientas ni subagentes de la anterior.
case "$1" in start|end) rm -f "$JIG_BRIDGE_DIR/sub/$JIG_PTY-"*.json "$JIG_BRIDGE_DIR/tool/$JIG_PTY.json" 2>/dev/null ;; esac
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

const TOOL_SH: &str = r#"#!/bin/sh
# Jig: qué herramienta usa Claude ahora y qué subagentes corren. Solo el nombre y
# un objetivo recortado (ruta o comando), nunca el input completo. Sin jq, nada.
case "$JIG_PTY" in ''|*[!0-9]*) cat >/dev/null; exit 0 ;; esac
[ -n "$JIG_BRIDGE_DIR" ] || { cat >/dev/null; exit 0; }
command -v jq >/dev/null 2>&1 || { cat >/dev/null; exit 0; }
input=$(cat)
d="$JIG_BRIDGE_DIR"
now=$(date +%s)
case "$1" in
  pre)
    out=$(printf '%s' "$input" | jq -c --argjson ts "$now" '{id: (.tool_use_id // ""), tool: (.tool_name // "?"), target: (if .tool_input.file_path then (.tool_input.file_path | tostring | .[0:1024]) else ((.tool_input.command // .tool_input.pattern // .tool_input.url // .tool_input.skill // .tool_input.description // "") | tostring | gsub("[\\n\\r\\t]"; " ") | .[0:1024]) end), agent: (.agent_type // null), ts: $ts}' 2>/dev/null) || exit 0
    tmp="$d/tool/.$JIG_PTY.$$"
    printf '%s' "$out" > "$tmp" 2>/dev/null && mv -f "$tmp" "$d/tool/$JIG_PTY.json" 2>/dev/null ;;
  post)
    # Solo si terminó la misma herramienta que está anotada (puede haber otras en paralelo).
    id=$(printf '%s' "$input" | jq -r '.tool_use_id // ""' 2>/dev/null)
    cur=$(jq -r '.id // ""' "$d/tool/$JIG_PTY.json" 2>/dev/null)
    [ -n "$id" ] && [ "$id" = "$cur" ] && rm -f "$d/tool/$JIG_PTY.json" ;;
  substart|substop)
    id=$(printf '%s' "$input" | jq -r '.agent_id // ""' 2>/dev/null)
    case "$id" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
    f="$d/sub/$JIG_PTY-$id.json"
    if [ "$1" = substart ]; then
      printf '%s' "$input" | jq -c --argjson ts "$now" '{type: (.agent_type // "agente"), ts: $ts}' > "$f" 2>/dev/null
    else
      rm -f "$f"
    fi ;;
esac
exit 0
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
    let tool = |kind: &str| {
        serde_json::json!([{ "hooks": [{
            "type": "command",
            "command": format!("/bin/sh {} {kind}", shell_quote(&dir.join("tool.sh"))),
            "timeout": 5
        }]}])
    };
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
            "SessionEnd": hook("end"),
            "PreToolUse": tool("pre"),
            "PostToolUse": tool("post"),
            "PostToolUseFailure": tool("post"),
            "SubagentStart": tool("substart"),
            "SubagentStop": tool("substop")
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
    for d in [dir.to_path_buf(), dir.join("run"), run.join("events"), run.join("status"), run.join("tool"), run.join("sub")] {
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
    write_atomic(&dir.join("tool.sh"), TOOL_SH)?;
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
        let _ = fs::remove_file(dir.join("tool").join(format!("{pty}.json")));
        for entry in fs::read_dir(dir.join("sub")).into_iter().flatten().flatten() {
            if entry.file_name().to_string_lossy().starts_with(&format!("{pty}-")) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Subagent {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub since: u64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BridgeMsg {
    /// Herramienta en curso (`tool: None` = ninguna).
    Tool { pty: u32, tool: Option<String>, target: Option<String>, agent: Option<String>, since: u64 },
    /// Subagentes corriendo ahora en esa terminal.
    Subagents { pty: u32, list: Vec<Subagent> },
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

/// `tool/12.json`: si no existe, la herramienta terminó.
fn read_tool(pty: u32, path: &Path) -> BridgeMsg {
    let v: Option<Value> = fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok());
    let text = |v: &Value, k: &str| v[k].as_str().filter(|s| !s.is_empty()).map(|s| s.chars().take(1024).collect::<String>());
    match v {
        Some(v) => BridgeMsg::Tool {
            pty,
            tool: text(&v, "tool"),
            target: text(&v, "target"),
            agent: text(&v, "agent"),
            since: v["ts"].as_u64().unwrap_or(0),
        },
        None => BridgeMsg::Tool { pty, tool: None, target: None, agent: None, since: 0 },
    }
}

/// `sub/12-agent-x.json`: todos los subagentes vivos de esa terminal.
fn read_subagents(pty: u32, dir: &Path) -> BridgeMsg {
    let prefix = format!("{pty}-");
    let mut list: Vec<Subagent> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let id = name.strip_prefix(&prefix)?.strip_suffix(".json")?.to_string();
            let v: Value = serde_json::from_str(&fs::read_to_string(e.path()).ok()?).ok()?;
            Some(Subagent { id, kind: v["type"].as_str().unwrap_or("agente").chars().take(60).collect(), since: v["ts"].as_u64().unwrap_or(0) })
        })
        .collect();
    list.sort_by_key(|s| s.since);
    BridgeMsg::Subagents { pty, list }
}

/// `…/events/12.json` o `…/status/12.json` → mensaje validado.
pub fn read_msg(path: &Path) -> Option<BridgeMsg> {
    let parent = path.parent()?;
    let stem = path.file_stem()?.to_str()?;
    match parent.file_name()?.to_str()? {
        "tool" => return stem.parse().ok().map(|pty| read_tool(pty, path)),
        "sub" => return stem.split('-').next()?.parse().ok().map(|pty| read_subagents(pty, parent)),
        _ => {}
    }
    let pty: u32 = stem.parse().ok()?;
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
        // Herramienta en curso y subagentes (y el temporal `.12.123` no cuenta).
        fs::write(dir.join("tool/4.json"), r#"{"id":"t1","tool":"Bash","target":"npm test","agent":null,"ts":9}"#).unwrap();
        assert!(matches!(read_msg(&dir.join("tool/4.json")), Some(BridgeMsg::Tool { tool: Some(ref t), since: 9, .. }) if t == "Bash"));
        fs::remove_file(dir.join("tool/4.json")).unwrap();
        assert!(matches!(read_msg(&dir.join("tool/4.json")), Some(BridgeMsg::Tool { tool: None, .. })));
        fs::write(dir.join("sub/4-agent-a1.json"), r#"{"type":"Explore","ts":3}"#).unwrap();
        fs::write(dir.join("sub/5-agent-b2.json"), r#"{"type":"Plan","ts":3}"#).unwrap();
        let Some(BridgeMsg::Subagents { pty: 4, list }) = read_msg(&dir.join("sub/4-agent-a1.json")) else { panic!("subagentes") };
        assert_eq!(list, vec![Subagent { id: "agent-a1".into(), kind: "Explore".into(), since: 3 }]);
        fs::remove_dir_all(&base).unwrap();
    }
}
