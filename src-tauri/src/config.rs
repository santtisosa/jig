//! Config propia: `~/.config/jig/proyectos.toml`. Si no existe, se genera una
//! sola vez desde el YAML de Warp; nunca se pisa un TOML existente.
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::roots::{self, Roots};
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
    /// Agente de la terminal principal: `codex`, o nada = Claude (con `command`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_panes: Vec<String>,
    /// Bot = trabajador: `path` es su carpeta en `~/.config/jig/bots/` (rol y plugins).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bot: bool,
    /// Ícono del bot (clave de `src/bots/icons.tsx`, p. ej. "hammer"). Sin él, el de su plantilla.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Cara del bot (shape, color, fill, eyes, eyeColor de agent-avatars). Sin ella sale del nombre.
    /// El front descarta los valores que no conoce. Va última: en TOML las tablas van después.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<std::collections::BTreeMap<String, String>>,
}

pub(crate) fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "no encuentro tu carpeta home".to_string())
}

fn config_path(home: &Path) -> PathBuf {
    home.join(".config/jig/proyectos.toml")
}

/// Inversa de `expand_tilde`: el TOML guarda `~/…`, más legible y portable.
fn contract_home(path: &str, home: &Path) -> String {
    match Path::new(path).strip_prefix(home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".into(),
        Ok(rest) => format!("~/{}", rest.to_string_lossy()),
        Err(_) => path.to_string(),
    }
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
    let toml_path = config_path(home);
    if toml_path.exists() {
        let text = fs::read_to_string(&toml_path).map_err(|e| e.to_string())?;
        return toml::from_str(&text).map_err(|e| format!("{}: {e}", toml_path.display()));
    }
    let yaml_path = home.join(".warp/launch_configurations/proyectos.yaml");
    // Primer arranque: sin TOML ni YAML de Warp, la lista empieza vacía (no es un error).
    // No se escribe nada: el TOML lo crea el primer guardado desde Ajustes.
    let Ok(yaml) = fs::read_to_string(&yaml_path) else {
        return Ok(Config::default());
    };
    let config = warp_import::import(&yaml)?;
    // Validar antes de persistir: un TOML inválido escrito fallaría en cada arranque.
    validate(&config)?;
    write_new(&toml_path, &config)?;
    Ok(config)
}

/// Rutas expandidas + raíces y alias registrados para `fs`, `git` y el watcher.
fn activate(mut config: Config, home: &Path, roots: &Roots) -> Result<Config, String> {
    validate(&config)?;
    for p in &mut config.projects {
        p.path = expand_tilde(&p.path, home);
    }
    // Las carpetas inexistentes no son raíz; su pestaña muestra el error al abrir.
    let dirs: Vec<PathBuf> = config
        .projects
        .iter()
        .map(|p| PathBuf::from(&p.path))
        .collect();
    roots.replace(roots::build(&dirs, home))?;
    Ok(config)
}

// `async`: los comandos sincrónicos corren en el hilo principal, y el primer acceso
// a ~/Documents puede quedar bloqueado esperando el permiso de macOS (TCC).
#[tauri::command]
pub async fn load_config(roots: State<'_, Roots>) -> Result<Config, String> {
    let home = home()?;
    activate(read_or_import(&home)?, &home, &roots)
}

/// Guarda desde Ajustes: valida, deja `proyectos.toml.bak` y escribe atómico
/// (archivo temporal + rename), así un corte a mitad nunca deja el TOML roto.
#[tauri::command]
pub async fn save_config(roots: State<'_, Roots>, config: Config) -> Result<Config, String> {
    validate(&config)?;
    for p in &config.projects {
        if !Path::new(&p.path).is_absolute() {
            return Err(format!(
                "'{}': la carpeta tiene que ser una ruta absoluta",
                p.name
            ));
        }
    }
    let home = home()?;
    let path = config_path(&home);
    let mut on_disk = config.clone();
    for p in &mut on_disk.projects {
        p.path = contract_home(&p.path, &home);
    }
    let text = toml::to_string_pretty(&on_disk).map_err(|e| e.to_string())?;
    if path.exists() {
        fs::copy(&path, path.with_extension("toml.bak"))
            .map_err(|e| format!("no pude hacer la copia de seguridad: {e}"))?;
    }
    crate::fs::write_atomic(&path, &text)?;
    activate(config, &home, &roots)
}

/// Ruta del TOML, para "Abrir en el editor" desde Ajustes.
#[tauri::command]
pub fn config_file_path() -> Result<String, String> {
    Ok(config_path(&home()?).to_string_lossy().into_owned())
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
    fn bot_avatar_survives_a_save() {
        let text = "[[projects]]\nname = \"Builder\"\npath = \"/b\"\nbot = true\n\n[projects.avatar]\nshape = \"hexagon\"\neyeColor = \"mint\"\n\n[[projects]]\nname = \"Api\"\npath = \"/a\"\n";
        let config: Config = toml::from_str(text).unwrap();
        let again: Config = toml::from_str(&toml::to_string_pretty(&config).unwrap()).unwrap();
        let avatar = again.projects[0].avatar.as_ref().unwrap();
        assert_eq!(avatar["shape"], "hexagon");
        assert_eq!(avatar["eyeColor"], "mint");
        assert!(again.projects[1].avatar.is_none(), "la tabla no se pega al proyecto siguiente");
    }

    #[test]
    fn first_run_without_files_is_an_empty_config() {
        let home = std::env::temp_dir().join(format!("jig-config-{}", std::process::id()));
        fs::create_dir_all(&home).unwrap();
        let config = read_or_import(&home).unwrap();
        assert!(config.projects.is_empty());
        assert!(!config_path(&home).exists(), "no escribe el TOML hasta el primer guardado");
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn expands_tilde_only_at_start() {
        let home = Path::new("/Users/x");
        assert_eq!(expand_tilde("~/a b", home), "/Users/x/a b");
        assert_eq!(expand_tilde("/a/~/b", home), "/a/~/b");
    }

    #[test]
    fn contracts_and_expands_home_symmetrically() {
        let home = Path::new("/Users/x");
        assert_eq!(contract_home("/Users/x/a b", home), "~/a b");
        assert_eq!(contract_home("/otra/ruta", home), "/otra/ruta");
        assert_eq!(
            expand_tilde(&contract_home("/Users/x/ñ", home), home),
            "/Users/x/ñ"
        );
    }
}
