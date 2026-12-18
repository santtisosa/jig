//! Cierre de una tarea del harness en «Para revisar» (como Raycast Agents):
//! commitear lo que dejó el agente, mergear su rama o abrir un PR.
//!
//! El agente trabaja sin commitear (ver `EDIT_RULES`): acá lo hace Jig, a pedido tuyo.
//! Solo se toca lo que creó el harness: un worktree bajo `~/.jig-worktrees` y una rama `jig/…`.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use tauri::State;

use crate::git::blocking;
use crate::git_ops::{git_cmd, run as git_run};
use crate::harness::{HarnessRun, HarnessState, diff_stat, find};

const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
/// Push y `gh pr create` van por la red.
const NETWORK_TIMEOUT: Duration = Duration::from_secs(90);
/// El resumen del agente va en el cuerpo del commit: acotado.
const MAX_BODY_CHARS: usize = 2_000;

/// Worktree y rama de la tarea, solo si son del harness (nunca otra carpeta ni otra rama).
fn jig_branch(run: &HarnessRun, home: &Path) -> Result<(PathBuf, String), String> {
    if run.status == "running" || run.status == "queued" {
        return Err("primero esperá a que termine (o detenela)".into());
    }
    let (Some(worktree), Some(branch)) = (&run.worktree, &run.branch) else {
        return Err("esta tarea solo leyó: no tiene rama para commitear".into());
    };
    if !Path::new(worktree).starts_with(home.join(".jig-worktrees")) || !branch.starts_with("jig/") {
        return Err("esa tarea no tiene un worktree de Jig: no lo toco".into());
    }
    Ok((PathBuf::from(worktree), branch.clone()))
}

/// Título del commit/PR: el de la tarea. Cuerpo: el resumen del cierre (o el texto final).
pub fn commit_message(run: &HarnessRun) -> (String, String) {
    let title = run.title.lines().next().unwrap_or("Cambios del harness").trim().to_string();
    let body = run
        .closing
        .as_ref()
        .map(|c| c.summary.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| run.summary.clone())
        .unwrap_or_default();
    let body: String = body.trim().chars().take(MAX_BODY_CHARS).collect();
    (if title.is_empty() { "Cambios del harness".into() } else { title }, body)
}

/// `git add -A` + commit en el worktree. `false` si no había nada que commitear.
pub fn commit_all(worktree: &Path, title: &str, body: &str) -> Result<bool, String> {
    git_run(git_cmd(worktree, &["add", "-A"]), None, LOCAL_TIMEOUT)?;
    let staged = git_run(git_cmd(worktree, &["diff", "--cached", "--name-only"]), None, LOCAL_TIMEOUT)?;
    if staged.trim().is_empty() {
        return Ok(false);
    }
    // Con los hooks del repo, igual que el commit de Cambios (git_ops::git_commit).
    let mut args = vec!["commit", "-m", title];
    if !body.is_empty() {
        args.extend(["-m", body]);
    }
    git_run(git_cmd(worktree, &args), None, LOCAL_TIMEOUT)?;
    Ok(true)
}

/// Mergea `branch` en la rama donde está parado `repo` (la tuya). Solo con el repo limpio;
/// con conflictos se aborta y queda como estaba. Devuelve el nombre de la rama destino.
pub fn merge_into_current(repo: &Path, branch: &str) -> Result<String, String> {
    let base = git_run(git_cmd(repo, &["rev-parse", "--abbrev-ref", "HEAD"]), None, LOCAL_TIMEOUT)?.trim().to_string();
    if base == "HEAD" {
        return Err("tu repo está en un commit suelto (detached HEAD): pasate a una rama antes de mergear".into());
    }
    if base == branch {
        return Err("tu repo ya está en la rama de la tarea".into());
    }
    let dirty = git_run(git_cmd(repo, &["status", "--porcelain", "--untracked-files=no"]), None, LOCAL_TIMEOUT)?;
    if !dirty.trim().is_empty() {
        return Err(format!("tenés cambios sin commitear en {base}: commitealos o guardalos antes de mergear"));
    }
    let message = format!("Merge {branch} (harness de Jig)");
    if let Err(e) = git_run(git_cmd(repo, &["merge", "--no-ff", "-m", &message, branch]), None, LOCAL_TIMEOUT) {
        let _ = git_run(git_cmd(repo, &["merge", "--abort"]), None, LOCAL_TIMEOUT);
        return Err(format!("no se pudo mergear sin conflictos, quedó todo como estaba: {}", e.trim()));
    }
    Ok(base)
}

/// Sube la rama y abre el PR con `gh`. Devuelve la URL del PR.
fn open_pr(worktree: &Path, branch: &str, title: &str, body: &str) -> Result<String, String> {
    git_run(git_cmd(worktree, &["push", "-u", "origin", branch]), None, NETWORK_TIMEOUT)?;
    let gh = crate::github::find_gh().ok_or("no encuentro gh: instalalo (brew install gh) para abrir PRs")?;
    let mut cmd = Command::new(gh);
    cmd.current_dir(worktree).args(pr_create_args(branch, title, body));
    let out = crate::tools::run_full(cmd, None, NETWORK_TIMEOUT)?;
    if !out.ok {
        return Err(format!("gh no pudo abrir el PR: {}", out.stderr.trim()));
    }
    // gh imprime la URL del PR en la última línea.
    out.stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| l.starts_with("https://"))
        .map(str::to_string)
        .ok_or_else(|| "gh no devolvió la URL del PR".into())
}

pub fn pr_create_args(branch: &str, title: &str, body: &str) -> Vec<String> {
    let body = if body.is_empty() { "Abierto desde el harness de Jig.".to_string() } else { body.to_string() };
    ["pr", "create", "--head", branch, "--title", title, "--body", &body].iter().map(|s| s.to_string()).collect()
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "sin home".to_string())
}

/// Commitea lo que dejó el agente en su rama. Devuelve si hubo algo para commitear.
#[tauri::command]
pub async fn harness_commit(state: State<'_, HarnessState>, id: String) -> Result<bool, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let run = find(&state, &id)?;
        let (worktree, _) = jig_branch(&run, &home()?)?;
        let (title, body) = commit_message(&run);
        let committed = commit_all(&worktree, &title, &body)?;
        state.update(&id, |r| r.diff_stat = diff_stat(Path::new(&r.cwd)));
        state.save();
        Ok(committed)
    })
    .await
}

/// Commitea (si hace falta) y mergea la rama de la tarea en tu rama actual; la tarea queda «Lista».
#[tauri::command]
pub async fn harness_merge(state: State<'_, HarnessState>, id: String) -> Result<String, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let run = find(&state, &id)?;
        let (worktree, branch) = jig_branch(&run, &home()?)?;
        let (title, body) = commit_message(&run);
        commit_all(&worktree, &title, &body)?;
        let base = merge_into_current(Path::new(&run.repo_root), &branch)?;
        state.update(&id, |r| r.status = "done".into());
        state.save();
        Ok(base)
    })
    .await
}

/// Commitea (si hace falta), sube la rama y abre un PR. Devuelve la URL.
#[tauri::command]
pub async fn harness_open_pr(state: State<'_, HarnessState>, id: String) -> Result<String, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let run = find(&state, &id)?;
        let (worktree, branch) = jig_branch(&run, &home()?)?;
        let (title, body) = commit_message(&run);
        commit_all(&worktree, &title, &body)?;
        let url = open_pr(&worktree, &branch, &title, &body)?;
        state.update(&id, |r| r.pr_url = Some(url.clone()));
        state.save();
        Ok(url)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git(dir: &Path, args: &[&str]) -> String {
        git_run(git_cmd(dir, args), None, LOCAL_TIMEOUT).unwrap()
    }

    /// Repo descartable con un commit en `main`.
    fn repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jig-ship-{}-{}", std::process::id(), rand_suffix()));
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]);
        git(&dir, &["config", "user.email", "test@example.com"]);
        git(&dir, &["config", "user.name", "Test"]);
        fs::write(dir.join("a.txt"), "uno\n").unwrap();
        git(&dir, &["add", "-A"]);
        git(&dir, &["commit", "-q", "-m", "inicio"]);
        dir
    }

    /// Los tests corren en paralelo y el reloj no alcanza para separarlos: contador propio.
    fn rand_suffix() -> usize {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    #[test]
    fn commit_all_commits_changes_and_skips_when_clean() {
        let dir = repo();
        assert!(!commit_all(&dir, "nada", "").unwrap(), "sin cambios no commitea");
        fs::write(dir.join("b.txt"), "nuevo\n").unwrap();
        assert!(commit_all(&dir, "Agregar b", "Resumen del agente").unwrap());
        let log = git(&dir, &["log", "-1", "--format=%s%n%b"]);
        assert!(log.starts_with("Agregar b"));
        assert!(log.contains("Resumen del agente"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn merge_requires_clean_repo_and_merges_branch() {
        let dir = repo();
        git(&dir, &["branch", "jig/x"]);
        let wt = dir.with_extension("wt");
        git(&dir, &["worktree", "add", "-q", wt.to_str().unwrap(), "jig/x"]);
        fs::write(wt.join("c.txt"), "del agente\n").unwrap();
        commit_all(&wt, "Cambio del agente", "").unwrap();

        fs::write(dir.join("a.txt"), "sucio\n").unwrap();
        let err = merge_into_current(&dir, "jig/x").unwrap_err();
        assert!(err.contains("sin commitear"), "{err}");
        git(&dir, &["checkout", "--", "a.txt"]);

        assert_eq!(merge_into_current(&dir, "jig/x").unwrap(), "main");
        assert!(dir.join("c.txt").exists(), "el cambio llegó a main");
        fs::remove_dir_all(&wt).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn merge_with_conflict_aborts_and_leaves_repo_clean() {
        let dir = repo();
        git(&dir, &["branch", "jig/y"]);
        let wt = dir.with_extension("wt");
        git(&dir, &["worktree", "add", "-q", wt.to_str().unwrap(), "jig/y"]);
        fs::write(wt.join("a.txt"), "del agente\n").unwrap();
        commit_all(&wt, "Agente", "").unwrap();
        fs::write(dir.join("a.txt"), "mío\n").unwrap();
        commit_all(&dir, "Mío", "").unwrap();

        let err = merge_into_current(&dir, "jig/y").unwrap_err();
        assert!(err.contains("quedó todo como estaba"), "{err}");
        assert!(git(&dir, &["status", "--porcelain"]).trim().is_empty(), "merge abortado");
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "mío\n");
        fs::remove_dir_all(&wt).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_touches_jig_worktrees() {
        let home = Path::new("/h");
        let mut run = crate::harness::tests::sample();
        run.status = "review".into();
        run.worktree = Some("/h/.jig-worktrees/api/jig-x".into());
        run.branch = Some("jig/x".into());
        assert!(jig_branch(&run, home).is_ok());
        run.branch = Some("main".into());
        assert!(jig_branch(&run, home).is_err(), "otra rama no");
        run.branch = Some("jig/x".into());
        run.worktree = Some("/h/code/api".into());
        assert!(jig_branch(&run, home).is_err(), "otra carpeta no");
        run.worktree = Some("/h/.jig-worktrees/api/jig-x".into());
        run.status = "running".into();
        assert!(jig_branch(&run, home).is_err(), "corriendo no");
    }

    #[test]
    fn pr_args_never_go_through_a_shell() {
        let args = pr_create_args("jig/x", "Título; rm -rf /", "");
        assert_eq!(args[..5], ["pr", "create", "--head", "jig/x", "--title"]);
        assert_eq!(args[5], "Título; rm -rf /", "el título va como un solo argumento");
        assert_eq!(args[7], "Abierto desde el harness de Jig.");
    }
}
