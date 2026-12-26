//! Checkpoints por turno de Claude: antes de que Claude empiece a trabajar se
//! guarda una foto del working tree (incluidos archivos nuevos) como commit
//! suelto en `refs/jig/checkpoints/<ms>`. No toca tu index, tus ramas ni el stash.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;

/// `refs/worktree/…` es propio de cada worktree: dos agentes en paralelo no se
/// pisan los checkpoints (git ≥ 2.25).
const REF_PREFIX: &str = "refs/worktree/jig/checkpoints/";
/// Prefijo de las fotos que saca Jig antes de cada turno (ver agent.ts).
const TURN_LABEL: &str = "Antes del turno";
/// En el cuerpo de la foto: de qué carpeta del repo es el turno. Dos proyectos del mismo monorepo
/// comparten las fotos, pero no los turnos.
const SCOPE_KEY: &str = "Jig-Scope: ";
/// Se guardan los últimos N por repo; los más viejos se borran solos.
const KEEP: usize = 40;

fn git_with(repo: &Path, index: Option<&Path>, args: &[&str]) -> Result<String, String> {
    let mut cmd = crate::tools::git();
    // UTC: las horas del reflog se comparan con las de la conversación (ver `committed_since`).
    cmd.arg("-C").arg(repo).args(args).env("GIT_TERMINAL_PROMPT", "0").env("TZ", "UTC");
    if let Some(index) = index {
        // Index temporal: el `git add -A` de la foto no toca tu stage.
        cmd.env("GIT_INDEX_FILE", index);
    }
    let out = cmd.output().map_err(|e| format!("no pude correr git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    git_with(repo, None, args)
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Archivos sin trackear más grandes que esto no entran en la foto (videos,
/// dumps, builds): hashearlos en cada turno hincha .git y demora a Claude.
const MAX_UNTRACKED_BYTES: u64 = 5 * 1024 * 1024;

/// Un index temporal propio por foto: varios repos del mismo proyecto se
/// fotografían a la vez y no pueden compartir archivo.
fn temp_index() -> PathBuf {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    std::env::temp_dir().join(format!("jig-checkpoint-{}-{}-{n}.index", std::process::id(), now_ms()))
}

/// Sin trackear y demasiado grandes (excluidos de la foto y del restore).
fn big_untracked(repo: &Path) -> Vec<String> {
    git(repo, &["ls-files", "-z", "--others", "--exclude-standard"])
        .unwrap_or_default()
        .split('\0')
        .filter(|rel| !rel.is_empty() && fs::metadata(repo.join(rel)).is_ok_and(|m| m.len() > MAX_UNTRACKED_BYTES))
        .map(str::to_string)
        .collect()
}

/// Árbol del working tree actual (tracked + untracked no ignorados, menos los gigantes).
fn snapshot_tree(repo: &Path) -> Result<String, String> {
    let index = temp_index();
    let result = (|| {
        let real_index = PathBuf::from(git(repo, &["rev-parse", "--git-path", "index"])?);
        let real_index = if real_index.is_absolute() { real_index } else { repo.join(real_index) };
        if real_index.exists() {
            fs::copy(&real_index, &index).map_err(|e| e.to_string())?;
        }
        let excludes: Vec<String> = big_untracked(repo).iter().map(|rel| format!(":(exclude,literal){rel}")).collect();
        let mut args: Vec<&str> = vec!["add", "-A", "--", "."];
        args.extend(excludes.iter().map(String::as_str));
        git_with(repo, Some(&index), &args)?;
        git_with(repo, Some(&index), &["write-tree"])
    })();
    let _ = fs::remove_file(&index);
    result
}

fn list_refs(repo: &Path) -> Result<Vec<(String, String)>, String> {
    let raw = git(repo, &["for-each-ref", "--sort=-refname", "--format=%(refname)\t%(objectname)", REF_PREFIX])?;
    Ok(raw
        .lines()
        .filter_map(|l| l.split_once('\t').map(|(r, s)| (r.to_string(), s.to_string())))
        .collect())
}

/// ¿Es la foto de antes de un turno de este proyecto? (no la de "antes de restaurar" ni una
/// manual). Las de versiones anteriores no dicen de quién son: valen para todos.
fn is_turn_of(message: &str, scope: &str) -> bool {
    let owner = message.lines().find_map(|l| l.strip_prefix(SCOPE_KEY.trim_end()));
    message.starts_with(TURN_LABEL) && owner.is_none_or(|o| o.trim() == scope)
}

/// `scope`: carpeta del proyecto que saca la foto (queda anotada en el cuerpo del commit).
fn create(repo: &Path, label: &str, scope: &str) -> Result<Option<String>, String> {
    let tree = snapshot_tree(repo)?;
    // Si es igual a la última foto, no se guarda otra (40 preguntas seguidas no desalojan a las
    // que guardaste a mano). Salvo que empiece un turno y la última no sea de un turno de este
    // proyecto: sin esa marca, "Último turno" compararía contra una más vieja.
    if let Some((_, last)) = list_refs(repo)?.first() {
        let last_tree = git(repo, &["rev-parse", &format!("{last}^{{tree}}")])?;
        let marks_turn = || git(repo, &["log", "-1", "--format=%B", last]).is_ok_and(|m| is_turn_of(&m, scope));
        if last_tree == tree && (!label.starts_with(TURN_LABEL) || marks_turn()) {
            return Ok(None);
        }
    }
    let owner = format!("{SCOPE_KEY}{scope}");
    let mut args = vec!["commit-tree", tree.as_str(), "-m", label, "-m", &owner];
    let head = git(repo, &["rev-parse", "--verify", "-q", "HEAD"]).ok();
    if let Some(head) = head.as_deref() {
        args.extend(["-p", head]);
    }
    let sha = git(repo, &args)?;
    git(repo, &["update-ref", &format!("{REF_PREFIX}{}", now_ms()), &sha])?;
    for (stale, _) in list_refs(repo)?.into_iter().skip(KEEP) {
        let _ = git(repo, &["update-ref", "-d", &stale]);
    }
    Ok(Some(sha))
}

#[derive(Debug, Serialize)]
pub struct Checkpoint {
    pub sha: String,
    pub created_ms: u64,
    pub label: String,
    /// Archivos que cambiaron desde la foto hasta ahora.
    pub changed_files: usize,
}

/// `scope`: carpeta del proyecto relativa al repo (vacía = todo el repo). Varias
/// pestañas comparten el repo de monorepo: cada una ve y restaura solo lo suyo.
fn list(repo: &Path, scope: &str) -> Result<Vec<Checkpoint>, String> {
    let current = snapshot_tree(repo)?;
    list_refs(repo)?
        .into_iter()
        .map(|(refname, sha)| {
            let created_ms = refname.trim_start_matches(REF_PREFIX).parse().unwrap_or(0);
            let label = git(repo, &["log", "-1", "--format=%s", &sha]).unwrap_or_default();
            let names = git(repo, &["diff-tree", "-r", "--name-only", &sha, &current, "--", pathspec(scope)])
                .unwrap_or_default();
            let changed_files = names.lines().filter(|l| !l.is_empty()).count();
            Ok(Checkpoint { sha, created_ms, label, changed_files })
        })
        .collect()
}

#[derive(Debug, Serialize, PartialEq)]
pub struct TurnFile {
    pub path: String,
    pub rel: String,
    /// A, M, D, R…
    pub status: String,
    pub added: u64,
    pub removed: u64,
}

#[derive(Debug, Serialize)]
pub struct TurnDiff {
    pub sha: String,
    pub label: String,
    pub created_ms: u64,
    pub files: Vec<TurnFile>,
}

/// Qué cambió desde la última foto (la de antes del turno de Claude) hasta ahora.
fn turn(repo: &Path, scope: &str) -> Result<Option<TurnDiff>, String> {
    let turn_ref = list_refs(repo)?
        .into_iter()
        .find(|(_, sha)| git(repo, &["log", "-1", "--format=%B", sha]).is_ok_and(|m| is_turn_of(&m, scope)));
    let Some((refname, sha)) = turn_ref else { return Ok(None) };
    let files = tree_diff(repo, &sha, &snapshot_tree(repo)?, pathspec(scope))?;
    Ok(Some(TurnDiff {
        created_ms: refname.trim_start_matches(REF_PREFIX).parse().unwrap_or(0),
        label: git(repo, &["log", "-1", "--format=%s", &sha]).unwrap_or_default(),
        sha,
        files,
    }))
}

/// Archivos distintos entre dos versiones, con sus líneas.
fn tree_diff(repo: &Path, from: &str, to: &str, spec: &str) -> Result<Vec<TurnFile>, String> {
    let status = git(repo, &["diff-tree", "-r", "-z", "--name-status", "--no-renames", from, to, "--", spec])?;
    let numstat = git(repo, &["diff-tree", "-r", "-z", "--numstat", "--no-renames", from, to, "--", spec])?;
    // -z: "estado\0ruta\0" y "agregadas\tquitadas\truta\0".
    let mut counts = std::collections::HashMap::new();
    for rec in numstat.split('\0').filter(|r| !r.is_empty()) {
        let mut parts = rec.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        counts.insert(path.to_string(), (a.parse().unwrap_or(0), r.parse().unwrap_or(0)));
    }
    let fields: Vec<&str> = status.split('\0').filter(|f| !f.is_empty()).collect();
    Ok(fields
        .chunks(2)
        .filter_map(|pair| {
            let (st, rel) = (pair.first()?, pair.get(1)?);
            let (added, removed) = counts.get(*rel).copied().unwrap_or((0, 0));
            Some(TurnFile {
                path: repo.join(rel).to_string_lossy().into_owned(),
                rel: rel.to_string(),
                status: st.to_string(),
                added,
                removed,
            })
        })
        .collect())
}

/// Lo commiteado en un repo durante el turno.
#[derive(Debug, Serialize)]
pub struct Committed {
    pub root: String,
    /// Dónde estaba HEAD antes del primer commit del turno: contra eso se compara.
    pub base: String,
    pub files: Vec<TurnFile>,
}

/// Cuántos movimientos de HEAD se miran para encontrar los commits del turno.
const REFLOG_ENTRIES: &str = "-n200";
/// Movimientos de HEAD que son trabajo de acá. De un rebase, solo el commit donde se resolvió un
/// conflicto: los demás se copian tal cual.
const MADE_HERE: [&str; 4] = ["commit", "cherry-pick", "revert", "rebase (continue)"];
/// "2026-12-23T19:00:00": hasta los segundos, y así se compara como texto.
const ISO_SECONDS: usize = 19;

/// Commits hechos en este worktree desde `since` (ISO en UTC). Salen del reflog, que es propio de
/// cada worktree: lo que trajo un `git pull` o un cambio de rama no cuenta como hecho en el turno.
/// `keep` decide qué rutas (relativas al repo) interesan.
pub fn committed_since(repo: &Path, since: &str, keep: impl Fn(&str) -> bool) -> Result<Option<Committed>, String> {
    let since = since.get(..ISO_SECONDS).ok_or("hora del turno inválida")?;
    // Repo sin commits: no hay nada que mirar, y `git log` fallaría.
    if git(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_err() {
        return Ok(None);
    }
    let log = git(repo, &["log", "-g", REFLOG_ENTRIES, "--date=iso-strict-local", "--format=%H%x09%gd%x09%gs", "HEAD"])?;
    // Del más nuevo al más viejo: (commit, hora, qué pasó).
    let moves: Vec<(&str, &str, &str)> = log
        .lines()
        .filter_map(|l| {
            let mut parts = l.splitn(3, '\t');
            let (sha, at, what) = (parts.next()?, parts.next()?, parts.next()?);
            Some((sha, at.strip_prefix("HEAD@{")?.get(..ISO_SECONDS)?, what))
        })
        .collect();
    let made: Vec<usize> = (0..moves.len())
        .filter(|&i| moves[i].1 >= since && MADE_HERE.iter().any(|w| moves[i].2.starts_with(w)))
        .collect();
    let Some(&first) = made.last() else { return Ok(None) };
    let base = match moves.get(first + 1) {
        _ if moves[first].2.starts_with("commit (initial)") => crate::git::EMPTY_TREE.to_string(),
        // La posición anterior de HEAD y no el padre: con `--amend`, el padre traería de más.
        Some((sha, _, _)) => sha.to_string(),
        None => git(repo, &["rev-parse", "--verify", &format!("{}^", moves[first].0)])?,
    };
    let mut args = vec!["log", "--no-walk", "--name-only", "--no-renames", "-z", "--format="];
    args.extend(made.iter().map(|&i| moves[i].0));
    let mut names = git(repo, &args)?;
    // Un `--amend` que saca un archivo no lo nombra contra su padre: se mira contra el commit que reemplazó.
    for &i in made.iter().filter(|&&i| moves[i].2.starts_with("commit (amend)")) {
        let Some((replaced, _, _)) = moves.get(i + 1) else { continue };
        names.push('\0');
        names += &git(repo, &["diff-tree", "-r", "-z", "--name-only", "--no-renames", replaced, moves[i].0])?;
    }
    let touched: std::collections::HashSet<&str> = names.split('\0').map(str::trim).filter(|n| !n.is_empty()).collect();
    let mut files = tree_diff(repo, &base, "HEAD", ".")?;
    files.retain(|f| touched.contains(f.rel.as_str()) && keep(&f.rel));
    let root = repo.to_string_lossy().into_owned();
    Ok(Some(Committed { root, base, files }).filter(|c| !c.files.is_empty()))
}

/// Vuelve el working tree a la foto: restaura todo y borra los archivos que no
/// existían en ella (no ignorados). El index queda como estaba.
fn pathspec(scope: &str) -> &str {
    if scope.is_empty() { "." } else { scope }
}

fn restore(repo: &Path, sha: &str, scope: &str) -> Result<(), String> {
    let spec = pathspec(scope);
    // -z: rutas con acentos o espacios llegan tal cual (sin las comillas de core.quotePath).
    let in_snapshot: std::collections::HashSet<String> = git(repo, &["ls-tree", "-r", "-z", "--name-only", sha, "--", spec])?
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    // Red de seguridad: una foto vacía de todo el repo borraría todo.
    if in_snapshot.is_empty() && scope.is_empty() {
        return Err("ese checkpoint está vacío: no lo restauro para no borrar el repo".into());
    }
    let skipped: std::collections::HashSet<String> = big_untracked(repo).into_iter().collect();
    let now = git(repo, &["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", spec])?;
    for rel in now.split('\0').filter(|r| !r.is_empty() && !in_snapshot.contains(*r) && !skipped.contains(*r)) {
        let path = repo.join(rel);
        if path.is_file() {
            fs::remove_file(&path).map_err(|e| format!("no pude borrar {rel}: {e}"))?;
        }
    }
    // Si la carpeta no existía en la foto, no hay nada que restaurar (solo se borró lo nuevo).
    if !in_snapshot.is_empty() {
        git(repo, &["restore", &format!("--source={sha}"), "--worktree", "--", spec])?;
    }
    Ok(())
}

fn is_sha(value: &str) -> bool {
    value.len() == 40 && value.chars().all(|c| c.is_ascii_hexdigit())
}

#[tauri::command]
pub async fn checkpoint_create(
    roots: State<'_, Roots>,
    repo: String,
    project: String,
    label: String,
) -> Result<Option<String>, String> {
    let repo = roots.check_repo(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    blocking(move || create(&repo, &label, &scope)).await
}

/// Carpeta del proyecto relativa al repo ("" si el proyecto es el repo entero).
fn scope_of(roots: &Roots, repo: &Path, project: &str) -> Result<String, String> {
    roots.scope(repo, Some(project))
}

#[tauri::command]
pub async fn checkpoint_list(roots: State<'_, Roots>, repo: String, project: String) -> Result<Vec<Checkpoint>, String> {
    let repo = roots.check_repo(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    blocking(move || list(&repo, &scope)).await
}

#[tauri::command]
pub async fn checkpoint_turn(roots: State<'_, Roots>, repo: String, project: String) -> Result<Option<TurnDiff>, String> {
    let repo = roots.check_repo(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    blocking(move || turn(&repo, &scope)).await
}

#[tauri::command]
pub async fn checkpoint_restore(
    roots: State<'_, Roots>,
    repo: String,
    project: String,
    sha: String,
) -> Result<(), String> {
    let repo = roots.check_repo(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    if !is_sha(&sha) {
        return Err("checkpoint inválido".into());
    }
    blocking(move || {
        // Red de seguridad: antes de volver atrás, se guarda el estado actual.
        create(&repo, "Antes de restaurar un checkpoint", &scope)?;
        restore(&repo, &sha, &scope)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_and_restore_include_untracked_and_keep_index() {
        let repo = std::env::temp_dir().join(format!("jig-ckpt-{}", std::process::id()));
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]).unwrap();
        git(&repo, &["config", "user.email", "t@t"]).unwrap();
        git(&repo, &["config", "user.name", "t"]).unwrap();
        fs::write(repo.join("a.txt"), "uno").unwrap();
        git(&repo, &["add", "-A"]).unwrap();
        git(&repo, &["commit", "-q", "-m", "base"]).unwrap();

        fs::write(repo.join("a.txt"), "dos").unwrap();
        fs::write(repo.join("nuevo.txt"), "n").unwrap();
        let sha = create(&repo, "Antes del turno de Claude · 10:00", "").unwrap().unwrap();
        assert!(create(&repo, "sin cambios", "").unwrap().is_none(), "misma foto no se repite");
        // El index no se tocó: nuevo.txt sigue sin trackear.
        assert!(git(&repo, &["status", "--porcelain"]).unwrap().contains("?? nuevo.txt"));

        // Claude "rompe" cosas: modifica y crea otro archivo.
        fs::write(repo.join("a.txt"), "tres").unwrap();
        fs::write(repo.join("basura.txt"), "x").unwrap();
        fs::write(repo.join("migración.sql"), "x").unwrap();
        assert_eq!(list(&repo, "").unwrap()[0].changed_files, 3);
        // Restaurar solo una subcarpeta no toca lo de afuera.
        fs::create_dir_all(repo.join("otra")).unwrap();
        fs::write(repo.join("otra/trabajo.txt"), "de otra pestaña").unwrap();
        restore(&repo, &sha, "sub-inexistente").unwrap();
        assert!(repo.join("otra/trabajo.txt").exists(), "scope respeta lo de afuera");
        let t = turn(&repo, "").unwrap().unwrap();
        let mut rels: Vec<(&str, &str)> = t.files.iter().map(|f| (f.rel.as_str(), f.status.as_str())).collect();
        rels.sort();
        assert_eq!(rels, vec![("a.txt", "M"), ("basura.txt", "A"), ("migración.sql", "A"), ("otra/trabajo.txt", "A")]);
        restore(&repo, &sha, "").unwrap();
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "dos");
        assert!(repo.join("nuevo.txt").exists());
        assert!(!repo.join("basura.txt").exists());
        assert!(!repo.join("migración.sql").exists(), "rutas no ASCII también se limpian");
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn only_commits_made_here_during_the_turn_count() {
        let repo = std::env::temp_dir().join(format!("jig-turn-commits-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        // Con hora fija, para saber qué cae adentro del turno.
        let at = |minute: u8, args: &[&str]| {
            let date = format!("2026-01-01T10:{minute:02}:00Z");
            let mut cmd = crate::tools::git();
            cmd.arg("-C").arg(&repo).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args);
            let out = cmd.env("GIT_COMMITTER_DATE", &date).env("GIT_AUTHOR_DATE", &date).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        let commit = |minute: u8, file: &str, text: &str, extra: &[&str]| {
            fs::write(repo.join(file), text).unwrap();
            at(minute, &["add", "."]);
            at(minute, &[&["commit", "-qm", file], extra].concat());
        };
        let since = |minute: u8| {
            let found = committed_since(&repo, &format!("2026-01-01T10:{minute:02}:00.500Z"), |_| true).unwrap();
            found.map(|c| c.files.into_iter().map(|f| (f.rel, f.status, f.added)).collect::<Vec<_>>())
        };
        let file = |rel: &str, status: &str, added: u64| (rel.to_string(), status.to_string(), added);

        at(0, &["init", "-q", "-b", "main"]);
        assert!(since(0).is_none(), "sin commits");
        commit(1, "a.txt", "1\n", &[]);
        assert_eq!(since(0).unwrap(), [file("a.txt", "A", 1)], "el primer commit del repo");
        assert!(since(2).is_none(), "fue antes del turno");

        // Lo que hizo otro en su rama y llega con un merge no es de este turno.
        at(2, &["switch", "-qc", "otra"]);
        commit(3, "de-otro.txt", "x\n", &[]);
        at(4, &["switch", "-q", "main"]);
        at(6, &["merge", "-q", "--ff-only", "otra"]);
        assert!(since(5).is_none());

        // `--amend` sobre un commit de antes: solo lo que se agregó ahora.
        commit(7, "b.txt", "1\n2\n", &["--amend"]);
        assert_eq!(since(6).unwrap(), [file("b.txt", "A", 2)]);
        // Hecho y deshecho en el mismo turno: no quedó nada para mostrar.
        at(8, &["reset", "-q", "--hard", "HEAD@{1}"]);
        assert!(since(6).is_none());

        // Un `--amend` que saca un archivo: se ve borrado.
        fs::write(repo.join("d.txt"), "x\n").unwrap();
        commit(9, "c.txt", "x\n", &[]);
        at(11, &["rm", "-q", "d.txt"]);
        at(11, &["commit", "-qm", "c", "--amend"]);
        assert_eq!(since(10).unwrap(), [file("d.txt", "D", 0)]);

        // Lo que se escribe al resolver el conflicto de un rebase es de este turno.
        at(12, &["switch", "-qc", "tema"]);
        commit(12, "a.txt", "tema\n", &[]);
        at(13, &["switch", "-q", "main"]);
        commit(13, "a.txt", "main\n", &[]);
        at(14, &["switch", "-q", "tema"]);
        let mut rebase = crate::tools::git();
        rebase.arg("-C").arg(&repo).args(["-c", "user.name=t", "-c", "user.email=t@t", "rebase", "-q", "main"]);
        rebase.env("GIT_COMMITTER_DATE", "2026-01-01T10:14:00Z");
        assert!(!rebase.output().unwrap().status.success(), "tiene que haber conflicto");
        fs::write(repo.join("a.txt"), "los dos\n").unwrap();
        fs::write(repo.join("resuelto.txt"), "x\n").unwrap();
        at(16, &["add", "."]);
        at(16, &["-c", "core.editor=true", "rebase", "--continue"]);
        assert_eq!(since(15).unwrap(), [file("a.txt", "M", 1), file("resuelto.txt", "A", 1)]);
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn each_turn_starts_at_its_own_photo() {
        let repo = std::env::temp_dir().join(format!("jig-ckpt-turn-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        for dir in ["web", "api"] {
            fs::create_dir_all(repo.join(dir)).unwrap();
        }
        git(&repo, &["init", "-q"]).unwrap();
        git(&repo, &["config", "user.email", "t@t"]).unwrap();
        git(&repo, &["config", "user.name", "t"]).unwrap();
        let photo = |label: &str, scope: &str| {
            std::thread::sleep(std::time::Duration::from_millis(2)); // la ref lleva la hora en ms
            create(&repo, label, scope).unwrap()
        };
        let write = |rel: &str, text: &str| fs::write(repo.join(rel), text).unwrap();
        let changed = |scope: &str| turn(&repo, scope).unwrap().unwrap().files.len();

        write("web/a.txt", "1");
        photo("Antes del turno de Claude · 10:00", "web");
        write("web/a.txt", "2");
        // Una foto a mano y un turno nuevo sin tocar nada: el turno empieza acá, no en el de las 10.
        photo("Guardado a mano", "web");
        assert!(photo("Antes del turno de Claude · 10:05", "web").is_some());
        assert_eq!(changed("web"), 0);
        assert!(photo("Antes del turno de Claude · 10:05", "web").is_none(), "otra pregunta sin cambios no ocupa lugar");
        // Un turno en otro proyecto del repo no mueve el comienzo de este.
        write("web/a.txt", "3");
        photo("Antes del turno de Claude · 10:06", "api");
        assert_eq!((changed("web"), changed("api")), (1, 0));
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn big_untracked_files_stay_out_and_survive_restore() {
        let repo = std::env::temp_dir().join(format!("jig-ckpt-big-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]).unwrap();
        git(&repo, &["config", "user.email", "t@t"]).unwrap();
        git(&repo, &["config", "user.name", "t"]).unwrap();
        fs::write(repo.join("a.txt"), "uno").unwrap();
        git(&repo, &["add", "-A"]).unwrap();
        git(&repo, &["commit", "-q", "-m", "base"]).unwrap();
        fs::write(repo.join("a.txt"), "dos").unwrap();
        let sha = create(&repo, "turno", "").unwrap().unwrap();
        // Aparece un dump enorme después de la foto: no entra y restaurar no lo borra.
        let big = vec![b'x'; (MAX_UNTRACKED_BYTES + 1024) as usize];
        fs::write(repo.join("dump.sql"), &big).unwrap();
        let tree = snapshot_tree(&repo).unwrap();
        let listed = git(&repo, &["ls-tree", "-r", "--name-only", &tree]).unwrap();
        assert!(!listed.contains("dump.sql"), "el gigante no entra en la foto");
        restore(&repo, &sha, "").unwrap();
        assert!(repo.join("dump.sql").exists(), "restaurar no borra lo que no se fotografió");
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "dos");
        fs::remove_dir_all(&repo).unwrap();
    }
}
