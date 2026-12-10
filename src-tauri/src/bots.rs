//! Bots (trabajadores): cada uno es una carpeta `~/.config/jig/bots/<nombre>/` con
//! - `CLAUDE.md`: su rol,
//! - `.claude/settings.json`: `enabledPlugins` con SOLO sus plugins (el resto en `false`),
//! - `logo.svg` o `logo.png`.
//!
//! Claude carga rol y plugins solo por correr en esa carpeta, así el bot se lanza con
//! `claude` a secas y conserva `--continue`, hooks y estado como cualquier proyecto.
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};

const ROLE_FILE: &str = "CLAUDE.md";
const SETTINGS_FILE: &str = ".claude/settings.json";
const LOGO_EXTS: [&str; 2] = ["svg", "png"];
/// Los bytes viajan al front como array JSON: un logo no necesita más.
const MAX_LOGO_BYTES: u64 = 1_000_000;

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "no encuentro tu carpeta home".to_string())
}

/// Carpeta del bot. El nombre arma una ruta: se rechaza todo lo que pueda salirse de `bots/`.
fn bot_dir(home: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    let is_safe = !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0']);
    if !is_safe {
        return Err(format!("nombre de bot inválido: «{name}»"));
    }
    Ok(home.join(".config/jig/bots").join(name))
}

/// `settings` con `enabledPlugins` = cada instalado en `false` salvo los elegidos.
/// Conserva las demás claves que el usuario haya puesto a mano.
fn plugin_settings(mut settings: Map<String, Value>, installed: &[String], chosen: &[String]) -> Map<String, Value> {
    let enabled: Map<String, Value> = installed
        .iter()
        .chain(chosen)
        .map(|id| (id.clone(), Value::Bool(chosen.contains(id))))
        .collect();
    settings.insert("enabledPlugins".into(), Value::Object(enabled));
    settings
}

fn read_settings(dir: &Path) -> Map<String, Value> {
    fs::read_to_string(dir.join(SETTINGS_FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

#[derive(Serialize)]
pub struct BotFiles {
    role: String,
    /// Plugins activos para este bot.
    plugins: Vec<String>,
    /// Todos los instalados, para la lista con tildes.
    installed: Vec<String>,
}

/// `name: None` (bot nuevo) → solo la lista de instalados.
#[tauri::command]
pub async fn bot_load(name: Option<String>) -> Result<BotFiles, String> {
    crate::git::blocking(move || {
        let home = home()?;
        let installed = crate::claude_stats::installed_plugins(&home);
        let Some(name) = name else {
            return Ok(BotFiles { role: String::new(), plugins: Vec::new(), installed });
        };
        let dir = bot_dir(&home, &name)?;
        let role = fs::read_to_string(dir.join(ROLE_FILE)).unwrap_or_default();
        let plugins = match read_settings(&dir).get("enabledPlugins") {
            Some(Value::Object(m)) => m.iter().filter(|(_, v)| v == &&Value::Bool(true)).map(|(k, _)| k.clone()).collect(),
            _ => Vec::new(),
        };
        Ok(BotFiles { role, plugins, installed })
    })
    .await
}

/// Crea o actualiza la carpeta del bot y devuelve su ruta (va al `path` del Project).
/// `logo`: ruta de un SVG/PNG elegido por el usuario; `None` deja el logo que haya.
#[tauri::command]
pub async fn bot_save(name: String, role: String, plugins: Vec<String>, logo: Option<String>) -> Result<String, String> {
    crate::git::blocking(move || {
        let home = home()?;
        let dir = bot_dir(&home, &name)?;
        let fail = |what: &str, e: std::io::Error| format!("no pude guardar {what} del bot: {e}");
        fs::create_dir_all(dir.join(".claude")).map_err(|e| fail("la carpeta", e))?;
        fs::write(dir.join(ROLE_FILE), role).map_err(|e| fail("el rol", e))?;

        let settings = plugin_settings(read_settings(&dir), &crate::claude_stats::installed_plugins(&home), &plugins);
        let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
        fs::write(dir.join(SETTINGS_FILE), json).map_err(|e| fail("los plugins", e))?;

        if let Some(src) = logo {
            let src = Path::new(&src);
            let ext = src.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
            let Some(ext) = ext.filter(|e| LOGO_EXTS.contains(&e.as_str())) else {
                return Err("el logo tiene que ser .svg o .png".into());
            };
            let size = fs::metadata(src).map_err(|e| fail("el logo", e))?.len();
            if size > MAX_LOGO_BYTES {
                return Err("el logo pesa más de 1 MB: exportalo más chico".into());
            }
            for old in LOGO_EXTS {
                let _ = fs::remove_file(dir.join(format!("logo.{old}")));
            }
            fs::copy(src, dir.join(format!("logo.{ext}"))).map_err(|e| fail("el logo", e))?;
        }
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
}

/// Deja que el bot lea y edite `dir` (la carpeta del proyecto que le pidió trabajo).
/// Va en `settings.local.json`: Claude lo toma en caliente, sin reiniciar la sesión.
#[tauri::command]
pub async fn bot_grant_dir(name: String, dir: String) -> Result<(), String> {
    crate::git::blocking(move || {
        let bot = bot_dir(&home()?, &name)?;
        if !Path::new(&dir).is_absolute() || !Path::new(&dir).is_dir() {
            return Err(format!("no existe la carpeta {dir}"));
        }
        let path = bot.join(".claude/settings.local.json");
        let settings: Map<String, Value> =
            fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let Some(next) = with_extra_dir(settings, &dir) else { return Ok(()) };
        let json = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        fs::write(&path, json).map_err(|e| format!("no pude darle acceso al bot: {e}"))
    })
    .await
}

/// `settings` con `dir` en `permissions.additionalDirectories`; `None` si ya estaba.
fn with_extra_dir(mut settings: Map<String, Value>, dir: &str) -> Option<Map<String, Value>> {
    let permissions = settings.entry("permissions").or_insert_with(|| Value::Object(Map::new()));
    if !permissions.is_object() {
        *permissions = Value::Object(Map::new());
    }
    let dirs = permissions.as_object_mut()?.entry("additionalDirectories").or_insert_with(|| Value::Array(Vec::new()));
    if !dirs.is_array() {
        *dirs = Value::Array(Vec::new());
    }
    let list = dirs.as_array_mut()?;
    if list.iter().any(|d| d == dir) {
        return None;
    }
    list.push(Value::String(dir.to_string()));
    Some(settings)
}

#[derive(Serialize)]
pub struct BotLogo {
    mime: &'static str,
    bytes: Vec<u8>,
}

/// Logo del bot (no hay protocolo de assets: el front arma un blob URL con los bytes).
#[tauri::command]
pub async fn bot_logo(name: String) -> Result<Option<BotLogo>, String> {
    crate::git::blocking(move || {
        let dir = bot_dir(&home()?, &name)?;
        let logo = [("svg", "image/svg+xml"), ("png", "image/png")]
            .into_iter()
            .find_map(|(ext, mime)| fs::read(dir.join(format!("logo.{ext}"))).ok().map(|bytes| BotLogo { mime, bytes }));
        Ok(logo)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_dir_rejects_paths_that_escape() {
        let home = Path::new("/h");
        assert_eq!(bot_dir(home, " Revisor ").unwrap(), Path::new("/h/.config/jig/bots/Revisor"));
        for bad in ["", "  ", "..", ".oculto", "a/b", "a\\b", "../x"] {
            assert!(bot_dir(home, bad).is_err(), "{bad:?} debería fallar");
        }
    }

    #[test]
    fn with_extra_dir_adds_once_and_keeps_other_keys() {
        let mut settings = Map::new();
        settings.insert("hooks".into(), serde_json::json!({"Stop": []}));
        let once = with_extra_dir(settings, "/p/atlas").unwrap();
        assert_eq!(once["permissions"]["additionalDirectories"], serde_json::json!(["/p/atlas"]));
        assert_eq!(once["hooks"], serde_json::json!({"Stop": []}));
        assert!(with_extra_dir(once, "/p/atlas").is_none(), "no se duplica");
    }

    #[test]
    fn plugin_settings_enables_only_chosen_and_keeps_other_keys() {
        let mut existing = Map::new();
        existing.insert("model".into(), Value::String("opus".into()));
        let installed = vec!["a@m".to_string(), "b@m".to_string()];
        let out = plugin_settings(existing, &installed, &["b@m".to_string(), "nuevo@m".to_string()]);
        assert_eq!(out["model"], "opus");
        let enabled = out["enabledPlugins"].as_object().unwrap();
        assert_eq!(enabled["a@m"], false);
        assert_eq!(enabled["b@m"], true);
        // Uno elegido que ya no figura como instalado igual queda activo.
        assert_eq!(enabled["nuevo@m"], true);
    }
}
