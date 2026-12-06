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
/// Se guardan los últimos N por repo; los más viejos se borran solos.
const KEEP: usize = 40;

fn git_with(repo: &Path, index: Option<&Path>, args: &[&str]) -> Result<String, String> {
    let mut cmd = crate::tools::git();
    cmd.arg("-C").arg(repo).args(args).env("GIT_TERMINAL_PROMPT", "0");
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

fn create(repo: &Path, label: &str) -> Result<Option<String>, String> {
    let tree = snapshot_tree(repo)?;
    // Si es igual a la última foto, no se guarda otra.
    if let Some((_, last)) = list_refs(repo)?.first() {
        let last_tree = git(repo, &["rev-parse", &format!("{last}^{{tree}}")])?;
        if last_tree == tree {
            return Ok(None);
        }
    }
    let mut args = vec!["commit-tree", tree.as_str(), "-m", label];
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
/// pestañas comparten el repo de customERP: cada una ve y restaura solo lo suyo.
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
    // La foto de antes del turno (no la de "antes de restaurar" ni una manual).
    let turn_ref = list_refs(repo)?
        .into_iter()
        .find(|(_, sha)| git(repo, &["log", "-1", "--format=%s", sha]).is_ok_and(|l| l.starts_with(TURN_LABEL)));
    let Some((refname, sha)) = turn_ref else { return Ok(None) };
    let current = snapshot_tree(repo)?;
    let spec = pathspec(scope);
    let status = git(repo, &["diff-tree", "-r", "-z", "--name-status", "--no-renames", &sha, &current, "--", spec])?;
    let numstat = git(repo, &["diff-tree", "-r", "-z", "--numstat", "--no-renames", &sha, &current, "--", spec])?;
    // -z: "estado\0ruta\0" y "agregadas\tquitadas\truta\0".
    let mut counts = std::collections::HashMap::new();
    for rec in numstat.split('\0').filter(|r| !r.is_empty()) {
        let mut parts = rec.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        counts.insert(path.to_string(), (a.parse().unwrap_or(0), r.parse().unwrap_or(0)));
    }
    let fields: Vec<&str> = status.split('\0').filter(|f| !f.is_empty()).collect();
    let files = fields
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
        .collect();
    Ok(Some(TurnDiff {
        created_ms: refname.trim_start_matches(REF_PREFIX).parse().unwrap_or(0),
        label: git(repo, &["log", "-1", "--format=%s", &sha]).unwrap_or_default(),
        sha,
        files,
    }))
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
pub async fn checkpoint_create(roots: State<'_, Roots>, repo: String, label: String) -> Result<Option<String>, String> {
    let repo = roots.check(&repo)?;
    blocking(move || create(&repo, &label)).await
}

/// Carpeta del proyecto relativa al repo ("" si el proyecto es el repo entero).
fn scope_of(roots: &Roots, repo: &Path, project: &str) -> Result<String, String> {
    let project = roots.check(project)?;
    Ok(project.strip_prefix(repo).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default())
}

#[tauri::command]
pub async fn checkpoint_list(roots: State<'_, Roots>, repo: String, project: String) -> Result<Vec<Checkpoint>, String> {
    let repo = roots.check(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    blocking(move || list(&repo, &scope)).await
}

#[tauri::command]
pub async fn checkpoint_turn(roots: State<'_, Roots>, repo: String, project: String) -> Result<Option<TurnDiff>, String> {
    let repo = roots.check(&repo)?;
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
    let repo = roots.check(&repo)?;
    let scope = scope_of(&roots, &repo, &project)?;
    if !is_sha(&sha) {
        return Err("checkpoint inválido".into());
    }
    blocking(move || {
        // Red de seguridad: antes de volver atrás, se guarda el estado actual.
        create(&repo, "Antes de restaurar un checkpoint")?;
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
        let sha = create(&repo, "Antes del turno de Claude · 10:00").unwrap().unwrap();
        assert!(create(&repo, "sin cambios").unwrap().is_none(), "misma foto no se repite");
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
        let sha = create(&repo, "turno").unwrap().unwrap();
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
