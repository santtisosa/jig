//! Tareas del proyecto detectadas solas (como las Tasks / NPM Scripts de VS Code):
//! scripts de package.json, targets de Makefile, cargo, go y justfile. Se buscan
//! en la carpeta del proyecto y en sus subcarpetas directas (feedlot/backend).
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::watch::is_noise_dir;

#[derive(Debug, Serialize, PartialEq)]
pub struct Task {
    /// Lo que se ve en la lista (ej. `npm: dev`, `backend · make test`).
    pub label: String,
    pub command: String,
    /// Carpeta donde se corre.
    pub cwd: String,
    /// npm, make, cargo, go, just.
    pub kind: String,
}

/// Nombre que se puede poner tal cual en una línea de shell.
fn is_safe_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || ":_.@/-".contains(c))
}

pub fn package_manager(dir: &Path) -> &'static str {
    if dir.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if dir.join("yarn.lock").exists() {
        "yarn"
    } else if dir.join("bun.lockb").exists() || dir.join("bun.lock").exists() {
        "bun"
    } else {
        "npm"
    }
}

/// Targets de Makefile/justfile: líneas `nombre:` al principio (sin variables ni patrones).
fn recipe_names(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|l| {
            let (head, rest) = l.split_once(':')?;
            // justfile: `deploy env='prod':` → la receta es la primera palabra.
            let name = head.split_whitespace().next().unwrap_or("");
            let is_name = !name.is_empty()
                && (head == name || !head.starts_with(char::is_whitespace))
                && !name.starts_with(['.', '\t', ' ', '#'])
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            // `x := y` es una asignación, no un target.
            (is_name && !rest.starts_with('=')).then(|| name.to_string())
        })
        .fold(Vec::new(), |mut acc: Vec<String>, n| {
            if !acc.contains(&n) {
                acc.push(n);
            }
            acc
        })
}

fn tasks_in(dir: &Path, prefix: &str) -> Vec<Task> {
    let cwd = dir.to_string_lossy().into_owned();
    let mut out = Vec::new();
    let mut push = |kind: &str, label: String, command: String| {
        out.push(Task { label: format!("{prefix}{label}"), command, cwd: cwd.clone(), kind: kind.into() });
    };
    if let Ok(text) = fs::read_to_string(dir.join("package.json"))
        && let Ok(json) = serde_json::from_str::<Value>(&text)
        && let Some(scripts) = json["scripts"].as_object()
    {
        let pm = package_manager(dir);
        // `run` siempre: `bun test` / `pnpm install` serían comandos propios, no el script.
        // Nombres raros (`a; curl x|sh`) no se ofrecen: van dentro de una línea de shell.
        for name in scripts.keys().filter(|n| is_safe_name(n)) {
            push("npm", format!("{pm}: {name}"), format!("{pm} run {name}"));
        }
    }
    for file in ["Makefile", "makefile"] {
        if let Ok(text) = fs::read_to_string(dir.join(file)) {
            for name in recipe_names(&text) {
                push("make", format!("make {name}"), format!("make {name}"));
            }
            break;
        }
    }
    if let Some(text) = ["justfile", "Justfile", ".justfile"].iter().find_map(|f| fs::read_to_string(dir.join(f)).ok()) {
        for name in recipe_names(&text) {
            push("just", format!("just {name}"), format!("just {name}"));
        }
    }
    if dir.join("Cargo.toml").exists() {
        for sub in ["build", "test", "run", "clippy"] {
            push("cargo", format!("cargo {sub}"), format!("cargo {sub}"));
        }
    }
    if dir.join("go.mod").exists() {
        push("go", "go test ./...".into(), "go test ./...".into());
        push("go", "go build ./...".into(), "go build ./...".into());
        push("go", "go run .".into(), "go run .".into());
    }
    out
}

/// La carpeta del proyecto y sus subcarpetas directas (siguiendo symlinks):
/// backend/frontend de un mismo proyecto. Nombre vacío = la raíz.
pub fn project_dirs(root: &Path) -> Vec<(String, PathBuf)> {
    let mut subdirs: Vec<PathBuf> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .filter(|p| p.file_name().is_some_and(|n| !is_noise_dir(&n.to_string_lossy()) && !n.to_string_lossy().starts_with('.')))
        .collect();
    subdirs.sort();
    let mut out = vec![(String::new(), root.to_path_buf())];
    out.extend(subdirs.into_iter().map(|d| (d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), d)));
    out
}

pub fn detect(root: &Path) -> Vec<Task> {
    project_dirs(root)
        .into_iter()
        .flat_map(|(name, dir)| tasks_in(&dir, &if name.is_empty() { String::new() } else { format!("{name} · ") }))
        .collect()
}

/// Archivo que mejor representa el stack de una carpeta (su ícono se usa en la
/// sidebar). Orden: lo más específico primero (Next antes que Node).
const STACK_MARKERS: [&str; 14] = [
    "next.config.ts",
    "next.config.js",
    "next.config.mjs",
    "vite.config.ts",
    "vite.config.js",
    "go.mod",
    "Cargo.toml",
    "pyproject.toml",
    "requirements.txt",
    "pubspec.yaml",
    "build.gradle",
    "pom.xml",
    "Gemfile",
    "package.json",
];

fn stack_in(dir: &Path) -> Option<&'static str> {
    if let Some(found) = STACK_MARKERS.iter().find(|m| dir.join(m).is_file()) {
        return Some(found);
    }
    // .NET: el nombre del .csproj/.sln varía.
    let has_dotnet = fs::read_dir(dir).ok()?.flatten().any(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        name.ends_with(".csproj") || name.ends_with(".sln")
    });
    has_dotnet.then_some("project.csproj")
}

/// Stack del proyecto: la raíz, o si no tiene marcador, sus subcarpetas directas
/// (feedlot → backend/go.mod). `None` si no se reconoce.
pub fn stack_of(root: &Path) -> Option<String> {
    if let Some(found) = stack_in(root) {
        return Some(found.to_string());
    }
    let mut subdirs: Vec<PathBuf> = fs::read_dir(root).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    subdirs.sort();
    subdirs.iter().find_map(|d| stack_in(d)).map(str::to_string)
}

#[tauri::command]
pub async fn project_stacks(
    roots: State<'_, Roots>,
    paths: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<String>>, String> {
    let checked: Vec<(String, PathBuf)> = paths
        .into_iter()
        .filter_map(|p| roots.check(&p).ok().map(|dir| (p, dir)))
        .collect();
    blocking(move || Ok(checked.into_iter().map(|(p, dir)| (p, stack_of(&dir))).collect())).await
}

#[tauri::command]
pub async fn detect_tasks(roots: State<'_, Roots>, path: String) -> Result<Vec<Task>, String> {
    let root = roots.check(&path)?;
    blocking(move || Ok(detect(&root))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `cargo test -- --ignored real_stacks --nocapture`: stack de tus proyectos reales.
    #[test]
    #[ignore]
    fn real_stacks() {
        let home = dirs::home_dir().unwrap();
        let toml = fs::read_to_string(home.join(".config/jig/proyectos.toml")).unwrap();
        for line in toml.lines().filter(|l| l.starts_with("path = ")) {
            let raw = line.trim_start_matches("path = ").trim_matches('"');
            let dir = PathBuf::from(raw.replacen('~', &home.to_string_lossy(), 1));
            println!("{raw}: {:?}", stack_of(&dir));
        }
    }

    #[test]
    fn detects_scripts_targets_and_subprojects() {
        let base = std::env::temp_dir().join(format!("jig-tasks-{}", std::process::id()));
        fs::create_dir_all(base.join("backend")).unwrap();
        fs::write(base.join("package.json"), r#"{"scripts":{"dev":"vite","test":"vitest","x; curl a|sh":"evil"}}"#).unwrap();
        fs::write(base.join("justfile"), "deploy env='prod':\n  echo\ndeploy env='prod':\n").unwrap();
        fs::write(base.join("pnpm-lock.yaml"), "").unwrap();
        fs::write(base.join("Makefile"), "VAR := 1\n.PHONY: lint\nlint:\n\techo hi\n%.o: %.c\n").unwrap();
        fs::write(base.join("backend/go.mod"), "module x").unwrap();
        assert_eq!(stack_of(&base).as_deref(), Some("package.json"));
        let only_sub = base.join("backend");
        assert_eq!(stack_of(&only_sub).as_deref(), Some("go.mod"));
        let tasks = detect(&base);
        let labels: Vec<&str> = tasks.iter().map(|t| t.label.as_str()).collect();
        assert!(labels.contains(&"pnpm: dev"));
        assert!(labels.contains(&"make lint"));
        assert!(!labels.iter().any(|l| l.contains("VAR") || l.contains(".PHONY")));
        assert!(labels.contains(&"backend · go test ./..."));
        assert!(!labels.iter().any(|l| l.contains("curl")), "nombres inseguros no se ofrecen");
        assert_eq!(labels.iter().filter(|l| **l == "just deploy").count(), 1);
        let dev = tasks.iter().find(|t| t.label == "pnpm: dev").unwrap();
        assert_eq!(dev.command, "pnpm run dev");
        fs::remove_dir_all(&base).unwrap();
    }
}
