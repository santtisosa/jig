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
pub(crate) const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/// Archivos sin trackear más grandes que esto no cuentan líneas (+?).
const MAX_COUNTED_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct FileChange {
    pub path: String,
    pub rel: String,
    /// M, A, D, R, U (conflicto) o ? (sin trackear).
    pub status: String,
    /// Renombrado: la ruta que tenía en HEAD (ahí está su versión anterior).
    pub orig_path: Option<String>,
    /// Líneas agregadas/borradas entre HEAD y el disco; `None` si no se pueden contar.
    pub added: Option<u32>,
    pub removed: Option<u32>,
    /// Lo mismo, separado: lo que entra en el próximo commit y lo que todavía no.
    pub staged: LineCount,
    pub unstaged: LineCount,
    pub is_binary: bool,
    /// Tiene cambios en el index (stage) listos para el próximo commit.
    pub is_staged: bool,
    /// Tiene cambios en el working tree sin stagear.
    pub is_unstaged: bool,
    /// Cambia cuando cambia el archivo en disco: "ya lo vi" deja de valer.
    pub version: String,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize)]
pub struct LineCount {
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
    /// Sin upstream (rama nunca subida), `ahead` cuenta contra esta rama por defecto (`main`, `origin/main`).
    pub ahead_base: Option<String>,
    /// Sigue a una rama que ya no está en el remoto (la borraron al mergear el PR).
    pub is_upstream_gone: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct RepoChanges {
    pub root: String,
    pub branch: Branch,
    pub files: Vec<FileChange>,
    /// Git no pudo leer este repo (los demás del proyecto se muestran igual).
    pub error: Option<String>,
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = crate::tools::git()
        // Los mensajes se comparan (`is_missing`): sin esto llegan en el idioma del sistema.
        .env("LC_ALL", "C")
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

/// `None` = no es un repo. Cualquier otro error (licencia de Xcode sin aceptar, "dubious
/// ownership") se devuelve: decir "este proyecto no usa git" sería mentira.
fn toplevel(dir: &Path) -> Result<Option<PathBuf>, String> {
    match git(dir, &["rev-parse", "--show-toplevel"]) {
        Ok(out) => Ok(Some(PathBuf::from(String::from_utf8_lossy(&out).trim_end_matches('\n')))),
        Err(e) if e.contains("not a git repository") => Ok(None),
        Err(e) => Err(e),
    }
}

/// `git show` falló porque esa versión del archivo no existe (archivo nuevo, repo sin commits).
fn is_missing(error: &str) -> bool {
    ["does not exist", "but not in", "invalid object name", "unknown revision", "bad revision", "neither on disk nor in the index"]
        .iter()
        .any(|text| error.contains(text))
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
    let mut has_counts = false;
    for header in text.split('\0').filter_map(|t| t.strip_prefix("# branch.")) {
        let (key, value) = header.split_once(' ').unwrap_or((header, ""));
        match key {
            "head" if value != "(detached)" => branch.head = Some(value.to_string()),
            "upstream" => branch.upstream = Some(value.to_string()),
            "ab" => {
                has_counts = true;
                let mut nums = value.split(' ').map(|n| n.trim_start_matches(['+', '-']));
                branch.ahead = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
                branch.behind = nums.next().and_then(|n| n.parse().ok()).unwrap_or(0);
            }
            _ => {}
        }
    }
    // Con upstream, git siempre cuenta adelante/atrás; si no lo hace es que esa rama ya no existe.
    branch.is_upstream_gone = branch.upstream.is_some() && !has_counts;
    branch
}

/// `git diff --numstat -z`: ruta → líneas agregadas y borradas. Binarios = `None`.
fn parse_numstat(raw: &[u8]) -> HashMap<String, LineCount> {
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
        out.insert(path.to_string(), LineCount { added: a.parse().ok(), removed: d.parse().ok() });
    }
    out
}

/// Líneas de un archivo sin trackear (todas cuentan como agregadas) y si es binario.
fn count_lines(path: &Path) -> (LineCount, bool) {
    let unknown = LineCount::default();
    if fs::metadata(path).map_or(true, |m| m.len() > MAX_COUNTED_BYTES) {
        return (unknown, false);
    }
    let Ok(bytes) = fs::read(path) else { return (unknown, false) };
    if bytes.contains(&0) {
        return (unknown, true);
    }
    let newlines = bytes.iter().filter(|b| **b == b'\n').count();
    let unterminated = usize::from(bytes.last().is_some_and(|b| *b != b'\n'));
    (LineCount { added: u32::try_from(newlines + unterminated).ok(), removed: Some(0) }, false)
}

/// Fecha y tamaño del archivo: alcanza para saber que cambió, sin leerlo. Vacío si se borró.
fn version_of(path: &Path) -> String {
    let Ok(meta) = fs::metadata(path) else { return String::new() };
    let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
    format!("{}:{}", modified.map_or(0, |d| d.as_nanos()), meta.len())
}

/// Una línea de `git status --porcelain=v2`.
#[derive(Debug, PartialEq)]
struct StatusEntry {
    status: String,
    path: String,
    /// Ruta de origen de un renombre.
    orig: Option<String>,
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
        // La ruta de origen del renombre viene en el token siguiente.
        let orig = if record.starts_with('2') { tokens.next().map(str::to_string) } else { None };
        let xy = parts.get(1).copied().unwrap_or("..");
        let (x, y) = (xy.chars().next().unwrap_or('.'), xy.chars().nth(1).unwrap_or('.'));
        let is_untracked = status.as_deref() == Some("?");
        let is_conflict = status.as_deref() == Some("U");
        let status = status.unwrap_or_else(|| status_letter(xy));
        out.push(StatusEntry {
            status,
            path: (*path).to_string(),
            orig,
            is_staged: !is_untracked && !is_conflict && x != '.',
            is_unstaged: is_untracked || is_conflict || y != '.',
        });
    }
    out
}

fn repo_changes(repo: &Path, pathspec: &Path) -> Result<RepoChanges, String> {
    repo_changes_in(repo, &[pathspec.to_path_buf()])
}

/// Cambios de un repo, solo en esas rutas.
pub(crate) fn repo_changes_in(repo: &Path, paths: &[PathBuf]) -> Result<RepoChanges, String> {
    let specs: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    // Literales: en Next.js `app/[id]/page.tsx` es un archivo, no un patrón.
    let scoped = |args: &[&str]| {
        let mut full = vec!["--literal-pathspecs"];
        full.extend(args);
        full.push("--");
        full.extend(specs.iter().map(String::as_str));
        git(repo, &full)
    };
    let raw = scoped(&["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])?;
    let base = if git(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
        "HEAD"
    } else {
        EMPTY_TREE
    };
    // Si numstat falla (raro), se muestran los cambios sin +/−.
    let numstat = |args: &[&str]| {
        let full: Vec<&str> = [&["diff", "-M", "--numstat", "-z"], args].concat();
        scoped(&full).map(|raw| parse_numstat(&raw)).unwrap_or_default()
    };
    let entries = parse_porcelain(&raw);
    let total = numstat(&[base]);
    // Con partes en stage y partes sin stagear en el mismo archivo hacen falta los dos diffs; si
    // no, el total ya es el del único grupo donde aparece.
    let is_split = entries.iter().any(|e| e.is_staged && e.is_unstaged);
    let (staged, unstaged) = if is_split { (numstat(&["--cached", base]), numstat(&[])) } else { Default::default() };
    let files = entries
        .into_iter()
        // Un repo anidado sin trackear (worktrees de agentes en `.claude/worktrees/`, clones) no es un cambio tuyo.
        .filter(|e| !(e.status == "?" && e.path.ends_with('/') && repo.join(&e.path).join(".git").exists()))
        .map(|StatusEntry { status, path: rel, orig, is_staged, is_unstaged }| {
            let path = repo.join(&rel);
            let (count, is_binary) = match total.get(&rel) {
                Some(count) => (*count, count.added.is_none()),
                None if status == "?" => count_lines(&path),
                // Stage y disco se compensan: contra HEAD no cambió nada.
                None => (LineCount { added: Some(0), removed: Some(0) }, false),
            };
            let part = |of: &HashMap<String, LineCount>, is_in_group: bool| match (is_staged && is_unstaged, is_in_group) {
                (true, _) => of.get(&rel).copied().unwrap_or_default(),
                (false, true) => count,
                (false, false) => LineCount::default(),
            };
            FileChange {
                staged: part(&staged, is_staged),
                unstaged: part(&unstaged, is_unstaged),
                path: path.to_string_lossy().into_owned(),
                orig_path: orig.map(|o| repo.join(o).to_string_lossy().into_owned()),
                version: version_of(&path),
                rel,
                status,
                added: count.added,
                removed: count.removed,
                is_binary,
                is_staged,
                is_unstaged,
            }
        })
        .collect();
    let mut branch = parse_branch(&raw);
    if branch.upstream.is_none() || branch.is_upstream_gone {
        if let Some((base, ahead)) = branch.head.as_deref().and_then(|head| ahead_of_default(repo, head)) {
            branch.ahead = ahead;
            branch.ahead_base = Some(base);
        }
    }
    Ok(RepoChanges {
        root: repo.to_string_lossy().into_owned(),
        branch,
        files,
        error: None,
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
pub(crate) fn changes_of(repos: &[PathBuf]) -> Result<Vec<RepoChanges>, String> {
    let mut out = Vec::with_capacity(repos.len());
    for chunk in repos.chunks(PARALLEL_REPOS) {
        let results: Vec<Result<RepoChanges, String>> = std::thread::scope(|scope| {
            let handles: Vec<_> = chunk.iter().map(|r| scope.spawn(move || repo_changes(r, r))).collect();
            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_else(|_| Err("git status falló".into())))
                .collect()
        });
        for (repo, result) in chunk.iter().zip(results) {
            out.push(or_broken(repo, result));
        }
    }
    Ok(out)
}

/// Un repo roto (worktree huérfano, .git dañado) no tumba a los demás, pero se dice.
pub(crate) fn or_broken(repo: &Path, result: Result<RepoChanges, String>) -> RepoChanges {
    result.unwrap_or_else(|e| RepoChanges {
        root: repo.to_string_lossy().into_owned(),
        error: Some(e),
        ..Default::default()
    })
}

/// Los repos de un proyecto, con la ruta como se ve en Jig: el que contiene la carpeta (o es
/// ella misma) y los de más abajo.
pub(crate) fn own_repos(dir: &Path) -> Result<(Option<PathBuf>, Vec<PathBuf>), String> {
    let mut below = Vec::new();
    let Some(top) = toplevel(dir)? else {
        // Carpeta sin git (acme): los repos que haya debajo.
        scan_down(dir, SCAN_DEPTH, &mut below);
        return Ok((None, below));
    };
    // La carpeta es la raíz del repo (monorepo, facultad): solo ese repo. Lo
    // anidado ahí adentro suelen ser worktrees o clones aparte, no "este" proyecto.
    // Si Claude edita en uno, aparece por `edited_repos`.
    if dir.canonicalize().ok().as_deref() != Some(top.as_path()) {
        // Subcarpeta de un repo (billing dentro de monorepo): ese repo acotado a la
        // carpeta, más los repos anidados (billing/backend → erp/billing-backend),
        // que es donde Claude suele editar.
        scan_nested(dir, &mut below);
    }
    Ok((Some(visible_toplevel(dir, &top)), below))
}

fn status_of(dir: &Path) -> Result<Vec<RepoChanges>, String> {
    let (top, below) = own_repos(dir)?;
    let mut repos = Vec::new();
    if let Some(top) = top {
        repos.push(repo_changes(&top, dir)?);
    }
    repos.extend(changes_of(&below)?);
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

/// `git show <rev>:./archivo`, con los límites del editor. Vacío si esa versión no existe.
pub(crate) fn show_file(file: &Path, rev: &str) -> Result<String, String> {
    let name = file.file_name().ok_or("ruta inválida")?.to_string_lossy().into_owned();
    // La carpeta puede no existir más (se borró o se renombró): se parte del ancestro que quede.
    let parent = file.parent().ok_or("ruta inválida")?;
    let dir = parent.ancestors().find(|d| d.is_dir()).ok_or("ruta inválida")?;
    let rel = parent.strip_prefix(dir).map_err(|e| e.to_string())?.join(name);
    // `HEAD:./x` resuelve relativo al -C, así no hace falta calcular la ruta al repo.
    match git(dir, &["show", &format!("{rev}:./{}", rel.to_string_lossy())]) {
        Ok(bytes) => crate::fs::editable_text(bytes),
        Err(e) if is_missing(&e) => Ok(String::new()),
        Err(e) => Err(e),
    }
}

/// Contenido del archivo en HEAD. Vacío si no hay HEAD o el archivo es nuevo.
#[tauri::command]
pub async fn git_head_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check_followed(&path)?;
    blocking(move || show_file(&file, "HEAD")).await
}

/// Contenido del archivo en el index: lo que entraría en el próximo commit.
#[tauri::command]
pub async fn git_index_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check_followed(&path)?;
    blocking(move || show_file(&file, "")).await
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

        let lines = |added, removed| LineCount { added, removed };
        let stats = parse_numstat(b"3\t1\tsrc/a.rs\0-\t-\tlogo.png\0" as &[u8]);
        assert_eq!(stats["src/a.rs"], lines(Some(3), Some(1)));
        assert_eq!(stats["logo.png"], lines(None, None));
        let renamed = parse_numstat(b"0\t0\t\0viejo.rs\0nuevo.rs\0");
        assert_eq!(renamed["nuevo.rs"], lines(Some(0), Some(0)));
    }

    /// Repo descartable con un commit de `files` y un `git` listo para usar.
    fn temp_repo(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let repo = std::env::temp_dir().join(format!("jig-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        for (file, text) in files {
            fs::write(repo.join(file), text).unwrap();
        }
        git(&repo, &["add", "-A"]).unwrap();
        commit(&repo, "base");
        repo
    }

    fn commit(repo: &Path, message: &str) {
        git(repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message]).unwrap();
    }

    #[test]
    fn staged_and_unstaged_parts_are_counted_apart() {
        let repo = temp_repo("split", &[("a.txt", "1\n2\n3\n")]);
        let file = repo.join("a.txt");
        fs::write(&file, "1\n2\n3\n4\n").unwrap();
        git(&repo, &["add", "a.txt"]).unwrap();
        fs::write(&file, "1\n2\n3\n4\n5\n6\n").unwrap();
        let change = repo_changes(&repo, &repo).unwrap().files.remove(0);
        assert_eq!((change.added, change.staged.added, change.unstaged.added), (Some(3), Some(1), Some(2)));
        assert_eq!(show_file(&file, "").unwrap(), "1\n2\n3\n4\n", "el index, no el disco");
        // El disco volvió a HEAD: no hay líneas de diferencia, pero tampoco es un binario.
        fs::write(&file, "1\n2\n3\n").unwrap();
        let back = repo_changes(&repo, &repo).unwrap().files.remove(0);
        assert_eq!((back.added, back.is_binary, back.staged.added), (Some(0), false, Some(1)));
        assert_ne!(back.version, change.version);
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn a_rename_keeps_where_it_came_from() {
        let repo = temp_repo("rename", &[("viejo.txt", "uno\ndos\ntres\ncuatro\ncinco\n")]);
        fs::create_dir(repo.join("sub")).unwrap();
        git(&repo, &["mv", "viejo.txt", "sub/nuevo.txt"]).unwrap();
        let change = repo_changes(&repo, &repo).unwrap().files.remove(0);
        let orig = PathBuf::from(change.orig_path.unwrap());
        assert_eq!((change.status.as_str(), &orig), ("R", &repo.join("viejo.txt")));
        assert_eq!(show_file(&orig, "HEAD").unwrap(), "uno\ndos\ntres\ncuatro\ncinco\n");
        assert_eq!(show_file(&repo.join("sub/nuevo.txt"), "HEAD").unwrap(), "", "en HEAD no existía");
        assert_eq!(show_file(&repo.join("no/existe/x.txt"), "HEAD").unwrap(), "");
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn a_deleted_remote_branch_does_not_hide_unpushed_commits() {
        let repo = temp_repo("gone", &[("a.txt", "a")]);
        git(&repo, &["checkout", "-q", "-b", "feat"]).unwrap();
        commit(&repo, "sin subir");
        git(&repo, &["config", "branch.feat.remote", "origin"]).unwrap();
        git(&repo, &["config", "branch.feat.merge", "refs/heads/feat"]).unwrap();
        git(&repo, &["config", "remote.origin.url", "/no/existe"]).unwrap();
        git(&repo, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]).unwrap();
        let branch = repo_changes(&repo, &repo).unwrap().branch;
        assert_eq!((branch.is_upstream_gone, branch.ahead, branch.ahead_base.as_deref()), (true, 1, Some("main")));
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn a_broken_repo_is_an_error_not_a_folder_without_git() {
        let base = std::env::temp_dir().join(format!("jig-broken-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("roto")).unwrap();
        // Un worktree cuya carpeta de git ya no está.
        fs::write(base.join("roto/.git"), "gitdir: /no/existe/worktrees/x\n").unwrap();
        let repos = status_of(&base).unwrap();
        assert_eq!(repos.len(), 1);
        assert!(repos[0].error.is_some());
        fs::remove_dir_all(&base).unwrap();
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
