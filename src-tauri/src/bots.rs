//! Bots (trabajadores): cada uno es una carpeta `~/.config/jig/bots/<nombre>/` con
//! - `CLAUDE.md`: su rol,
//! - `.claude/settings.json`: `enabledPlugins` con SOLO sus plugins (el resto en `false`),
//! - `logo.svg` o `logo.png`.
//!
//! Claude carga rol y plugins solo por correr en esa carpeta, así el bot se lanza con
//! `claude` a secas y conserva hooks y estado como cualquier proyecto. Arranca limpio
//! (sin `--continue`: ver `pty::resolve_startup`).
//!
//! La carpeta la puede tocar el Claude del propio bot, que no es de confianza: acá se lee
//! solo archivos comunes con tope de tamaño y se escribe con temporal + rename (un symlink
//! plantado se reemplaza, nunca se sigue).
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{Map, Value};

const ROLE_FILE: &str = "CLAUDE.md";
const SETTINGS_FILE: &str = ".claude/settings.json";
const LOCAL_SETTINGS_FILE: &str = ".claude/settings.local.json";
const LOGO_EXTS: [&str; 2] = ["svg", "png"];
/// Los bytes viajan al front como array JSON: un logo no necesita más.
const MAX_LOGO_BYTES: u64 = 1_000_000;
/// Rol, settings y `.mcp.json`: texto chico.
const MAX_TEXT_BYTES: u64 = 1_000_000;
/// Archivos que definen a un bot. Lo demás (instalaciones como GStack o un `.venv`) no se copia.
const BOT_FILES: [&str; 5] = [ROLE_FILE, SETTINGS_FILE, ".mcp.json", "logo.svg", "logo.png"];

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "no encuentro tu carpeta home".to_string())
}

fn bots_root(home: &Path) -> PathBuf {
    home.join(".config/jig/bots")
}

/// Carpeta del bot. El nombre arma una ruta: se rechaza todo lo que pueda salirse de `bots/`
/// o romper el roster de `jig-send` (una línea por bot).
fn bot_dir(home: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    let is_safe = !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control);
    if !is_safe {
        return Err(format!("nombre de bot inválido: «{name}»"));
    }
    Ok(bots_root(home).join(name))
}

/// Clave de choque, igual que en el front: «Dev Ops» y «dev-ops» son el mismo bot.
fn name_key(name: &str) -> String {
    name.trim().chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect()
}

/// Lee un archivo del bot: `None` si no existe. Solo archivos comunes (no symlinks ni FIFOs)
/// y hasta `max` bytes, así un archivo plantado no hace leer otra cosa ni colgar la app.
fn read_bot_file(path: &Path, max: u64) -> Result<Option<Vec<u8>>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("no pude leer {}: {e}", path.display())),
    };
    if !meta.file_type().is_file() {
        return Err(format!("{} no es un archivo común", path.display()));
    }
    if meta.len() > max {
        return Err(format!("{} es demasiado grande", path.display()));
    }
    fs::read(path).map(Some).map_err(|e| format!("no pude leer {}: {e}", path.display()))
}

fn read_bot_text(path: &Path) -> Result<Option<String>, String> {
    read_bot_file(path, MAX_TEXT_BYTES)?
        .map(|bytes| String::from_utf8(bytes).map_err(|_| format!("{} no es texto UTF-8", path.display())))
        .transpose()
}

fn tmp_counter() -> u32 {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// Escribe con temporal + rename en la misma carpeta: nunca queda a medias y un symlink
/// con ese nombre se reemplaza en vez de seguirse.
fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().ok_or("ruta inválida")?.to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.{}-{}.jig-tmp", std::process::id(), tmp_counter()));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| format!("no pude guardar {}: {e}", path.display()))
}

/// Crea `dir` si falta y exige que sea una carpeta de verdad (un symlink llevaría las
/// escrituras a otro lado).
fn ensure_real_dir(dir: &Path) -> Result<(), String> {
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.file_type().is_dir() => Ok(()),
        Ok(_) => Err(format!("{} no es una carpeta común", dir.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(dir).map_err(|e| format!("no pude crear {}: {e}", dir.display()))
        }
        Err(e) => Err(format!("no pude leer {}: {e}", dir.display())),
    }
}

/// Un settings que no se entiende no se pisa: se pide arreglarlo (puede tener hooks tuyos).
fn read_settings(path: &Path) -> Result<Map<String, Value>, String> {
    let Some(text) = read_bot_text(path)? else { return Ok(Map::new()) };
    serde_json::from_str(&text)
        .map_err(|e| format!("{} no es JSON válido ({e}): arreglalo o borralo", path.display()))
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

fn to_json(value: &impl Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(value).map_err(|e| e.to_string())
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
        let role = read_bot_text(&dir.join(ROLE_FILE))?.unwrap_or_default();
        let plugins = match read_settings(&dir.join(SETTINGS_FILE))?.get("enabledPlugins") {
            Some(Value::Object(m)) => m.iter().filter(|(_, v)| v == &&Value::Bool(true)).map(|(k, _)| k.clone()).collect(),
            _ => Vec::new(),
        };
        Ok(BotFiles { role, plugins, installed })
    })
    .await
}

/// Crea o actualiza la carpeta del bot y devuelve su ruta (va al `path` del Project).
/// `logo`: ruta de un SVG/PNG elegido por el usuario; `None` deja el logo que haya.
/// `is_new`: una carpeta que ya existe (de un bot que quitaste) no se pisa.
#[tauri::command]
pub async fn bot_save(
    name: String,
    role: String,
    plugins: Vec<String>,
    logo: Option<String>,
    is_new: bool,
) -> Result<String, String> {
    crate::git::blocking(move || {
        let home = home()?;
        let dir = bot_dir(&home, &name)?;
        if is_new && fs::symlink_metadata(&dir).is_ok() {
            return Err(format!(
                "ya hay una carpeta de bot «{}» en ~/.config/jig/bots/ (de un bot que quitaste): elegí otro nombre o borrala",
                name.trim()
            ));
        }
        fs::create_dir_all(bots_root(&home)).map_err(|e| format!("no pude crear la carpeta de bots: {e}"))?;
        ensure_real_dir(&dir)?;
        ensure_real_dir(&dir.join(".claude"))?;
        // Primero lo que puede fallar por un archivo roto: así no queda guardado a medias.
        let settings = plugin_settings(
            read_settings(&dir.join(SETTINGS_FILE))?,
            &crate::claude_stats::installed_plugins(&home),
            &plugins,
        );
        let logo = logo.map(|src| read_logo(Path::new(&src))).transpose()?;
        replace_file(&dir.join(ROLE_FILE), role.as_bytes())?;
        replace_file(&dir.join(SETTINGS_FILE), &to_json(&settings)?)?;
        if let Some((ext, bytes)) = logo {
            set_logo(&dir, ext, &bytes)?;
        }
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
}

/// Logo elegido por el usuario: extensión válida y tamaño acotado. Se lee entero antes de
/// escribir: elegir el `logo.png` del propio bot no lo borra.
fn read_logo(src: &Path) -> Result<(&'static str, Vec<u8>), String> {
    let ext = src.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    let ext = LOGO_EXTS
        .into_iter()
        .find(|e| Some(*e) == ext.as_deref())
        .ok_or("el logo tiene que ser .svg o .png")?;
    let size = fs::metadata(src).map_err(|e| format!("no pude leer el logo: {e}"))?.len();
    if size > MAX_LOGO_BYTES {
        return Err("el logo pesa más de 1 MB: exportalo más chico".into());
    }
    let bytes = fs::read(src).map_err(|e| format!("no pude leer el logo: {e}"))?;
    Ok((ext, bytes))
}

/// Escribe `logo.<ext>` y recién después borra el de la otra extensión.
fn set_logo(dir: &Path, ext: &str, bytes: &[u8]) -> Result<(), String> {
    replace_file(&dir.join(format!("logo.{ext}")), bytes)?;
    for other in LOGO_EXTS.iter().filter(|e| **e != ext) {
        let _ = fs::remove_file(dir.join(format!("logo.{other}")));
    }
    Ok(())
}

/// Deja que el bot lea y edite `dir` (la carpeta del proyecto que le pidió trabajo).
/// Va en `settings.local.json`: Claude lo toma en caliente, sin reiniciar la sesión.
#[tauri::command]
pub async fn bot_grant_dir(name: String, dir: String) -> Result<(), String> {
    crate::git::blocking(move || {
        let home = home()?;
        let bot = bot_dir(&home, &name)?;
        let target = Path::new(&dir).canonicalize().map_err(|_| format!("no existe la carpeta {dir}"))?;
        // Nunca todo el disco ni todo tu home: solo la carpeta de un proyecto.
        if !target.is_dir() || target.parent().is_none() || target == home {
            return Err(format!("no le doy acceso a {} a un bot", target.display()));
        }
        ensure_real_dir(&bot.join(".claude"))?;
        let path = bot.join(LOCAL_SETTINGS_FILE);
        let Some(next) = with_extra_dir(read_settings(&path)?, &dir) else { return Ok(()) };
        replace_file(&path, &to_json(&next)?).map_err(|e| format!("no pude darle acceso al bot: {e}"))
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

/// Primer «<base> N» libre: ni en Jig (`taken`) ni como carpeta (un bot quitado la deja).
fn free_name(base: &str, taken: &[String], exists: impl Fn(&str) -> bool) -> String {
    let keys: Vec<String> = taken.iter().map(|t| name_key(t)).collect();
    (2..)
        .map(|n| format!("{} {n}", base.trim()))
        .find(|candidate| !keys.contains(&name_key(candidate)) && !exists(candidate))
        .expect("siempre hay un número libre")
}

#[derive(Serialize)]
pub struct DuplicatedBot {
    name: String,
    path: String,
}

/// Copia rol, plugins, MCP y logo de `from` a un bot nuevo con el primer nombre libre.
#[tauri::command]
pub async fn bot_duplicate(from: String, taken: Vec<String>) -> Result<DuplicatedBot, String> {
    crate::git::blocking(move || {
        let home = home()?;
        let src = bot_dir(&home, &from)?;
        let name = free_name(&from, &taken, |n| bot_dir(&home, n).is_ok_and(|d| fs::symlink_metadata(d).is_ok()));
        let dst = bot_dir(&home, &name)?;
        // create_dir (no _all): si otra copia la creó recién, falla en vez de mezclarse.
        fs::create_dir(&dst).map_err(|e| format!("no pude crear el bot: {e}"))?;
        ensure_real_dir(&dst.join(".claude"))?;
        for file in BOT_FILES {
            let max = if file.starts_with("logo.") { MAX_LOGO_BYTES } else { MAX_TEXT_BYTES };
            if let Some(bytes) = read_bot_file(&src.join(file), max)? {
                replace_file(&dst.join(file), &bytes)?;
            }
        }
        Ok(DuplicatedBot { name, path: dst.to_string_lossy().into_owned() })
    })
    .await
}

/// Logos de las plantillas de «Nuevo bot» (los mismos PNG que muestra la galería).
const TEMPLATE_LOGOS: [(&str, &[u8]); 6] = [
    ("builder", include_bytes!("../../src/assets/bots/builder.png")),
    ("designer", include_bytes!("../../src/assets/bots/designer.png")),
    ("researcher", include_bytes!("../../src/assets/bots/researcher.png")),
    ("content", include_bytes!("../../src/assets/bots/content.png")),
    ("officer", include_bytes!("../../src/assets/bots/officer.png")),
    ("reviewer", include_bytes!("../../src/assets/bots/reviewer.png")),
];

/// Pone el logo de la plantilla `slug` en el bot (que ya tiene que existir).
#[tauri::command]
pub async fn bot_template_logo(name: String, slug: String) -> Result<(), String> {
    crate::git::blocking(move || {
        let dir = bot_dir(&home()?, &name)?;
        let (_, bytes) = TEMPLATE_LOGOS
            .iter()
            .find(|(s, _)| *s == slug)
            .ok_or_else(|| format!("no hay plantilla «{slug}»"))?;
        ensure_real_dir(&dir)?;
        set_logo(&dir, "png", bytes)
    })
    .await
}

/// Un solo escritor de `.claude.json` a la vez dentro de jig (los bots arrancan juntos).
static TRUST_LOCK: Mutex<()> = Mutex::new(());
/// Claude también reescribe `.claude.json`: si cambió mientras armábamos el nuestro, se reintenta.
const TRUST_ATTEMPTS: usize = 3;

/// Antes de lanzar Claude en `cwd`: si es la carpeta de un bot, la marca como confiable y
/// aprueba los MCP de su `.mcp.json` en el `.claude.json` de la cuenta activa (sin eso,
/// Claude abre diálogos y no carga sus permisos). Va acá, y no en el front, para que valga
/// para cualquier forma de abrirlo: al arrancar jig, al crear, al duplicar o al cambiar de cuenta.
pub fn trust_if_bot(cwd: &Path) -> Result<(), String> {
    let home = home()?;
    let Ok(dir) = cwd.canonicalize() else { return Ok(()) };
    let root = bots_root(&home).canonicalize().unwrap_or_else(|_| bots_root(&home));
    if dir.parent() != Some(root.as_path()) {
        return Ok(());
    }
    let servers: Vec<String> = read_bot_text(&dir.join(".mcp.json"))
        .ok()
        .flatten()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("mcpServers")?.as_object().map(|m| m.keys().cloned().collect()))
        .unwrap_or_default();
    let path = crate::accounts::claude_json(&home);
    let _guard = TRUST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    for _ in 0..TRUST_ATTEMPTS {
        let text = read_account_json(&path)?;
        let root = match &text {
            Some(text) => serde_json::from_str(text).map_err(|e| format!("no entiendo {}: {e}", path.display()))?,
            None => Value::Object(Map::new()),
        };
        let Some(next) = with_bot_trust(root, &dir.to_string_lossy(), &servers)? else { return Ok(()) };
        let json = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        if read_account_json(&path)? != text {
            continue;
        }
        let backup = path.with_extension("json.antes-de-bots");
        if path.exists() && !backup.exists() {
            fs::copy(&path, &backup).map_err(|e| format!("no pude respaldar {}: {e}", path.display()))?;
        }
        return crate::fs::write_atomic(&path, &json);
    }
    Err(format!("{} cambió mientras lo actualizaba: reabrí el bot", path.display()))
}

/// El `.claude.json` de tu cuenta: `None` si no existe; cualquier otro error corta (no se pisa).
fn read_account_json(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("no pude leer {}: {e}", path.display())),
    }
}

/// `root` con `projects[dir]` confiable y `servers` aprobados; `None` si ya era confiable.
/// Los MCP se aprueban solo esa primera vez: uno que aparezca después en `.mcp.json`
/// (un instalador, el propio bot) pide tu confirmación como siempre.
/// Una forma inesperada es error: es el estado de tu cuenta y no se reemplaza.
fn with_bot_trust(mut root: Value, dir: &str, servers: &[String]) -> Result<Option<Value>, String> {
    let unexpected = |what: &str| format!("{what} de .claude.json tiene una forma inesperada: no lo toco");
    let projects = root
        .as_object_mut()
        .ok_or_else(|| unexpected("la raíz"))?
        .entry("projects")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| unexpected("«projects»"))?;
    let entry = projects
        .entry(dir)
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| unexpected("el proyecto del bot"))?;
    if entry.get("hasTrustDialogAccepted") == Some(&Value::Bool(true)) {
        return Ok(None);
    }
    entry.insert("hasTrustDialogAccepted".into(), Value::Bool(true));
    let enabled = entry.entry("enabledMcpjsonServers").or_insert_with(|| Value::Array(Vec::new()));
    if !enabled.is_array() {
        *enabled = Value::Array(Vec::new());
    }
    if let Some(list) = enabled.as_array_mut() {
        for server in servers {
            if !list.iter().any(|s| s == server) {
                list.push(Value::String(server.clone()));
            }
        }
    }
    Ok(Some(root))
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
        for (ext, mime) in [("svg", "image/svg+xml"), ("png", "image/png")] {
            if let Some(bytes) = read_bot_file(&dir.join(format!("logo.{ext}")), MAX_LOGO_BYTES)? {
                return Ok(Some(BotLogo { mime, bytes }));
            }
        }
        Ok(None)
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
        for bad in ["", "  ", "..", ".oculto", "a/b", "a\\b", "../x", "a\nb", "a\u{1b}b"] {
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
    fn with_bot_trust_marks_once_and_keeps_the_rest() {
        let root = serde_json::json!({
            "oauthAccount": {"emailAddress": "x"},
            "projects": {"/b/R": {"allowedTools": ["Bash"], "enabledMcpjsonServers": ["rea"]}}
        });
        let next = with_bot_trust(root, "/b/R", &["rea".into(), "otro".into()]).unwrap().unwrap();
        assert_eq!(next["oauthAccount"]["emailAddress"], "x");
        assert_eq!(next["projects"]["/b/R"]["hasTrustDialogAccepted"], true);
        assert_eq!(next["projects"]["/b/R"]["allowedTools"], serde_json::json!(["Bash"]));
        assert_eq!(next["projects"]["/b/R"]["enabledMcpjsonServers"], serde_json::json!(["rea", "otro"]));
        // Ya confiable: no se reescribe ni se aprueba un MCP nuevo sin preguntarte.
        assert!(with_bot_trust(next, "/b/R", &["nuevo".into()]).unwrap().is_none());
    }

    #[test]
    fn with_bot_trust_refuses_unexpected_shapes() {
        for root in [serde_json::json!(null), serde_json::json!([]), serde_json::json!({"projects": 3})] {
            assert!(with_bot_trust(root, "/b/R", &[]).is_err());
        }
    }

    #[test]
    fn free_name_skips_taken_names_and_leftover_folders() {
        let taken = vec!["Builder".to_string(), "builder 2".to_string()];
        assert_eq!(free_name("Builder", &taken, |n| n == "Builder 3"), "Builder 4");
    }

    #[test]
    fn bot_files_are_never_followed_through_symlinks() {
        let dir = std::env::temp_dir().join(format!("jig-bot-files-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let outside = dir.join("afuera.txt");
        fs::write(&outside, "intacto").unwrap();
        let planted = dir.join("CLAUDE.md");
        std::os::unix::fs::symlink(&outside, &planted).unwrap();
        assert!(read_bot_file(&planted, MAX_TEXT_BYTES).is_err(), "no lee a través del link");
        replace_file(&planted, b"rol").unwrap();
        assert_eq!(fs::read_to_string(&outside).unwrap(), "intacto", "no escribe a través del link");
        assert_eq!(fs::read_to_string(&planted).unwrap(), "rol");
        assert!(read_settings(&dir.join("no-existe.json")).unwrap().is_empty());
        fs::write(dir.join("roto.json"), "{ coma, }").unwrap();
        assert!(read_settings(&dir.join("roto.json")).is_err(), "un JSON roto no se toma como vacío");
        fs::remove_dir_all(&dir).unwrap();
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
