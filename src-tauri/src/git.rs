//! Cambios vía el CLI `git` (respeta tu config y los worktrees sin hacer nada).
//! Siempre con argumentos separados, nunca a través de un shell.
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::roots::Roots;
use crate::watch::is_noise_dir;

/// Hasta qué profundidad se buscan repos hijos (acme → repo/worktree).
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
    /// Tiene cambios en el index (stage) listos para el próximo commit.
    pub is_staged: bool,
    /// Tiene cambios en el working tree sin stagear.
    pub is_unstaged: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Branch {
    /// `None` con HEAD separado.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// Sin upstream (rama nunca subida), `ahead` cuenta contra esta rama por defecto (`main`, `origin/main`).
    pub ahead_base: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct RepoChanges {
    pub root: String,
    pub branch: Branch,
    pub files: Vec<FileChange>,
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = crate::tools::git()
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
        // `path().is_dir()` sigue symlinks: billing/backend → erp/billing-backend.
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

/// Una línea de `git status --porcelain=v2`.
#[derive(Debug, PartialEq)]
struct StatusEntry {
    status: String,
    path: String,
    is_staged: bool,
    is_unstaged: bool,
}

/// Parsea `git status --porcelain=v2 -z`.
fn parse_porcelain(raw: &[u8]) -> Vec<StatusEntry> {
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
        let xy = parts.get(1).copied().unwrap_or("..");
        let (x, y) = (xy.chars().next().unwrap_or('.'), xy.chars().nth(1).unwrap_or('.'));
        let is_untracked = status.as_deref() == Some("?");
        let is_conflict = status.as_deref() == Some("U");
        let status = status.unwrap_or_else(|| status_letter(xy));
        out.push(StatusEntry {
            status,
            path: (*path).to_string(),
            is_staged: !is_untracked && !is_conflict && x != '.',
            is_unstaged: is_untracked || is_conflict || y != '.',
        });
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
        // Un repo anidado sin trackear (worktrees de agentes en `.claude/worktrees/`, clones) no es un cambio tuyo.
        .filter(|e| !(e.status == "?" && e.path.ends_with('/') && repo.join(&e.path).join(".git").exists()))
        .map(|StatusEntry { status, path: rel, is_staged, is_unstaged }| {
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
                is_staged,
                is_unstaged,
            }
        })
        .collect();
    let mut branch = parse_branch(&raw);
    if branch.upstream.is_none() {
        if let Some((base, ahead)) = branch.head.as_deref().and_then(|head| ahead_of_default(repo, head)) {
            branch.ahead = ahead;
            branch.ahead_base = Some(base);
        }
    }
    Ok(RepoChanges {
        root: repo.to_string_lossy().into_owned(),
        branch,
        files,
    })
}

/// Rama sin upstream: cuántos commits tiene por encima de la rama por defecto.
/// `None` si no hay rama por defecto o si estás parado en ella.
fn ahead_of_default(repo: &Path, head: &str) -> Option<(String, u32)> {
    let origin_head = git(repo, &["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"])
        .ok()
        .map(|raw| String::from_utf8_lossy(&raw).trim().to_string())
        .filter(|s| !s.is_empty());
    let base = origin_head.or_else(|| {
        ["main", "master"]
            .into_iter()
            .find(|b| git(repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{b}")]).is_ok())
            .map(str::to_string)
    })?;
    if base == head || base.strip_prefix("origin/") == Some(head) {
        return None;
    }
    let raw = git(repo, &["rev-list", "--count", &format!("{base}..HEAD")]).ok()?;
    let ahead = String::from_utf8_lossy(&raw).trim().parse().ok()?;
    Some((base, ahead))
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

/// Repos debajo de `dir` sin contar a `dir` mismo (los hijos, siguiendo symlinks).
fn scan_nested(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_noise_dir(&entry.file_name().to_string_lossy()) && path.is_dir() {
            scan_down(&path, SCAN_DEPTH - 1, found);
        }
    }
}

/// Cuántos `git status` corren a la vez (acme tiene ~60 worktrees).
const PARALLEL_REPOS: usize = 8;

/// `git status` de varios repos en paralelo, en el mismo orden.
fn changes_of(repos: &[PathBuf]) -> Result<Vec<RepoChanges>, String> {
    let mut out = Vec::with_capacity(repos.len());
    for chunk in repos.chunks(PARALLEL_REPOS) {
        let results: Vec<Result<RepoChanges, String>> = std::thread::scope(|scope| {
            let handles: Vec<_> = chunk.iter().map(|r| scope.spawn(move || repo_changes(r, r))).collect();
            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_else(|_| Err("git status falló".into())))
                .collect()
        });
        for result in results {
            // Un repo roto (worktree huérfano, .git dañado) no tumba a los demás.
            match result {
                Ok(changes) => out.push(changes),
                Err(e) => eprintln!("[git] salteo un repo: {e}"),
            }
        }
    }
    Ok(out)
}

fn status_of(dir: &Path) -> Result<Vec<RepoChanges>, String> {
    let Some(top) = toplevel(dir) else {
        // Carpeta sin git (acme): los repos que haya debajo.
        let mut repos = Vec::new();
        scan_down(dir, SCAN_DEPTH, &mut repos);
        return changes_of(&repos);
    };
    let visible_top = visible_toplevel(dir, &top);
    // La carpeta es la raíz del repo (monorepo, facultad): solo ese repo. Lo
    // anidado ahí adentro suelen ser worktrees o clones aparte, no "este" proyecto.
    if dir.canonicalize().ok().as_deref() == Some(top.as_path()) {
        return Ok(vec![repo_changes(&visible_top, dir)?]);
    }
    // Subcarpeta de un repo (billing dentro de monorepo): ese repo acotado a la
    // carpeta, más los repos anidados (billing/backend → erp/billing-backend),
    // que es donde Claude suele editar.
    let mut nested = Vec::new();
    scan_nested(dir, &mut nested);
    let mut repos = vec![repo_changes(&visible_top, dir)?];
    repos.extend(changes_of(&nested)?);
    Ok(repos)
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
        // Sin versión en HEAD (archivo nuevo) = vacío; si existe, con los límites del editor.
        match git(dir, &["show", &format!("HEAD:./{name}")]) {
            Ok(bytes) => crate::fs::editable_text(bytes),
            Err(_) => Ok(String::new()),
        }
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
        let got: Vec<(String, String)> = parse_porcelain(raw).into_iter().map(|e| (e.status, e.path)).collect();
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

    /// Contra tus proyectos reales: `cargo test -- --ignored real_projects --nocapture`.
    #[test]
    #[ignore]
    fn real_projects_report_repos() {
        let home = dirs::home_dir().unwrap();
        let toml = fs::read_to_string(home.join(".config/jig/proyectos.toml")).unwrap();
        for line in toml.lines().filter(|l| l.starts_with("path = ")) {
            let raw = line.trim_start_matches("path = ").trim_matches('"');
            let dir = PathBuf::from(raw.replacen('~', &home.to_string_lossy(), 1));
            let repos = status_of(&dir).unwrap_or_default();
            let summary: Vec<String> = repos
                .iter()
                .map(|r| format!("{}({})", r.root.rsplit('/').next().unwrap_or(""), r.files.len()))
                .collect();
            println!("{raw}: {}", summary.join(", "));
        }
    }

    #[test]
    fn nested_repos_inside_an_outer_repo_are_reported() {
        let base = std::env::temp_dir().join(format!("jig-nested-{}", std::process::id()));
        let project = base.join("clientes/billing");
        let inner = base.join("erp/back");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&inner).unwrap();
        git(&base, &["init", "-q"]).unwrap();
        git(&inner, &["init", "-q"]).unwrap();
        std::os::unix::fs::symlink(&inner, project.join("backend")).unwrap();
        fs::write(inner.join("main.go"), "package main").unwrap();
        let repos = status_of(&project).unwrap();
        assert_eq!(repos.len(), 2, "repo exterior + anidado");
        let nested = &repos[1];
        assert!(nested.root.ends_with("clientes/billing/backend"));
        assert_eq!(nested.files[0].rel, "main.go");
        fs::remove_dir_all(&base).unwrap();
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

    #[test]
    fn unpushed_branch_counts_against_main_and_hides_nested_worktrees() {
        let repo = std::env::temp_dir().join(format!("jig-ahead-{}", std::process::id()));
        fs::create_dir_all(&repo).unwrap();
        let commit = |msg: &str| {
            fs::write(repo.join("a.txt"), msg).unwrap();
            git(&repo, &["add", "a.txt"]).unwrap();
            git(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg]).unwrap();
        };
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        commit("base");
        git(&repo, &["checkout", "-q", "-b", "pila/x"]).unwrap();
        commit("uno");
        commit("dos");
        // Un worktree de agente anidado, sin trackear.
        let nested = repo.join(".claude/worktrees/agent-1");
        fs::create_dir_all(&nested).unwrap();
        git(&nested, &["init", "-q"]).unwrap();
        fs::write(nested.join("x.txt"), "x").unwrap();

        let changes = repo_changes(&repo, &repo).unwrap();
        assert_eq!(changes.branch.upstream, None);
        assert_eq!((changes.branch.ahead, changes.branch.ahead_base.as_deref()), (2, Some("main")));
        assert!(changes.files.is_empty(), "el worktree anidado no es un cambio: {:?}", changes.files.iter().map(|f| &f.rel).collect::<Vec<_>>());

        git(&repo, &["checkout", "-q", "main"]).unwrap();
        let on_main = repo_changes(&repo, &repo).unwrap();
        assert_eq!((on_main.branch.ahead, on_main.branch.ahead_base), (0, None));
        fs::remove_dir_all(&repo).unwrap();
    }
}
