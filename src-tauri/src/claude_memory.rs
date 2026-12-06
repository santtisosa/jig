//! Archivos de memoria y reglas que Claude Code lee para un proyecto, para
//! verlos y editarlos desde Jig: CLAUDE.md del proyecto y global, reglas,
//! memoria automática y settings del proyecto.
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::sessions::encode_cwd;

const MAX_RULE_DEPTH: usize = 3;

#[derive(Debug, Serialize)]
pub struct MemoryFile {
    pub label: String,
    pub path: String,
    /// proyecto, global, reglas, memoria.
    pub group: String,
    pub exists: bool,
    /// Bytes del archivo (para estimar cuánto contexto ocupa: ~4 bytes por token).
    pub bytes: u64,
}

fn md_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() && depth < MAX_RULE_DEPTH {
            md_files(&path, depth + 1, out);
        } else if path.extension().is_some_and(|e| e == "md") {
            out.push(path);
        }
    }
}

pub fn memory_files(home: &Path, project: &Path) -> Vec<MemoryFile> {
    let entry = |label: &str, path: PathBuf, group: &str| MemoryFile {
        label: label.to_string(),
        exists: path.is_file(),
        bytes: fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
        path: path.to_string_lossy().into_owned(),
        group: group.to_string(),
    };
    let claude = home.join(".claude");
    let mut out = vec![
        entry("CLAUDE.md del proyecto", project.join("CLAUDE.md"), "proyecto"),
        entry("CLAUDE.local.md (solo tuyo)", project.join("CLAUDE.local.md"), "proyecto"),
        entry("Settings del proyecto", project.join(".claude/settings.json"), "proyecto"),
        entry("CLAUDE.md global", claude.join("CLAUDE.md"), "global"),
    ];
    let mut rules = Vec::new();
    md_files(&claude.join("rules"), 0, &mut rules);
    for path in rules {
        let rel = path.strip_prefix(claude.join("rules")).unwrap_or(&path).to_string_lossy().into_owned();
        out.push(entry(&rel, path, "reglas"));
    }
    let real = project.canonicalize().unwrap_or_else(|_| project.to_path_buf());
    let mut memory = Vec::new();
    md_files(&claude.join("projects").join(encode_cwd(&real)).join("memory"), MAX_RULE_DEPTH, &mut memory);
    for path in memory {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        out.push(entry(&name, path, "memoria"));
    }
    out
}

#[tauri::command]
pub async fn claude_memory(roots: State<'_, Roots>, path: String) -> Result<Vec<MemoryFile>, String> {
    let project = roots.check(&path)?;
    blocking(move || Ok(memory_files(&dirs::home_dir().ok_or("sin home")?, &project))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_project_global_rules_and_memory() {
        let base = std::env::temp_dir().join(format!("jig-mem-{}", std::process::id()));
        let home = base.join("home");
        let project = base.join("proj");
        fs::create_dir_all(home.join(".claude/rules/ecc")).unwrap();
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("CLAUDE.md"), "# p").unwrap();
        fs::write(home.join(".claude/rules/ecc/style.md"), "x").unwrap();
        let mem = home.join(".claude/projects").join(encode_cwd(&project.canonicalize().unwrap())).join("memory");
        fs::create_dir_all(&mem).unwrap();
        fs::write(mem.join("MEMORY.md"), "m").unwrap();
        let files = memory_files(&home, &project);
        assert!(files.iter().any(|f| f.group == "proyecto" && f.label.starts_with("CLAUDE.md") && f.exists));
        assert!(files.iter().any(|f| f.group == "reglas" && f.label == "ecc/style.md"));
        assert!(files.iter().any(|f| f.group == "memoria" && f.label == "MEMORY.md"));
        fs::remove_dir_all(&base).unwrap();
    }
}
