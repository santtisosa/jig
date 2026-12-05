//! Cambios vía el CLI `git` (respeta tu config y los worktrees sin hacer nada).
//! Siempre con argumentos separados, nunca a través de un shell.
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::State;

use crate::config::Roots;
use crate::watch::is_noise_dir;

/// Hasta qué profundidad se buscan repos hijos (Entraste UY → repo/worktree).
const SCAN_DEPTH: usize = 3;

#[derive(Debug, Serialize)]
pub struct FileChange {
    pub path: String,
    pub rel: String,
    /// M, A, D, R, U (conflicto) o ? (sin trackear).
    pub status: String,
}

#[derive(Debug, Serialize)]
pub struct RepoChanges {
    pub root: String,
    pub files: Vec<FileChange>,
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        .arg("--no-optional-locks")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("no pude correr git: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn toplevel(dir: &Path) -> Option<PathBuf> {
    let out = git(dir, &["rev-parse", "--show-toplevel"]).ok()?;
    Some(PathBuf::from(String::from_utf8_lossy(&out).trim()))
}

/// Repos debajo de `dir`. `.git` puede ser carpeta o archivo (worktree).
fn scan_down(dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    if dir.join(".git").exists() {
        found.push(dir.to_path_buf());
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir && !is_noise_dir(&name.to_string_lossy()) {
            scan_down(&entry.path(), depth - 1, found);
        }
    }
}

fn status_letter(xy: &str) -> String {
    let mut chars = xy.chars();
    let (x, y) = (chars.next().unwrap_or('.'), chars.next().unwrap_or('.'));
    let letter = if y != '.' { y } else { x };
    match letter {
        'T' => "M".into(),
        'C' => "A".into(),
        other => other.to_string(),
    }
}

/// Parsea `git status --porcelain=v2 -z`. Devuelve (estado, ruta relativa al repo).
fn parse_porcelain(raw: &[u8]) -> Vec<(String, String)> {
    let text = String::from_utf8_lossy(raw);
    let mut tokens = text.split('\0').filter(|t| !t.is_empty());
    let mut out = Vec::new();
    while let Some(record) = tokens.next() {
        // Cantidad de campos separados por espacio antes de la ruta, según el tipo.
        let (fields, status) = match record.as_bytes()[0] {
            b'1' => (9, None),
            b'2' => (10, None),
            b'u' => (11, Some("U".to_string())),
            b'?' => (2, Some("?".to_string())),
            _ => continue, // '!' (ignorados) y headers
        };
        let parts: Vec<&str> = record.splitn(fields, ' ').collect();
        let Some(path) = parts.last() else { continue };
        if record.starts_with('2') {
            tokens.next(); // la ruta de origen del rename viene en el token siguiente
        }
        let status = status.unwrap_or_else(|| status_letter(parts.get(1).unwrap_or(&"..")));
        out.push((status, (*path).to_string()));
    }
    out
}

fn repo_changes(repo: &Path, pathspec: &Path) -> Result<RepoChanges, String> {
    let spec = pathspec.to_string_lossy();
    let raw = git(
        repo,
        &["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", &spec],
    )?;
    let files = parse_porcelain(&raw)
        .into_iter()
        .map(|(status, rel)| FileChange {
            path: repo.join(&rel).to_string_lossy().into_owned(),
            rel,
            status,
        })
        .collect();
    Ok(RepoChanges { root: repo.to_string_lossy().into_owned(), files })
}

#[tauri::command]
pub async fn git_status(roots: State<'_, Roots>, path: String) -> Result<Vec<RepoChanges>, String> {
    let dir = roots.check(&path)?;
    // Proyecto dentro de un repo: solo los cambios bajo la carpeta del proyecto.
    if let Some(top) = toplevel(&dir) {
        return Ok(vec![repo_changes(&top, &dir)?]);
    }
    let mut repos = Vec::new();
    scan_down(&dir, SCAN_DEPTH, &mut repos);
    repos.iter().map(|r| repo_changes(r, r)).collect()
}

/// Contenido del archivo en HEAD. Vacío si no hay HEAD o el archivo es nuevo.
#[tauri::command]
pub async fn git_head_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check(&path)?;
    let dir = file.parent().ok_or("ruta inválida")?;
    let name = file.file_name().ok_or("ruta inválida")?.to_string_lossy();
    // `HEAD:./x` resuelve relativo al -C, así no hace falta calcular la ruta al repo.
    Ok(git(dir, &["show", &format!("HEAD:./{name}")])
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_record_type() {
        let raw = "1 .M N... 100644 100644 100644 a b src/a b.ts\0\
2 R. N... 100644 100644 100644 a b R100 nuevo.ts\0viejo.ts\0\
u UU N... 100644 100644 100644 100644 a b c conflicto.rs\0\
? sin trackear/ñ.md\0"
            .as_bytes();
        let got = parse_porcelain(raw);
        assert_eq!(
            got,
            vec![
                ("M".into(), "src/a b.ts".into()),
                ("R".into(), "nuevo.ts".into()),
                ("U".into(), "conflicto.rs".into()),
                ("?".into(), "sin trackear/ñ.md".into()),
            ]
        );
    }

    #[test]
    fn finds_repos_below_and_reports_changes() {
        let base = std::env::temp_dir().join(format!("jig-git-{}", std::process::id()));
        let repo = base.join("hijo");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]).unwrap();
        fs::write(repo.join("nuevo.txt"), "hola").unwrap();
        let mut found = Vec::new();
        scan_down(&base, SCAN_DEPTH, &mut found);
        assert_eq!(found, vec![repo.clone()]);
        let changes = repo_changes(&repo, &repo).unwrap();
        assert_eq!(changes.files[0].rel, "nuevo.txt");
        assert_eq!(changes.files[0].status, "?");
        fs::remove_dir_all(&base).unwrap();
    }
}
