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
use crate::git_ops::{COMMIT_TIMEOUT, git_cmd, run as git_run};
use crate::harness::{HarnessRun, HarnessState, RunSpec, create_run, diff_stat, find};
use crate::roots::Roots;

const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
/// Un merge puede correr hooks y reescribir muchos archivos: más margen, así no queda a medias.
const MERGE_TIMEOUT: Duration = Duration::from_secs(120);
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
    // starts_with compara componentes y no resuelve `..`: una ruta con `..` se rechaza entera.
    let has_parent_dir = Path::new(worktree).components().any(|c| matches!(c, std::path::Component::ParentDir));
    let is_jig_branch = branch.starts_with("jig/") && crate::git_ops::is_valid_branch(branch);
    // El revisor corre en `cwd`: tiene que estar dentro del mismo worktree.
    let is_cwd_inside = Path::new(&run.cwd).starts_with(worktree);
    if has_parent_dir || !Path::new(worktree).starts_with(home.join(".jig-worktrees")) || !is_jig_branch || !is_cwd_inside {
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

/// Lo que `prepare_worktree` puso para trabajar y nunca va en un commit: `.env*` (secretos),
/// `node_modules` (un symlink a tu carpeta) y lo listado en `.worktreeinclude`. También
/// cualquier symlink: apunta a tu disco y rompe la rama para los demás.
fn is_local_only(worktree: &Path, rel: &str, include: &[String]) -> bool {
    // APFS no distingue mayúsculas: `.ENV` es el mismo archivo para las herramientas.
    let name = rel.rsplit('/').next().unwrap_or(rel).to_ascii_lowercase();
    // Las plantillas sí se comparten: no llevan secretos.
    let is_template = [".example", ".sample", ".template", ".dist"].iter().any(|end| name.ends_with(end));
    let is_env = name == ".env" || name == ".envrc" || (name.starts_with(".env.") && !is_template);
    let is_symlink = std::fs::symlink_metadata(worktree.join(rel)).is_ok_and(|m| m.file_type().is_symlink());
    is_env || name == "node_modules" || is_symlink || include.iter().any(|i| i == rel)
}

/// `git add -A` + commit en el worktree, sin lo que es solo local (ver `is_local_only`).
/// `.worktreeinclude` se lee de tu repo (`repo`), no del worktree que el agente puede editar.
/// `false` si no había nada que commitear.
pub fn commit_all(worktree: &Path, repo: &Path, title: &str, body: &str) -> Result<bool, String> {
    git_run(git_cmd(worktree, &["add", "-A"]), None, LOCAL_TIMEOUT)?;
    let include: Vec<String> = std::fs::read_to_string(repo.join(".worktreeinclude"))
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(str::to_string)
        .collect();
    let staged = git_run(git_cmd(worktree, &["diff", "--cached", "--name-only", "-z"]), None, LOCAL_TIMEOUT)?;
    // Lo que ya está versionado (un `.env.test` del repo) es del proyecto: si el agente lo cambió,
    // va en el commit. Antes se salteaba sin decirlo y se perdía al descartar la tarea.
    let tracked = git_run(git_cmd(worktree, &["ls-tree", "-r", "--name-only", "-z", "HEAD"]), None, LOCAL_TIMEOUT).unwrap_or_default();
    let tracked: std::collections::HashSet<&str> = tracked.split('\0').collect();
    let local_only: Vec<&str> = staged
        .split('\0')
        .filter(|f| !f.is_empty() && !tracked.contains(f) && is_local_only(worktree, f, &include))
        .collect();
    if !local_only.is_empty() {
        // Literales: un nombre como `src*` o `:x` no es un patrón.
        let mut args = vec!["--literal-pathspecs", "reset", "-q", "--"];
        args.extend(local_only.iter().copied());
        git_run(git_cmd(worktree, &args), None, LOCAL_TIMEOUT)?;
    }
    let staged = git_run(git_cmd(worktree, &["diff", "--cached", "--name-only"]), None, LOCAL_TIMEOUT)?;
    if staged.trim().is_empty() {
        return Ok(false);
    }
    // Con los hooks del repo, igual que el commit de Cambios (git_ops::git_commit).
    let mut args = vec!["commit", "-m", title];
    if !body.is_empty() {
        args.extend(["-m", body]);
    }
    git_run(git_cmd(worktree, &args), None, COMMIT_TIMEOUT)?;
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
    if let Err(e) = git_run(git_cmd(repo, &["merge", "--no-ff", "-m", &message, branch]), None, MERGE_TIMEOUT) {
        if let Err(abort) = git_run(git_cmd(repo, &["merge", "--abort"]), None, LOCAL_TIMEOUT) {
            return Err(format!(
                "el merge falló y no pude deshacerlo: revisá {base} con git status ({}). Error del merge: {}",
                abort.trim(),
                e.trim()
            ));
        }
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

/// Tareas con un commit/merge/PR o un «Seguir» arrancando: una acción por tarea (el agente
/// escribiría en el worktree mientras se commitea).
static SHIPPING: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Marca la tarea mientras vive; al soltarse (también por error) la libera.
pub(crate) struct ShipLock(String);

impl ShipLock {
    pub(crate) fn take(id: &str) -> Result<Self, String> {
        let mut shipping = SHIPPING.lock().map_err(|e| e.to_string())?;
        if shipping.iter().any(|x| x == id) {
            return Err("esa tarea ya tiene otra acción en curso (commit, merge, PR o «Seguir»): esperá a que termine".into());
        }
        shipping.push(id.to_string());
        Ok(Self(id.to_string()))
    }
}

impl Drop for ShipLock {
    fn drop(&mut self) {
        if let Ok(mut shipping) = SHIPPING.lock() {
            shipping.retain(|x| x != &self.0);
        }
    }
}

/// Estado del PR de la tarea según GitHub: OPEN, MERGED o CLOSED; `None` si no hay PR o `gh`.
#[tauri::command]
pub async fn harness_pr_state(state: State<'_, HarnessState>, id: String) -> Result<Option<String>, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let run = find(&state, &id)?;
        let Some(url) = run.pr_url.filter(|u| u.starts_with("https://")) else { return Ok(None) };
        let Some(gh) = crate::github::find_gh() else { return Ok(None) };
        let mut cmd = Command::new(gh);
        cmd.args(["pr", "view", &url, "--json", "state", "-q", ".state"]);
        let out = crate::tools::run_full(cmd, None, NETWORK_TIMEOUT)?;
        let pr_state = out.stdout.trim().to_string();
        Ok((out.ok && matches!(pr_state.as_str(), "OPEN" | "MERGED" | "CLOSED")).then_some(pr_state))
    })
    .await
}

pub fn pr_create_args(branch: &str, title: &str, body: &str) -> Vec<String> {
    let body = if body.is_empty() { "Abierto desde el harness de Jig.".to_string() } else { body.to_string() };
    ["pr", "create", "--head", branch, "--title", title, "--body", &body].iter().map(|s| s.to_string()).collect()
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "sin home".to_string())
}

/// Pedido del revisor. Los hallazgos van en `risks` con prioridad, así la UI los lista para elegir.
const REVIEW_PROMPT: &str = "Revisá los cambios de esta rama contra su base (git log, git diff HEAD y los cambios sin commitear). \
Buscá bugs reales, casos borde, problemas de seguridad, tests que faltan y código que sobra. \
En `risks` poné UN hallazgo por elemento con este formato exacto: \
`P1 archivo:línea — qué falla y en qué escenario — corrección mínima` (P1 rompe algo, P2 importante, P3 menor). \
No inventes hallazgos para llenar: si no encontrás nada, dejá `risks` vacío. En `summary`, un párrafo con el veredicto.";
/// Tope del revisor: barato, solo lee.
const REVIEW_BUDGET_USD: f64 = 1.0;
const REVIEW_MAX_TURNS: u32 = 30;

/// Lanza un agente revisor de solo lectura sobre el worktree de la tarea (Raycast Agents trae
/// uno antes del merge). Sus hallazgos se eligen después y vuelven a la tarea con «Seguir».
#[tauri::command]
pub async fn harness_review(state: State<'_, HarnessState>, id: String) -> Result<HarnessRun, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let run = find(&state, &id)?;
        let (worktree, _) = jig_branch(&run, &home()?)?;
        let spec = RunSpec {
            title: format!("Revisión: {}", run.title).chars().take(80).collect(),
            prompt: REVIEW_PROMPT.into(),
            project_name: run.project_name.clone(),
            project_path: run.cwd.clone(),
            repo_root: worktree.to_string_lossy().into_owned(),
            model: run.model.clone(),
            mode: "plan".into(),
            budget_usd: REVIEW_BUDGET_USD,
            max_turns: REVIEW_MAX_TURNS,
            use_user_settings: false,
        };
        // La ruta sale de la tarea guardada y ya pasó por `jig_branch` (no de la UI): no va por Roots.
        let review = create_run(&state, Path::new(&run.cwd), &worktree, spec, REVIEW_PROMPT.into())?;
        let review_id = review.id.clone();
        state.update(&review_id, |r| r.review_of = Some(id.clone()));
        state.save();
        find(&state, &review_id)
    })
    .await
}

/// Commitea lo que dejó el agente en su rama. Devuelve si hubo algo para commitear.
#[tauri::command]
pub async fn harness_commit(state: State<'_, HarnessState>, id: String) -> Result<bool, String> {
    let state = Arc::clone(&state);
    blocking(move || {
        let _lock = ShipLock::take(&id)?;
        let run = find(&state, &id)?;
        let (worktree, _) = jig_branch(&run, &home()?)?;
        let (title, body) = commit_message(&run);
        let committed = commit_all(&worktree, Path::new(&run.repo_root), &title, &body)?;
        state.update(&id, |r| r.diff_stat = diff_stat(Path::new(&r.cwd)));
        state.save();
        Ok(committed)
    })
    .await
}

/// Commitea (si hace falta) y mergea la rama de la tarea en tu rama actual; la tarea queda «Lista».
#[tauri::command]
pub async fn harness_merge(state: State<'_, HarnessState>, roots: State<'_, Roots>, id: String) -> Result<String, String> {
    let state = Arc::clone(&state);
    let run = find(&state, &id)?;
    // Mergear escribe en TU repo: tiene que seguir siendo uno de tus proyectos (harness.json podría estar tocado).
    let repo = roots.check_repo(&run.repo_root)?;
    blocking(move || {
        let _lock = ShipLock::take(&id)?;
        let (worktree, branch) = jig_branch(&find(&state, &id)?, &home()?)?;
        let (title, body) = commit_message(&run);
        commit_all(&worktree, Path::new(&run.repo_root), &title, &body)?;
        let base = merge_into_current(&repo, &branch)?;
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
        let _lock = ShipLock::take(&id)?;
        let run = find(&state, &id)?;
        let (worktree, branch) = jig_branch(&run, &home()?)?;
        let (title, body) = commit_message(&run);
        commit_all(&worktree, Path::new(&run.repo_root), &title, &body)?;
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
        assert!(!commit_all(&dir, &dir, "nada", "").unwrap(), "sin cambios no commitea");
        fs::write(dir.join("b.txt"), "nuevo\n").unwrap();
        assert!(commit_all(&dir, &dir, "Agregar b", "Resumen del agente").unwrap());
        let log = git(&dir, &["log", "-1", "--format=%s%n%b"]);
        assert!(log.starts_with("Agregar b"));
        assert!(log.contains("Resumen del agente"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn ship_lock_is_one_per_task_and_released_on_drop() {
        let lock = ShipLock::take("t-lock").unwrap();
        assert!(ShipLock::take("t-lock").is_err());
        drop(lock);
        assert!(ShipLock::take("t-lock").is_ok());
    }

    #[test]
    fn commit_all_never_commits_env_or_symlinks() {
        let dir = repo();
        // .gitignore con `node_modules/` (barra final): no cubre un symlink.
        fs::write(dir.join(".gitignore"), "node_modules/\n").unwrap();
        commit_all(&dir, &dir, "ignore", "").unwrap();
        std::os::unix::fs::symlink("/tmp", dir.join("node_modules")).unwrap();
        fs::write(dir.join(".env"), "SECRET=1\n").unwrap();
        fs::write(dir.join(".env.local"), "SECRET=2\n").unwrap();
        fs::write(dir.join(".env.example"), "SECRET=\n").unwrap();
        fs::write(dir.join("ok.txt"), "sí\n").unwrap();
        assert!(commit_all(&dir, &dir, "Cambios", "").unwrap());
        let files = git(&dir, &["show", "--name-only", "--format=", "HEAD"]);
        assert!(files.contains("ok.txt") && files.contains(".env.example"), "{files}");
        assert!(!files.contains("node_modules") && !files.lines().any(|f| f == ".env" || f == ".env.local"), "{files}");

        // Solo cosas locales: no hay commit.
        fs::write(dir.join(".env"), "SECRET=3\n").unwrap();
        assert!(!commit_all(&dir, &dir, "nada", "").unwrap());

        // Un env que ya estaba versionado es parte del proyecto: su cambio no se pierde.
        fs::write(dir.join(".env.test"), "URL=a\n").unwrap();
        git(&dir, &["add", "-f", ".env.test"]);
        git(&dir, &["commit", "-q", "-m", "env de tests"]);
        fs::write(dir.join(".env.test"), "URL=b\n").unwrap();
        assert!(commit_all(&dir, &dir, "Cambia la URL de tests", "").unwrap());
        assert_eq!(git(&dir, &["show", "--name-only", "--format=", "HEAD"]).trim(), ".env.test");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn merge_requires_clean_repo_and_merges_branch() {
        let dir = repo();
        git(&dir, &["branch", "jig/x"]);
        let wt = dir.with_extension("wt");
        git(&dir, &["worktree", "add", "-q", wt.to_str().unwrap(), "jig/x"]);
        fs::write(wt.join("c.txt"), "del agente\n").unwrap();
        commit_all(&wt, &wt, "Cambio del agente", "").unwrap();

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
        commit_all(&wt, &wt, "Agente", "").unwrap();
        fs::write(dir.join("a.txt"), "mío\n").unwrap();
        commit_all(&dir, &dir, "Mío", "").unwrap();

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
        run.worktree = Some("/h/.jig-worktrees/../code/x".into());
        assert!(jig_branch(&run, home).is_err(), "con .. no");
        run.worktree = Some("/h/.jig-worktrees/api/jig-x".into());
        run.branch = Some("jig/x:main".into());
        assert!(jig_branch(&run, home).is_err(), "refspec no");
        run.branch = Some("jig/x".into());
        let cwd = std::mem::replace(&mut run.cwd, "/h/code/api".into());
        assert!(jig_branch(&run, home).is_err(), "cwd fuera del worktree no");
        run.cwd = cwd;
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
