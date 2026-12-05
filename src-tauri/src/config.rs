//! Config propia: `~/.config/jig/proyectos.toml`. Si no existe, se genera una
//! sola vez desde el YAML de Warp; nunca se pisa un TOML existente.
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::warp_import;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub projects: Vec<Project>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Group {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Default "claude".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_panes: Vec<String>,
}

/// Raíces canónicas de los proyectos: el límite de lo que `fs` y `git` pueden tocar.
#[derive(Default)]
pub struct Roots(pub Mutex<Vec<PathBuf>>);

impl Roots {
    /// `Ok(path canónico)` si `path` (o su carpeta padre, si todavía no existe)
    /// cae dentro de alguna raíz.
    pub fn check(&self, path: &str) -> Result<PathBuf, String> {
        let path = Path::new(path);
        let canonical = match path.canonicalize() {
            Ok(p) => p,
            Err(_) => {
                let parent = path.parent().ok_or("ruta inválida")?;
                let name = path.file_name().ok_or("ruta inválida")?;
                parent
                    .canonicalize()
                    .map_err(|e| format!("ruta inválida: {e}"))?
                    .join(name)
            }
        };
        let roots = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
        if roots.iter().any(|r| canonical.starts_with(r)) {
            Ok(canonical)
        } else {
            Err(format!("fuera de los proyectos: {}", canonical.display()))
        }
    }
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "no encuentro tu carpeta home".to_string())
}

fn expand_tilde(path: &str, home: &Path) -> String {
    match path.strip_prefix("~/") {
        Some(rest) => home.join(rest).to_string_lossy().into_owned(),
        None if path == "~" => home.to_string_lossy().into_owned(),
        None => path.to_string(),
    }
}

/// Nombres únicos (son el id de cada pestaña) y grupos existentes.
fn validate(config: &Config) -> Result<(), String> {
    let mut names = HashSet::new();
    for p in &config.projects {
        if p.name.trim().is_empty() {
            return Err("hay un proyecto sin nombre".into());
        }
        if !names.insert(p.name.as_str()) {
            return Err(format!("proyecto repetido: '{}'", p.name));
        }
        if let Some(g) = &p.group
            && !config.groups.iter().any(|x| &x.name == g)
        {
            return Err(format!("'{}' usa el grupo inexistente '{g}'", p.name));
        }
    }
    Ok(())
}

fn write_new(path: &Path, config: &Config) -> Result<(), String> {
    let text = toml::to_string_pretty(config).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // create_new: si apareció un TOML entre medio, falla en vez de pisarlo.
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("no pude crear {}: {e}", path.display()))?;
    file.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

fn read_or_import(home: &Path) -> Result<Config, String> {
    let toml_path = home.join(".config/jig/proyectos.toml");
    if toml_path.exists() {
        let text = fs::read_to_string(&toml_path).map_err(|e| e.to_string())?;
        return toml::from_str(&text).map_err(|e| format!("{}: {e}", toml_path.display()));
    }
    let yaml_path = home.join(".warp/launch_configurations/proyectos.yaml");
    let yaml = fs::read_to_string(&yaml_path)
        .map_err(|_| format!("creá {} (o el YAML de Warp para importar)", toml_path.display()))?;
    let config = warp_import::import(&yaml)?;
    write_new(&toml_path, &config)?;
    Ok(config)
}

// `async`: los comandos sincrónicos corren en el hilo principal, y el primer acceso
// a ~/Documents puede quedar bloqueado esperando el permiso de macOS (TCC).
#[tauri::command]
pub async fn load_config(roots: State<'_, Roots>) -> Result<Config, String> {
    let home = home()?;
    let mut config = read_or_import(&home)?;
    validate(&config)?;
    for p in &mut config.projects {
        p.path = expand_tilde(&p.path, &home);
    }
    // Las carpetas inexistentes no son raíz; su pestaña muestra el error al abrir.
    let canonical = config
        .projects
        .iter()
        .filter_map(|p| Path::new(&p.path).canonicalize().ok())
        .collect();
    *roots.0.lock().map_err(|_| "estado de raíces corrupto")? = canonical;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_design_example_and_rejects_duplicates() {
        let text = r#"
[[groups]]
name = "Work"
color = "yellow"

[[projects]]
name = "Api"
group = "Work"
path = "~/code/api"
extra_panes = ["./run"]

[[projects]]
name = "Api"
path = "/tmp"
"#;
        let config: Config = toml::from_str(text).unwrap();
        assert_eq!(config.projects[0].extra_panes, vec!["./run"]);
        assert!(validate(&config).unwrap_err().contains("repetido"));
    }

    #[test]
    fn expands_tilde_only_at_start() {
        let home = Path::new("/Users/x");
        assert_eq!(expand_tilde("~/a b", home), "/Users/x/a b");
        assert_eq!(expand_tilde("/a/~/b", home), "/a/~/b");
    }

    #[test]
    fn roots_reject_paths_outside() {
        let dir = std::env::temp_dir().canonicalize().unwrap();
        let roots = Roots(Mutex::new(vec![dir.clone()]));
        assert!(roots.check(dir.join("nuevo.txt").to_str().unwrap()).is_ok());
        assert!(roots.check("/etc/hosts").is_err());
        assert!(roots.check(dir.join("../../etc/hosts").to_str().unwrap()).is_err());
    }
}
