//! Cuentas de Claude: cada una (menos Principal) vive en `~/.claude-<slug>` y
//! jig lanza `claude` con `CLAUDE_CONFIG_DIR` apuntando ahí (la vía oficial para
//! varias cuentas). Principal nunca setea la variable: hacerlo movería
//! `.claude.json` y el item del Keychain, y la desloguearía.
//! La config compartida (settings, skills, historial…) son symlinks a `~/.claude`.
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::config::home;

/// Lo que se comparte con `~/.claude`. Fuera de la lista (y por eso propio de
/// cada cuenta): `.claude.json`, credenciales, caches y estado de sesión.
const SHARED: &[&str] = &[
    "CLAUDE.md",
    "settings.json",
    "settings.local.json",
    "keybindings.json",
    "statusline-command.sh",
    "agents",
    "commands",
    "hooks",
    "plugins",
    "rules",
    "scripts",
    "skills",
    "themes",
    "specs",
    "plans",
    "projects",
];
const MAX_SLUG: usize = 32;
const PRINCIPAL: &str = "principal";

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    active: Option<String>,
    #[serde(default)]
    accounts: Vec<StoredAccount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAccount {
    name: String,
    slug: String,
}

#[derive(Debug, Serialize)]
pub struct AccountInfo {
    name: String,
    slug: String,
    /// Email del `oauthAccount` de esa cuenta; `None` hasta el primer `/login`.
    email: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AccountsState {
    /// `None` = Principal (`~/.claude`).
    active: Option<String>,
    principal_email: Option<String>,
    accounts: Vec<AccountInfo>,
    /// Elementos compartidos que en la carpeta de la cuenta ya no son symlink
    /// (Claude los reescribió): siguen andando, pero dejaron de compartirse.
    diverged: Vec<String>,
}

fn store_path(home: &Path) -> PathBuf {
    home.join(".config/jig/cuentas.json")
}

fn account_dir(home: &Path, slug: &str) -> PathBuf {
    home.join(format!(".claude-{slug}"))
}

/// Sin archivo = solo Principal. Un JSON roto es error (nunca se pisa).
fn load(home: &Path) -> Result<Store, String> {
    match fs::read_to_string(store_path(home)) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("cuentas.json está roto: {e}")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Store::default()),
        Err(e) => Err(format!("no pude leer cuentas.json: {e}")),
    }
}

/// Temp + rename: un corte a mitad de escritura no deja el archivo a medias.
fn save(home: &Path, store: &Store) -> Result<(), String> {
    let path = store_path(home);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("no pude crear {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    crate::fs::write_atomic(&path, &text)
}

/// "Mi Trabajo!" → "mi-trabajo". Solo `[a-z0-9-]`: el slug termina en una ruta.
pub fn slugify(name: &str) -> Result<String, String> {
    let mapped: String = name
        .trim()
        .to_lowercase()
        .chars()
        .filter_map(|c| match c {
            'a'..='z' | '0'..='9' => Some(c),
            ' ' | '-' | '_' | '.' => Some('-'),
            _ => None,
        })
        .collect();
    let slug = mapped.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let slug: String = slug.chars().take(MAX_SLUG).collect();
    let slug = slug.trim_end_matches('-').to_string();
    if slug.is_empty() {
        return Err("el nombre necesita al menos una letra o número".into());
    }
    if slug == PRINCIPAL {
        return Err("\"Principal\" ya es la cuenta de siempre".into());
    }
    Ok(slug)
}

/// Crea los symlinks que faltan; nunca pisa un archivo real. Devuelve los que
/// existen pero no son symlink.
fn ensure_links(home: &Path, dir: &Path) -> Result<Vec<String>, String> {
    fs::create_dir_all(dir).map_err(|e| format!("no pude crear {}: {e}", dir.display()))?;
    let source_root = home.join(".claude");
    let mut diverged = Vec::new();
    for name in SHARED {
        let source = source_root.join(name);
        if !source.exists() {
            continue;
        }
        let target = dir.join(name);
        match fs::symlink_metadata(&target) {
            Err(e) if e.kind() == ErrorKind::NotFound => std::os::unix::fs::symlink(&source, &target)
                .map_err(|e| format!("no pude enlazar {name}: {e}"))?,
            Err(e) => return Err(format!("no pude revisar {name}: {e}")),
            Ok(meta) if meta.file_type().is_symlink() => {}
            Ok(_) => diverged.push((*name).to_string()),
        }
    }
    Ok(diverged)
}

fn email_in(claude_json: &Path) -> Option<String> {
    let v: Value = serde_json::from_str(&fs::read_to_string(claude_json).ok()?).ok()?;
    v["oauthAccount"]["emailAddress"].as_str().map(str::to_string)
}

/// Carpeta de la cuenta activa; `None` = Principal (también si el estado es inválido).
fn active_dir_in(home: &Path) -> Option<PathBuf> {
    let store = load(home).ok()?;
    let slug = store.active?;
    store.accounts.iter().any(|a| a.slug == slug).then(|| account_dir(home, &slug))
}

/// Para `CLAUDE_CONFIG_DIR`: `None` = no setearla.
pub fn active_config_dir() -> Option<PathBuf> {
    dirs::home_dir().and_then(|home| active_dir_in(&home))
}

/// Carpeta de Claude de Principal (primero) y de cada cuenta. Un `cuentas.json` roto
/// deja solo Principal.
pub fn config_dirs() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else { return Vec::new() };
    let accounts = load(&home).map(|s| s.accounts).unwrap_or_default();
    std::iter::once(home.join(".claude"))
        .chain(accounts.iter().map(|a| account_dir(&home, &a.slug)))
        .collect()
}

/// Para los `claude` que lanza el backend. Principal *quita* la variable: si jig
/// heredó una (ej. `tauri dev` corrido desde una terminal de otra cuenta), no se cuela.
pub fn apply_env(cmd: &mut std::process::Command) {
    match active_config_dir() {
        Some(dir) => cmd.env("CLAUDE_CONFIG_DIR", dir),
        None => cmd.env_remove("CLAUDE_CONFIG_DIR"),
    };
}

/// El `.claude.json` de la cuenta activa (cuenta, MCP de scope user/local).
pub fn claude_json(home: &Path) -> PathBuf {
    active_dir_in(home).map_or_else(|| home.join(".claude.json"), |d| d.join(".claude.json"))
}

fn state(home: &Path, store: &Store, diverged: Vec<String>) -> AccountsState {
    let is_known = |slug: &String| store.accounts.iter().any(|a| &a.slug == slug);
    AccountsState {
        active: store.active.clone().filter(is_known),
        principal_email: email_in(&home.join(".claude.json")),
        accounts: store
            .accounts
            .iter()
            .map(|a| AccountInfo {
                name: a.name.clone(),
                slug: a.slug.clone(),
                email: email_in(&account_dir(home, &a.slug).join(".claude.json")),
            })
            .collect(),
        diverged,
    }
}

fn add(home: &Path, name: &str) -> Result<AccountsState, String> {
    let store = load(home)?;
    let slug = slugify(name)?;
    if store.accounts.iter().any(|a| a.slug == slug || a.name.eq_ignore_ascii_case(name.trim())) {
        return Err(format!("ya hay una cuenta \"{}\"", name.trim()));
    }
    ensure_links(home, &account_dir(home, &slug))?;
    let accounts = store
        .accounts
        .iter()
        .cloned()
        .chain(std::iter::once(StoredAccount { name: name.trim().to_string(), slug }))
        .collect();
    let next = Store { accounts, ..store };
    save(home, &next)?;
    Ok(state(home, &next, Vec::new()))
}

fn set_active(home: &Path, slug: Option<String>) -> Result<AccountsState, String> {
    let store = load(home)?;
    let diverged = match &slug {
        Some(s) if !store.accounts.iter().any(|a| &a.slug == s) => return Err(format!("no existe la cuenta \"{s}\"")),
        // Re-chequear al activar: repone links que falten (ej. una carpeta nueva en ~/.claude).
        Some(s) => ensure_links(home, &account_dir(home, s))?,
        None => Vec::new(),
    };
    let next = Store { active: slug, ..store };
    save(home, &next)?;
    Ok(state(home, &next, diverged))
}

#[tauri::command]
pub fn accounts_list() -> Result<AccountsState, String> {
    let home = home()?;
    let store = load(&home)?;
    Ok(state(&home, &store, Vec::new()))
}

#[tauri::command]
pub fn accounts_add(name: String) -> Result<AccountsState, String> {
    let state = add(&home()?, &name)?;
    // Hooks globales prendidos: la cuenta nueva también los recibe (si su settings.json
    // es un enlace al de Principal, ya los tiene y no se escribe nada).
    if crate::global_hooks::is_on().unwrap_or(false)
        && let Err(e) = crate::global_hooks::install_into(&config_dirs())
    {
        eprintln!("[accounts] hooks de Jig en la cuenta nueva: {e}");
    }
    Ok(state)
}

#[tauri::command]
pub fn accounts_set_active(slug: Option<String>) -> Result<AccountsState, String> {
    set_active(&home()?, slug)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home(tag: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("jig-accounts-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".claude/skills")).unwrap();
        fs::write(home.join(".claude/settings.json"), "{}").unwrap();
        home
    }

    #[test]
    fn slugify_keeps_paths_safe() {
        assert_eq!(slugify("  Mi Trabajo! ").unwrap(), "mi-trabajo");
        assert_eq!(slugify("a/../b").unwrap(), "a-b");
        assert!(slugify("..").is_err());
        assert!(slugify("/").is_err());
        assert!(slugify("   ").is_err());
        assert!(slugify("Principal").is_err());
        assert_eq!(slugify(&"x".repeat(50)).unwrap().len(), MAX_SLUG);
    }

    #[test]
    fn links_shared_items_without_overwriting() {
        let home = temp_home("links");
        let dir = account_dir(&home, "trabajo");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), "{\"propio\":true}").unwrap();
        let diverged = ensure_links(&home, &dir).unwrap();
        assert_eq!(diverged, vec!["settings.json"]);
        assert_eq!(fs::read_to_string(dir.join("settings.json")).unwrap(), "{\"propio\":true}");
        assert!(fs::symlink_metadata(dir.join("skills")).unwrap().file_type().is_symlink());
        assert!(fs::symlink_metadata(dir.join("agents")).is_err(), "lo que no existe se saltea");
        // Segunda vez: idempotente.
        assert_eq!(ensure_links(&home, &dir).unwrap(), vec!["settings.json"]);
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn active_dir_falls_back_to_principal() {
        let home = temp_home("active");
        assert_eq!(active_dir_in(&home), None, "sin archivo");
        assert_eq!(claude_json(&home), home.join(".claude.json"));

        add(&home, "Trabajo").unwrap();
        assert!(add(&home, "trabajo").is_err(), "repetida");
        assert_eq!(active_dir_in(&home), None, "agregar no activa");

        let state = set_active(&home, Some("trabajo".into())).unwrap();
        assert_eq!(state.active.as_deref(), Some("trabajo"));
        assert_eq!(active_dir_in(&home), Some(account_dir(&home, "trabajo")));
        assert_eq!(claude_json(&home), account_dir(&home, "trabajo").join(".claude.json"));
        assert!(set_active(&home, Some("otra".into())).is_err());

        fs::write(store_path(&home), r#"{"active":"borrada","accounts":[]}"#).unwrap();
        assert_eq!(active_dir_in(&home), None, "active inexistente");
        fs::write(store_path(&home), "no es json").unwrap();
        assert_eq!(active_dir_in(&home), None, "json roto");
        assert!(load(&home).is_err());
        fs::remove_dir_all(&home).unwrap();
    }
}
