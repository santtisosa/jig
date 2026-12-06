//! Comandos y skills de Claude Code disponibles en un proyecto, para lanzarlos
//! desde ⌘K: `.claude/commands` del proyecto, `~/.claude/commands`,
//! `~/.claude/skills` y los de los plugins instalados (solo la versión activa).
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;

/// Profundidad máxima de subcarpetas en `commands/` (`commands/git/push.md` → `git:push`).
const MAX_COMMAND_DEPTH: usize = 3;

#[derive(Debug, Serialize, PartialEq)]
pub struct ClaudeCommand {
    /// Lo que se escribe después de `/` (ej. `spec`, `git:push`, `vercel:deploy`).
    pub name: String,
    pub description: String,
    pub argument_hint: Option<String>,
    /// proyecto, usuario, skill o el nombre del plugin.
    pub source: String,
    pub path: String,
}

/// Lee `description` y `argument-hint` del frontmatter YAML (claves simples y
/// bloques `|` / `>` de varias líneas).
fn frontmatter(text: &str) -> (Option<String>, Option<String>) {
    let Some(rest) = text.strip_prefix("---") else { return (None, None) };
    let Some(end) = rest.find("\n---") else { return (None, None) };
    let lines: Vec<&str> = rest[..end].lines().collect();
    let mut description = None;
    let mut hint = None;
    for (i, line) in lines.iter().enumerate() {
        if line.starts_with(char::is_whitespace) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let mut value = value.trim().trim_matches('"').trim_matches('\'').to_string();
        if matches!(value.as_str(), "|" | ">" | "|-" | ">-") {
            value = lines[i + 1..]
                .iter()
                .take_while(|l| l.starts_with(char::is_whitespace) || l.is_empty())
                .map(|l| l.trim())
                .collect::<Vec<_>>()
                .join(" ")
                .trim()
                .to_string();
        }
        match key.trim() {
            "description" if !value.is_empty() => description = Some(value),
            "argument-hint" if !value.is_empty() => hint = Some(value),
            _ => {}
        }
    }
    (description, hint)
}

/// Plugins apagados en settings (`enabledPlugins: { "x@y": false }`) del usuario o del proyecto.
fn disabled_plugins(home: &Path, project: &Path) -> std::collections::HashSet<String> {
    let files = [
        home.join(".claude/settings.json"),
        project.join(".claude/settings.json"),
        project.join(".claude/settings.local.json"),
    ];
    let mut off = std::collections::HashSet::new();
    for file in files {
        let Some(json) = fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            continue;
        };
        for (key, value) in json["enabledPlugins"].as_object().into_iter().flatten() {
            if value == &Value::Bool(false) {
                off.insert(key.clone());
            } else {
                off.remove(key);
            }
        }
    }
    off
}

/// Primer párrafo del cuerpo, si el frontmatter no trae descripción.
fn first_line(text: &str) -> String {
    let body = text
        .strip_prefix("---")
        .and_then(|rest| rest.find("\n---").map(|end| &rest[end + 4..]))
        .unwrap_or(text);
    body.lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .unwrap_or("")
        .chars()
        .take(140)
        .collect()
}

fn read_command(path: &Path, name: String, source: &str) -> Option<ClaudeCommand> {
    let text = fs::read_to_string(path).ok()?;
    let (description, argument_hint) = frontmatter(&text);
    Some(ClaudeCommand {
        name,
        description: description.unwrap_or_else(|| first_line(&text)),
        argument_hint,
        source: source.to_string(),
        path: path.to_string_lossy().into_owned(),
    })
}

/// `commands/**/*.md` → nombres con `:` por subcarpeta, con prefijo opcional (plugin).
fn scan_commands(dir: &Path, prefix: &str, source: &str, depth: usize, out: &mut Vec<ClaudeCommand>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        if path.is_dir() && depth < MAX_COMMAND_DEPTH {
            scan_commands(&path, &format!("{prefix}{stem}:"), source, depth + 1, out);
        } else if path.extension().is_some_and(|e| e == "md") {
            out.extend(read_command(&path, format!("{prefix}{stem}"), source));
        }
    }
}

/// `skills/<nombre>/SKILL.md`.
fn scan_skills(dir: &Path, prefix: &str, source: &str, out: &mut Vec<ClaudeCommand>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let skill = entry.path().join("SKILL.md");
        if skill.is_file() {
            let name = entry.file_name().to_string_lossy().into_owned();
            out.extend(read_command(&skill, format!("{prefix}{name}"), source));
        }
    }
}

/// Rutas de los plugins activos para este proyecto (scope usuario, o el proyecto).
fn plugin_dirs(home: &Path, project: &Path) -> Vec<(String, PathBuf)> {
    let manifest = home.join(".claude/plugins/installed_plugins.json");
    let Ok(text) = fs::read_to_string(manifest) else { return Vec::new() };
    let Ok(json) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let Some(plugins) = json["plugins"].as_object() else { return Vec::new() };
    let disabled = disabled_plugins(home, project);
    let mut out = Vec::new();
    for (key, installs) in plugins {
        if disabled.contains(key) {
            continue;
        }
        let name = key.split('@').next().unwrap_or(key).to_string();
        for install in installs.as_array().into_iter().flatten() {
            let applies = match install["scope"].as_str() {
                Some("user") => true,
                _ => install["projectPath"].as_str().is_some_and(|p| Path::new(p) == project),
            };
            if let (true, Some(path)) = (applies, install["installPath"].as_str()) {
                out.push((name.clone(), PathBuf::from(path)));
                break;
            }
        }
    }
    out
}

pub fn list_commands(home: &Path, project: &Path) -> Vec<ClaudeCommand> {
    let mut out = Vec::new();
    scan_commands(&project.join(".claude/commands"), "", "proyecto", 0, &mut out);
    scan_skills(&project.join(".claude/skills"), "", "proyecto", &mut out);
    scan_commands(&home.join(".claude/commands"), "", "usuario", 0, &mut out);
    scan_skills(&home.join(".claude/skills"), "", "skill", &mut out);
    for (plugin, dir) in plugin_dirs(home, project) {
        scan_commands(&dir.join("commands"), &format!("{plugin}:"), &plugin, 0, &mut out);
        scan_skills(&dir.join("skills"), &format!("{plugin}:"), &plugin, &mut out);
    }
    // Un comando del proyecto pisa a uno del usuario con el mismo nombre (como en Claude Code).
    let mut seen = std::collections::HashSet::new();
    out.retain(|c| seen.insert(c.name.clone()));
    out
}

#[tauri::command]
pub async fn claude_commands(roots: State<'_, Roots>, path: String) -> Result<Vec<ClaudeCommand>, String> {
    let project = roots.check(&path)?;
    blocking(move || {
        let home = dirs::home_dir().ok_or("sin home")?;
        Ok(list_commands(&home, &project))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_frontmatter_and_nested_names() {
        let base = std::env::temp_dir().join(format!("jig-cmds-{}", std::process::id()));
        let project = base.join("proj");
        let home = base.join("home");
        fs::create_dir_all(project.join(".claude/commands/git")).unwrap();
        fs::create_dir_all(home.join(".claude/skills/find-docs")).unwrap();
        fs::write(
            project.join(".claude/commands/git/push.md"),
            "---\ndescription: >-\n  Sube la rama\n  al remoto\nargument-hint: <rama>\n---\nCuerpo",
        )
        .unwrap();
        fs::write(home.join(".claude/skills/find-docs/SKILL.md"), "# Título\n\nBusca documentación.").unwrap();
        let cmds = list_commands(&home, &project);
        let push = cmds.iter().find(|c| c.name == "git:push").unwrap();
        assert_eq!(push.description, "Sube la rama al remoto");
        assert_eq!(push.argument_hint.as_deref(), Some("<rama>"));
        assert_eq!(push.source, "proyecto");
        let docs = cmds.iter().find(|c| c.name == "find-docs").unwrap();
        assert_eq!(docs.description, "Busca documentación.");
        fs::remove_dir_all(&base).unwrap();
    }
}
