//! Datos locales para la sección Perfil: identidad de git y versión de `claude`.
//! Nada sale de la máquina.
use std::fs::OpenOptions;
use std::io::Write;
use std::process::Command;

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Profile {
    pub name: Option<String>,
    pub email: Option<String>,
    pub claude_version: Option<String>,
    pub shell: String,
    pub home: String,
}

fn git_config(key: &str) -> Option<String> {
    let out = crate::tools::git()
        .args(["config", "--global", key])
        .output()
        .ok()?;
    let value = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !value.is_empty()).then_some(value)
}

/// `claude` vive en el PATH del login shell, no en el de la app.
fn claude_version(shell: &str) -> Option<String> {
    let out = Command::new(shell)
        .args(["-l", "-c", "claude --version"])
        .output()
        .ok()?;
    let line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    (out.status.success() && !line.is_empty()).then_some(line)
}

#[tauri::command]
pub async fn get_profile() -> Result<Profile, String> {
    crate::git::blocking(|| {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let home = dirs::home_dir().ok_or("no encuentro tu carpeta home")?;
        Ok(Profile {
            name: git_config("user.name"),
            email: git_config("user.email"),
            claude_version: claude_version(&shell),
            shell,
            home: home.to_string_lossy().into_owned(),
        })
    })
    .await
}

/// Errores del webview → `~/Library/Logs/jig/frontend.log` (en el .app no hay consola).
#[tauri::command]
pub fn log_frontend(level: String, message: String) -> Result<(), String> {
    let dir = dirs::home_dir().ok_or("sin home")?.join("Library/Logs/jig");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("frontend.log"))
        .map_err(|e| e.to_string())?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    writeln!(file, "{secs} [{level}] {message}").map_err(|e| e.to_string())
}
