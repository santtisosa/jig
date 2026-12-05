//! Cambios vía el CLI `git` (respeta tu config y los worktrees sin hacer nada).
//! Siempre con argumentos separados, nunca a través de un shell.
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::State;

use crate::roots::Roots;
use crate::watch::is_noise_dir;

/// Hasta qué profundidad se buscan repos hijos (Entraste UY → repo/worktree).
const SCAN_DEPTH: usize = 3;
/// Árbol vacío de git: base del diff en un repo sin commits.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/// Archivos sin trackear más grandes que esto no cuentan líneas (+?).
const MAX_COUNTED_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct FileChange {
    pub path: String,
    pub rel: String,
    /// M, A, D, R, U (conflicto) o ? (sin trackear).
    pub status: String,
    /// Líneas agregadas/borradas; `None` en binarios o archivos enormes.
    pub added: Option<u32>,
    pub removed: Option<u32>,
}

#[derive(Debug, Default, Serialize)]
pub struct Branch {
    /// `None` con HEAD separado.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Serialize)]
pub struct RepoChanges {
    pub root: String,
    pub branch: Branch,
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
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        // `path().is_dir()` sigue symlinks: feedlot/backend → erp/feedlot-backend.
        if !is_noise_dir(&name.to_string_lossy()) && entry.path().is_dir() {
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

/// Headers `# branch.*` de `git status --porcelain=v2 --branch -z`.
fn parse_branch(raw: &[u8]) -> Branch {
    let text = String::from_utf8_lossy(raw);
    let mut branch = Branch::default();
    for header in text.split('\0').filter_map(|t| t.strip_prefix("# branch.")) {
        let (key, value) = header.split_once(' ').unwrap_or((header, ""));
        match key {
            "head" if value != "(detached)" => branch.head = Some(value.to_string()),
            "upstream" => branch.upstream = Some(value.to_string()),
            "ab" => {
                let mut nums = value.split(' ').map(|n| n.trim_start_matches(['+', '-']));
                branch.ahead = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
                branch.behind = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
            }
            _ => {}
        }
    }
    branch
}

/// `git diff --numstat -z`: ruta → (agregadas, borradas). Binarios = `None`.
fn parse_numstat(raw: &[u8]) -> HashMap<String, (Option<u32>, Option<u32>)> {
    let text = String::from_utf8_lossy(raw);
    let mut tokens = text.split('\0');
    let mut out = HashMap::new();
    while let Some(record) = tokens.next() {
        let mut fields = record.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };
        // Rename: la ruta viene vacía y siguen dos tokens (origen, destino).
        let path = if path.is_empty() {
            tokens.next();
            tokens.next().unwrap_or_default()
        } else {
            path
        };
        out.insert(path.to_string(), (a.parse().ok(), d.parse().ok()));
    }
    out
}

/// Líneas de un archivo sin trackear (todas cuentan como agregadas).
fn count_lines(path: &Path) -> Option<u32> {
    if fs::metadata(path).ok()?.len() > MAX_COUNTED_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    let newlines = bytes.iter().filter(|b| **b == b'\n').count();
    let unterminated = usize::from(bytes.last().is_some_and(|b| *b != b'\n'));
    u32::try_from(newlines + unterminated).ok()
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
            _ => continue, // '!' (ignorados) y headers '#'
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
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
            "--",
            &spec,
        ],
    )?;
    let base = if git(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
        "HEAD"
    } else {
        EMPTY_TREE
    };
    // Si numstat falla (raro), se muestran los cambios sin +/−.
    let stats = git(repo, &["diff", base, "--numstat", "-z", "--", &spec])
        .map(|raw| parse_numstat(&raw))
        .unwrap_or_default();
    let files = parse_porcelain(&raw)
        .into_iter()
        .map(|(status, rel)| {
            let path = repo.join(&rel);
            let (added, removed) = match stats.get(&rel) {
                Some(stat) => *stat,
                None if status == "?" => (count_lines(&path), Some(0)),
                None => (None, None),
            };
            FileChange {
                path: path.to_string_lossy().into_owned(),
                rel,
                status,
                added,
                removed,
            }
        })
        .collect();
    Ok(RepoChanges {
        root: repo.to_string_lossy().into_owned(),
        branch: parse_branch(&raw),
        files,
    })
}

/// `rev-parse --show-toplevel` devuelve la ruta real; si el proyecto se ve vía
/// symlink, se traduce al mismo prefijo visible para que coincida con el árbol.
fn visible_toplevel(dir: &Path, top: &Path) -> PathBuf {
    let Ok(real_dir) = dir.canonicalize() else {
        return top.to_path_buf();
    };
    match real_dir.strip_prefix(top) {
        Ok(rel) if dir.ends_with(rel) => {
            let levels = rel.components().count();
            dir.ancestors().nth(levels).map_or_else(|| top.to_path_buf(), Path::to_path_buf)
        }
        _ => top.to_path_buf(),
    }
}

fn status_of(dir: &Path) -> Result<Vec<RepoChanges>, String> {
    // Proyecto dentro de un repo: solo los cambios bajo la carpeta del proyecto.
    if let Some(top) = toplevel(dir) {
        return Ok(vec![repo_changes(&visible_toplevel(dir, &top), dir)?]);
    }
    let mut repos = Vec::new();
    scan_down(dir, SCAN_DEPTH, &mut repos);
    repos.iter().map(|r| repo_changes(r, r)).collect()
}

/// Corre trabajo bloqueante (git, disco) fuera de los workers async de tokio.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("tarea interrumpida: {e}"))?
}

#[tauri::command]
pub async fn git_status(roots: State<'_, Roots>, path: String) -> Result<Vec<RepoChanges>, String> {
    let dir = roots.check(&path)?;
    blocking(move || status_of(&dir)).await
}

/// Contenido del archivo en HEAD. Vacío si no hay HEAD o el archivo es nuevo.
#[tauri::command]
pub async fn git_head_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check(&path)?;
    blocking(move || {
        let dir = file.parent().ok_or("ruta inválida")?;
        let name = file.file_name().ok_or("ruta inválida")?.to_string_lossy();
        // `HEAD:./x` resuelve relativo al -C, así no hace falta calcular la ruta al repo.
        Ok(git(dir, &["show", &format!("HEAD:./{name}")])
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default())
    })
    .await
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
    fn parses_branch_headers_and_numstat() {
        let raw = b"# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0";
        let branch = parse_branch(raw);
        assert_eq!(branch.head.as_deref(), Some("main"));
        assert_eq!((branch.ahead, branch.behind), (2, 1));
        assert_eq!(parse_branch(b"# branch.head (detached)\0").head, None);

        let stats = parse_numstat(b"3\t1\tsrc/a.rs\0-\t-\tlogo.png\0" as &[u8]);
        assert_eq!(stats["src/a.rs"], (Some(3), Some(1)));
        assert_eq!(stats["logo.png"], (None, None));
        let renamed = parse_numstat(b"0\t0\t\0viejo.rs\0nuevo.rs\0");
        assert_eq!(renamed["nuevo.rs"], (Some(0), Some(0)));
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
        assert_eq!(changes.files[0].added, Some(1));
        assert_eq!(changes.branch.ahead, 0);
        fs::remove_dir_all(&base).unwrap();
    }
}
