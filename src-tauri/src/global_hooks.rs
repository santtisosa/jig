//! Hooks globales de Jig: las mismas entradas del `--settings` de Jig, escritas en el
//! `settings.json` de Claude (Principal y cada cuenta). Cubren los Claude que no lanzó
//! Jig: los que herdr restaura con `claude --resume <id>` y los que se escriben a mano.
//! Cada comando corre solo dentro de Jig y nunca dos veces (ver `guard`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::claude_bridge;

/// Corre `command` solo si el Claude no trae ya los hooks por `--settings`
/// (`JIG_BRIDGE`, pty.rs) y está en una terminal de Jig. Fuera de Jig no hace nada,
/// ni siquiera el `cat` del contexto de jig-send. Salteado sale con 0.
// ponytail: un `claude` lanzado desde un claude restaurado (ej. `claude -p` en su Bash)
// hereda JIG_PTY sin JIG_BRIDGE y reporta como el panel: puede marcarlo libre mientras el
// padre trabaja. Si molesta, distinguir por session_id del payload contra el del panel.
fn guard(command: &str) -> String {
    format!(r#"if [ -z "$JIG_BRIDGE" ] && {{ [ -n "$JIG_PTY" ] || [ "$HERDR_SESSION" = jig ]; }}; then {command}; fi"#)
}

/// Las entradas de `claude_bridge::hook_entries` con cada comando protegido.
fn global_entries(dir: &Path) -> Value {
    let mut entries = claude_bridge::hook_entries(dir);
    let commands = entries
        .as_object_mut()
        .into_iter()
        .flat_map(|events| events.values_mut())
        .filter_map(Value::as_array_mut)
        .flatten()
        .filter_map(|group| group.get_mut("hooks").and_then(Value::as_array_mut))
        .flatten()
        .filter_map(|hook| hook.get_mut("command"));
    for command in commands {
        if let Some(text) = command.as_str() {
            *command = Value::String(guard(text));
        }
    }
    entries
}

/// Un hook es de Jig si su comando apunta a la carpeta del puente.
fn is_jig_hook(hook: &Value, marker: &str) -> bool {
    hook.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(marker))
}

/// Copia de `settings` sin los hooks de Jig. Un grupo que queda vacío se va, igual que
/// un evento sin grupos y `hooks` sin eventos. El resto queda igual y en su orden.
fn unmerge(settings: &Value, marker: &str) -> Value {
    let mut out = settings.clone();
    let Some(hooks) = out.get_mut("hooks").and_then(Value::as_object_mut) else { return out };
    let cleaned: Map<String, Value> = hooks
        .iter()
        .filter_map(|(event, groups)| {
            let Some(groups) = groups.as_array() else { return Some((event.clone(), groups.clone())) };
            let kept: Vec<Value> = groups.iter().filter_map(|group| without_jig(group, marker)).collect();
            (!kept.is_empty()).then(|| (event.clone(), Value::Array(kept)))
        })
        .collect();
    *hooks = cleaned;
    if hooks.is_empty() {
        // shift_remove: `remove` (swap_remove con preserve_order) movería la última clave acá.
        out.as_object_mut().map(|o| o.shift_remove("hooks"));
    }
    out
}

/// El grupo sin sus hooks de Jig, o `None` si no le queda ninguno.
fn without_jig(group: &Value, marker: &str) -> Option<Value> {
    let Some(list) = group.get("hooks").and_then(Value::as_array) else { return Some(group.clone()) };
    let kept: Vec<Value> = list.iter().filter(|h| !is_jig_hook(h, marker)).cloned().collect();
    if kept.is_empty() {
        return None;
    }
    let mut group = group.clone();
    group["hooks"] = Value::Array(kept);
    Some(group)
}

/// Copia de `settings` con las entradas de Jig al final de cada evento. Las viejas de
/// Jig se sacan antes: instalar dos veces deja una sola copia.
fn merge(settings: &Value, entries: &Value, marker: &str) -> Result<Value, String> {
    let mut out = unmerge(settings, marker);
    let root = out.as_object_mut().ok_or("settings.json no es un objeto JSON")?;
    let hooks = root.entry("hooks").or_insert_with(|| Value::Object(Map::new()));
    let hooks = hooks.as_object_mut().ok_or("«hooks» en settings.json no es un objeto")?;
    for (event, groups) in entries.as_object().into_iter().flatten() {
        let list = hooks.entry(event.clone()).or_insert_with(|| Value::Array(Vec::new()));
        let list = list.as_array_mut().ok_or_else(|| format!("«hooks.{event}» en settings.json no es una lista"))?;
        list.extend(groups.as_array().into_iter().flatten().cloned());
    }
    Ok(out)
}

fn is_installed(settings: &Value, marker: &str) -> bool {
    settings
        .get("hooks")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|events| events.values())
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(|group| group.get("hooks").and_then(Value::as_array))
        .flatten()
        .any(|hook| is_jig_hook(hook, marker))
}

/// El `settings.json` de cada carpeta, por su ruta real: un symlink a otro (como
/// `~/.claude-secundaria/settings.json`) se escribe una sola vez, y la escritura
/// atómica reemplaza el archivo real sin romper el enlace.
fn targets(config_dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    config_dirs
        .iter()
        .map(|dir| {
            let file = dir.join("settings.json");
            fs::canonicalize(&file).unwrap_or(file)
        })
        .filter(|file| seen.insert(file.clone()))
        .collect()
}

/// Sin archivo = objeto vacío. JSON roto = error: nunca se pisa.
fn read_settings(path: &Path) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{} no es JSON válido: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Object(Map::new())),
        Err(e) => Err(format!("no pude leer {}: {e}", path.display())),
    }
}

/// Copia de seguridad y escritura atómica. Si no hubo cambios, no toca el archivo.
/// La copia se hace solo si el archivo todavía no tiene hooks de Jig: así guarda tu
/// versión original y no la de una instalación anterior.
fn write_settings(path: &Path, before: &Value, after: &Value, marker: &str) -> Result<(), String> {
    if before == after {
        return Ok(());
    }
    if path.exists() && !is_installed(before, marker) {
        let backup = path.with_extension("json.jig-backup");
        fs::copy(path, &backup).map_err(|e| format!("no pude hacer la copia de {}: {e}", path.display()))?;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("no pude crear {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(after).map_err(|e| e.to_string())?;
    crate::fs::write_atomic(path, &format!("{text}\n"))
}

/// Aplica `change` a cada `settings.json`. Lee y valida todos antes de escribir:
/// si uno está roto, no se toca ninguno.
fn apply(files: &[PathBuf], marker: &str, change: impl Fn(&Value) -> Result<Value, String>) -> Result<(), String> {
    let plans: Vec<(&PathBuf, Value, Value)> = files
        .iter()
        .map(|path| {
            let before = read_settings(path)?;
            let after = change(&before)?;
            Ok((path, before, after))
        })
        .collect::<Result<_, String>>()?;
    plans.iter().try_for_each(|(path, before, after)| write_settings(path, before, after, marker))
}

/// La carpeta del puente y su marca, con `/` final: un hook tuyo en otra carpeta que
/// empiece igual (`~/.config/jig/claude-otra/`) no se confunde con uno de Jig.
fn bridge() -> Result<(PathBuf, String), String> {
    let dir = claude_bridge::bridge_dir().ok_or("sin carpeta de inicio")?;
    let marker = format!("{}/", dir.to_string_lossy());
    Ok((dir, marker))
}

pub fn install_into(config_dirs: &[PathBuf]) -> Result<(), String> {
    let (dir, marker) = bridge()?;
    let entries = global_entries(&dir);
    apply(&targets(config_dirs), &marker, |s| merge(s, &entries, &marker))
}

/// Instalados = presentes en el settings.json de Principal (las cuentas lo siguen).
/// Un JSON roto es error, no "apagado".
pub fn is_on() -> Result<bool, String> {
    let (_, marker) = bridge()?;
    let Some(main) = crate::accounts::config_dirs().into_iter().next() else { return Ok(false) };
    read_settings(&main.join("settings.json")).map(|s| is_installed(&s, &marker))
}

/// Al arrancar: si están instalados, se reescriben con la lista de esta versión de Jig
/// (un evento nuevo en `hook_entries` llega también a los globales). Sin cambios no escribe.
pub fn refresh() {
    if !is_on().unwrap_or(false) {
        return;
    }
    if let Err(e) = install_into(&crate::accounts::config_dirs()) {
        eprintln!("[global_hooks] no pude actualizar los hooks globales: {e}");
    }
}

#[tauri::command]
pub fn global_hooks_status() -> Result<bool, String> {
    is_on()
}

#[tauri::command]
pub fn global_hooks_install() -> Result<(), String> {
    install_into(&crate::accounts::config_dirs())
}

#[tauri::command]
pub fn global_hooks_uninstall() -> Result<(), String> {
    let (_, marker) = bridge()?;
    apply(&targets(&crate::accounts::config_dirs()), &marker, |s| Ok(unmerge(s, &marker)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MARKER: &str = "/h/.config/jig/claude/";

    fn entries() -> Value {
        json!({
            "Stop": [{ "hooks": [{ "type": "command", "command": guard("/bin/sh '/h/.config/jig/claude/hook.sh' stop") }] }],
            "SessionStart": [{ "hooks": [{ "type": "command", "command": guard("/bin/sh '/h/.config/jig/claude/hook.sh' start") }] }]
        })
    }

    fn user_settings() -> Value {
        json!({
            "model": "opus",
            "hooks": {
                "Stop": [{ "hooks": [{ "type": "command", "command": "bash '/h/.claude/hooks/herdr-agent-state.sh' stop" }] }]
            },
            "statusLine": { "type": "command", "command": "/bin/sh mine.sh" }
        })
    }

    #[test]
    fn merge_keeps_other_hooks_first_and_is_idempotent() {
        let once = merge(&user_settings(), &entries(), MARKER).unwrap();
        let twice = merge(&once, &entries(), MARKER).unwrap();
        assert_eq!(once, twice);
        let stop = once["hooks"]["Stop"].as_array().unwrap();
        assert_eq!(stop.len(), 2);
        assert!(stop[0]["hooks"][0]["command"].as_str().unwrap().contains("herdr"));
        assert!(is_installed(&once, MARKER));
        assert_eq!(once["statusLine"], user_settings()["statusLine"], "la statusLine no se toca");
    }

    #[test]
    fn merge_preserves_key_order() {
        let once = merge(&user_settings(), &entries(), MARKER).unwrap();
        let keys: Vec<&String> = once.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "hooks", "statusLine"]);
    }

    #[test]
    fn unmerge_keeps_key_order_when_it_drops_hooks() {
        let installed = merge(&json!({ "model": "opus" }), &entries(), MARKER).unwrap();
        let mut later = installed.as_object().unwrap().clone();
        later.insert("theme".into(), json!("dark"));
        later.insert("effort".into(), json!("high"));
        let cleaned = unmerge(&Value::Object(later), MARKER);
        let keys: Vec<&String> = cleaned.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "theme", "effort"]);
    }

    #[test]
    fn unmerge_restores_the_original() {
        let once = merge(&user_settings(), &entries(), MARKER).unwrap();
        assert_eq!(unmerge(&once, MARKER), user_settings());
        assert!(!is_installed(&unmerge(&once, MARKER), MARKER));
    }

    #[test]
    fn unmerge_drops_hooks_it_emptied_and_keeps_mixed_groups() {
        let only_jig = merge(&json!({}), &entries(), MARKER).unwrap();
        assert_eq!(unmerge(&only_jig, MARKER), json!({}));
        let mixed = json!({ "hooks": { "Stop": [{ "hooks": [
            { "command": "/bin/sh '/h/.config/jig/claude/hook.sh' stop" },
            { "command": "echo mío" }
        ]}]}});
        let cleaned = unmerge(&mixed, MARKER);
        assert_eq!(cleaned["hooks"]["Stop"][0]["hooks"], json!([{ "command": "echo mío" }]));
        let sibling = json!({ "hooks": { "Stop": [{ "hooks": [{ "command": "/bin/sh '/h/.config/jig/claude-otra/x.sh'" }] }] } });
        assert_eq!(unmerge(&sibling, MARKER), sibling, "otra carpeta que empieza igual no es de Jig");
    }

    #[test]
    fn merge_rejects_settings_that_are_not_objects() {
        assert!(merge(&json!([1]), &entries(), MARKER).is_err());
        assert!(merge(&json!({ "hooks": [] }), &entries(), MARKER).is_err());
    }

    #[test]
    fn guard_skips_outside_jig_and_when_bridged() {
        let run = |env: &[(&str, &str)]| {
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.args(["-c", &guard("echo corrió")]).env_remove("JIG_PTY").env_remove("HERDR_SESSION").env_remove("JIG_BRIDGE");
            cmd.envs(env.iter().copied());
            let out = cmd.output().unwrap();
            (out.status.success(), String::from_utf8_lossy(&out.stdout).trim().to_string())
        };
        assert_eq!(run(&[]), (true, String::new()), "fuera de Jig: nada, con exit 0");
        assert_eq!(run(&[("JIG_PTY", "7")]), (true, "corrió".into()));
        assert_eq!(run(&[("HERDR_SESSION", "jig")]), (true, "corrió".into()));
        assert_eq!(run(&[("JIG_PTY", "7"), ("JIG_BRIDGE", "1")]), (true, String::new()), "ya tiene los hooks por --settings");
    }

    #[test]
    fn files_are_written_once_per_real_path_and_broken_json_blocks_all() {
        let base = std::env::temp_dir().join(format!("jig-global-hooks-{}", std::process::id()));
        let (main, linked, broken) = (base.join("main"), base.join("linked"), base.join("broken"));
        for d in [&main, &linked, &broken] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(main.join("settings.json"), "{\"model\": \"opus\"}").unwrap();
        std::os::unix::fs::symlink(main.join("settings.json"), linked.join("settings.json")).unwrap();
        assert_eq!(targets(&[main.clone(), linked.clone()]).len(), 1);

        fs::write(broken.join("settings.json"), "{ roto").unwrap();
        let change = |s: &Value| merge(s, &entries(), MARKER);
        assert!(apply(&targets(&[main.clone(), broken.clone()]), MARKER, change).is_err());
        assert_eq!(fs::read_to_string(main.join("settings.json")).unwrap(), "{\"model\": \"opus\"}", "no escribió nada");

        apply(&targets(&[main.clone(), linked.clone()]), MARKER, change).unwrap();
        assert!(fs::symlink_metadata(linked.join("settings.json")).unwrap().file_type().is_symlink());
        let backup = main.join("settings.json.jig-backup");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"model\": \"opus\"}");

        // Desinstalar no pisa la copia con la versión que tenía los hooks.
        apply(&targets(std::slice::from_ref(&main)), MARKER, |s| Ok(unmerge(s, MARKER))).unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"model\": \"opus\"}");
        fs::remove_dir_all(&base).unwrap();
    }
}
