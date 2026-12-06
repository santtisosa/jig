//! Operaciones de git desde la UI (panel Cambios, selector de rama, historial).
//! Siempre el CLI con argumentos separados (nunca un shell), rutas validadas
//! contra las raíces y con tope de tiempo: push/pull nunca cuelgan la app.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;

const NETWORK_TIMEOUT: Duration = Duration::from_secs(90);
/// Los hooks de pre-commit (lint, tests) pueden tardar: tope amplio para no cortarlos.
const COMMIT_TIMEOUT: Duration = Duration::from_secs(600);
const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
const AI_TIMEOUT: Duration = Duration::from_secs(60);
/// El diff que se le pasa a Claude para el mensaje de commit (los gigantes se cortan).
const MAX_DIFF_CHARS: usize = 60_000;
const POLL: Duration = Duration::from_millis(50);

/// Corre un comando con stdin opcional y tope de tiempo; devuelve stdout o el stderr como error.
fn run(mut cmd: Command, stdin: Option<&str>, timeout: Duration) -> Result<String, String> {
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Sin prompts interactivos: si git necesita credenciales que no tiene, falla en vez de colgar.
        .env("GIT_TERMINAL_PROMPT", "0");
    // Grupo de procesos propio: si hay que cortar, se cortan también los hooks hijos.
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| format!("no pude ejecutar: {e}"))?;
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        pipe.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    // stdout/stderr se leen en hilos: si el proceso escribe mucho no se traba.
    let mut out_pipe = child.stdout.take().ok_or("sin stdout")?;
    let mut err_pipe = child.stderr.take().ok_or("sin stderr")?;
    let out_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = out_pipe.read_to_string(&mut buf);
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = err_pipe.read_to_string(&mut buf);
        buf
    });
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if started.elapsed() > timeout {
            // SIGTERM al grupo (git + hooks) para que puedan limpiar (ej. index.lock).
            let _ = Command::new("kill").args(["-TERM", &format!("-{}", child.id())]).status();
            std::thread::sleep(Duration::from_millis(500));
            let _ = child.kill();
            return Err(format!(
                "tardó más de {} s y lo corté. Si git quedó trabado, puede haber quedado un .git/index.lock",
                timeout.as_secs()
            ));
        }
        std::thread::sleep(POLL);
    };
    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    if status.success() {
        Ok(stdout)
    } else {
        let message = if stderr.trim().is_empty() { stdout } else { stderr };
        Err(message.trim().to_string())
    }
}

fn git_cmd(repo: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(repo).args(args);
    cmd
}

/// Valida repo y archivos, y devuelve las rutas de los archivos relativas al repo.
fn rel_paths(roots: &Roots, repo: &Path, files: &[String]) -> Result<Vec<String>, String> {
    files
        .iter()
        .map(|f| {
            let path = roots.check(f)?;
            path.strip_prefix(repo)
                .map(|rel| rel.to_string_lossy().into_owned())
                .map_err(|_| format!("{f} no está dentro del repo"))
        })
        .collect()
}

fn with_paths<'a>(base: &[&'a str], rels: &'a [String]) -> Vec<&'a str> {
    let mut args = base.to_vec();
    args.push("--");
    args.extend(rels.iter().map(String::as_str));
    args
}

#[tauri::command]
pub async fn git_stage(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    let rels = rel_paths(&roots, &repo, &files)?;
    blocking(move || run(git_cmd(&repo, &with_paths(&["add", "-A"], &rels)), None, LOCAL_TIMEOUT).map(|_| ())).await
}

#[tauri::command]
pub async fn git_unstage(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    let rels = rel_paths(&roots, &repo, &files)?;
    blocking(move || {
        // `restore --staged` necesita HEAD; en un repo sin commits se usa `rm --cached`.
        let has_head = run(git_cmd(&repo, &["rev-parse", "--verify", "-q", "HEAD"]), None, LOCAL_TIMEOUT).is_ok();
        let base: &[&str] = if has_head { &["restore", "--staged"] } else { &["rm", "--cached", "-r", "-q"] };
        run(git_cmd(&repo, &with_paths(base, &rels)), None, LOCAL_TIMEOUT).map(|_| ())
    })
    .await
}

/// Descarta los cambios SIN stagear (como VS Code): el disco vuelve a lo que hay
/// en el index, así lo que ya estaba en stage se conserva. Los archivos nuevos
/// sin trackear se borran. La UI pide confirmación antes.
#[tauri::command]
pub async fn git_discard(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    let rels = rel_paths(&roots, &repo, &files)?;
    blocking(move || discard(&repo, &rels)).await
}

fn discard(repo: &Path, rels: &[String]) -> Result<(), String> {
    let tracked_out = run(git_cmd(repo, &with_paths(&["ls-files", "-z"], rels)), None, LOCAL_TIMEOUT)?;
    let tracked: Vec<String> = tracked_out.split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect();
    let untracked: Vec<&String> = rels.iter().filter(|r| !tracked.contains(r)).collect();
    if !tracked.is_empty() {
        let args = with_paths(&["restore", "--worktree"], &tracked);
        run(git_cmd(repo, &args), None, LOCAL_TIMEOUT)?;
    }
    for rel in untracked {
        let path = repo.join(rel);
        // Solo archivos: nunca se borra una carpeta entera desde acá.
        if path.is_file() {
            std::fs::remove_file(&path).map_err(|e| format!("no pude borrar {rel}: {e}"))?;
        }
    }
    Ok(())
}

/// Archivos en stage fuera de `scope` (carpeta relativa al repo).
fn staged_outside(repo: &Path, scope: &str) -> Result<Vec<String>, String> {
    let staged = run(git_cmd(repo, &["diff", "--cached", "--name-only", "-z"]), None, LOCAL_TIMEOUT)?;
    let prefix = format!("{scope}/");
    Ok(staged.split('\0').filter(|f| !f.is_empty() && !f.starts_with(&prefix)).map(str::to_string).collect())
}

/// `scope`: carpeta del proyecto cuando es una subcarpeta del repo (feedlot dentro
/// de customERP). Si hay cosas en stage fuera de ella, no se commitea a ciegas.
#[tauri::command]
pub async fn git_commit(
    roots: State<'_, Roots>,
    repo: String,
    message: String,
    amend: bool,
    scope: Option<String>,
) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    if message.trim().is_empty() {
        return Err("escribí un mensaje de commit".into());
    }
    let scope_rel = match scope {
        Some(dir) => {
            let dir = roots.check(&dir)?;
            dir.strip_prefix(&repo).ok().map(|r| r.to_string_lossy().into_owned()).filter(|r| !r.is_empty())
        }
        None => None,
    };
    blocking(move || {
        if let Some(scope) = scope_rel {
            let outside = staged_outside(&repo, &scope)?;
            if !outside.is_empty() {
                return Err(format!(
                    "Hay {} archivo(s) en stage fuera de esta carpeta (ej. {}). Sacalos del stage o commiteá desde el proyecto del repo.",
                    outside.len(),
                    outside[0]
                ));
            }
        }
        let mut args = vec!["commit", "-F", "-"];
        if amend {
            args.push("--amend");
        }
        run(git_cmd(&repo, &args), Some(&message), COMMIT_TIMEOUT).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn git_push(roots: State<'_, Roots>, repo: String) -> Result<String, String> {
    let repo = roots.check(&repo)?;
    blocking(move || {
        // Primer push de una rama nueva: crea el upstream en origin.
        let has_upstream = run(
            git_cmd(&repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
            None,
            LOCAL_TIMEOUT,
        )
        .is_ok();
        let args: &[&str] = if has_upstream { &["push"] } else { &["push", "-u", "origin", "HEAD"] };
        run(git_cmd(&repo, args), None, NETWORK_TIMEOUT)
    })
    .await
}

#[tauri::command]
pub async fn git_pull(roots: State<'_, Roots>, repo: String) -> Result<String, String> {
    let repo = roots.check(&repo)?;
    // --ff-only: nunca crea merges ni conflictos sin que lo pidas.
    blocking(move || run(git_cmd(&repo, &["pull", "--ff-only"]), None, NETWORK_TIMEOUT)).await
}

#[derive(Debug, Serialize)]
pub struct BranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    pub relative_date: String,
    pub subject: String,
}

fn parse_branches(raw: &str) -> Vec<BranchInfo> {
    raw.lines()
        .filter_map(|line| {
            let mut f = line.split('\t');
            let (head, refname, date, subject) = (f.next()?, f.next()?, f.next()?, f.next().unwrap_or(""));
            let is_remote = refname.starts_with("refs/remotes/");
            let name = refname.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/");
            // `origin/HEAD` es un alias, no una rama.
            if name.ends_with("/HEAD") {
                return None;
            }
            Some(BranchInfo {
                name: name.to_string(),
                is_current: head == "*",
                is_remote,
                relative_date: date.to_string(),
                subject: subject.to_string(),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn git_branches(roots: State<'_, Roots>, repo: String) -> Result<Vec<BranchInfo>, String> {
    let repo = roots.check(&repo)?;
    blocking(move || {
        let raw = run(
            git_cmd(
                &repo,
                &[
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--count=200",
                    "--format=%(HEAD)\t%(refname)\t%(committerdate:relative)\t%(contents:subject)",
                    "refs/heads",
                    "refs/remotes",
                ],
            ),
            None,
            LOCAL_TIMEOUT,
        )?;
        Ok(parse_branches(&raw))
    })
    .await
}

/// Nombre de rama válido para git (sin espacios, sin `..`, sin empezar con `-`).
fn is_valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains("..")
        && !name.chars().any(|c| c.is_whitespace() || "~^:?*[\\".contains(c))
}

#[tauri::command]
pub async fn git_switch(roots: State<'_, Roots>, repo: String, branch: String, create: bool) -> Result<(), String> {
    let repo = roots.check(&repo)?;
    if !is_valid_branch(&branch) {
        return Err(format!("\"{branch}\" no es un nombre de rama válido"));
    }
    blocking(move || {
        // Rama remota (origin/x): `switch x` crea la local que la sigue.
        let target = match branch.strip_prefix("origin/") {
            Some(local) if !create => local,
            _ => branch.as_str(),
        };
        let args: Vec<&str> = if create { vec!["switch", "-c", target] } else { vec!["switch", target] };
        run(git_cmd(&repo, &args), None, LOCAL_TIMEOUT).map(|_| ())
    })
    .await
}

/// Carpeta neutral para los worktrees de Jig: `~/.jig-worktrees/<repo>/<rama>`.
/// Fuera del repo (y de repos que lo contengan): no ensucia ningún `git status`.
fn worktree_dir(home: &Path, repo: &Path, branch: &str) -> Result<PathBuf, String> {
    let name = repo.file_name().ok_or("ruta inválida")?.to_string_lossy().into_owned();
    Ok(home.join(".jig-worktrees").join(name).join(branch.replace('/', "-")))
}

/// Worktree nuevo en una rama nueva para correr otro Claude en paralelo sin
/// pisarse con el principal. Devuelve la carpeta creada.
#[tauri::command]
pub async fn git_worktree_add(roots: State<'_, Roots>, repo: String, branch: String) -> Result<String, String> {
    let repo = roots.check(&repo)?;
    if !is_valid_branch(&branch) {
        return Err(format!("\"{branch}\" no es un nombre de rama válido"));
    }
    blocking(move || {
        let dir = worktree_dir(&dirs::home_dir().ok_or("sin home")?, &repo, &branch)?;
        if dir.exists() {
            return Err(format!("ya existe {}", dir.display()));
        }
        if let Some(parent) = dir.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let path = dir.to_string_lossy().into_owned();
        run(git_cmd(&repo, &["worktree", "add", "-b", &branch, &path]), None, LOCAL_TIMEOUT)?;
        Ok(path)
    })
    .await
}

/// Saca un worktree de Jig (solo si no tiene cambios sin commitear: git lo exige).
#[tauri::command]
pub async fn git_worktree_remove(roots: State<'_, Roots>, path: String) -> Result<(), String> {
    let dir = roots.check(&path)?;
    if !dir.to_string_lossy().contains("/.jig-worktrees/") {
        return Err("solo se pueden quitar worktrees creados por Jig".into());
    }
    blocking(move || {
        let path = dir.to_string_lossy().into_owned();
        run(git_cmd(&dir, &["worktree", "remove", &path]), None, LOCAL_TIMEOUT).map(|_| ())
    })
    .await
}

#[derive(Debug, Serialize)]
pub struct Commit {
    pub sha: String,
    pub author: String,
    pub relative_date: String,
    pub subject: String,
}

fn repo_of(file: &Path) -> Result<PathBuf, String> {
    let dir = file.parent().ok_or("ruta inválida")?;
    let top = run(git_cmd(dir, &["rev-parse", "--show-toplevel"]), None, LOCAL_TIMEOUT)?;
    Ok(PathBuf::from(top.trim()))
}

/// Historial de un archivo (sigue renombres), para la línea de tiempo.
#[tauri::command]
pub async fn git_file_log(roots: State<'_, Roots>, path: String) -> Result<Vec<Commit>, String> {
    let file = roots.check(&path)?;
    blocking(move || {
        let dir = file.parent().ok_or("ruta inválida")?;
        let name = file.file_name().ok_or("ruta inválida")?.to_string_lossy().into_owned();
        let raw = run(
            git_cmd(dir, &["log", "--follow", "-n", "100", "--format=%H%x09%an%x09%ar%x09%s", "--", &name]),
            None,
            LOCAL_TIMEOUT,
        )?;
        Ok(raw
            .lines()
            .filter_map(|l| {
                let mut f = l.splitn(4, '\t');
                Some(Commit {
                    sha: f.next()?.to_string(),
                    author: f.next()?.to_string(),
                    relative_date: f.next()?.to_string(),
                    subject: f.next().unwrap_or("").to_string(),
                })
            })
            .collect())
    })
    .await
}

/// Contenido del archivo en un commit dado (sha validado como hex).
#[tauri::command]
pub async fn git_file_at(roots: State<'_, Roots>, path: String, rev: String) -> Result<String, String> {
    let file = roots.check(&path)?;
    if rev.len() < 7 || rev.len() > 40 || !rev.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("revisión inválida".into());
    }
    blocking(move || {
        let repo = repo_of(&file)?;
        let real = file.canonicalize().unwrap_or_else(|_| file.clone());
        let real_repo = repo.canonicalize().unwrap_or_else(|_| repo.clone());
        let rel = real.strip_prefix(&real_repo).map_err(|_| "fuera del repo")?;
        run(git_cmd(&repo, &["show", &format!("{rev}:{}", rel.to_string_lossy())]), None, LOCAL_TIMEOUT)
    })
    .await
}

/// Mensaje de commit escrito por Claude (`claude -p`, modelo chico) a partir del
/// diff staged y los últimos mensajes del repo (para copiar su estilo e idioma).
#[tauri::command]
pub async fn ai_commit_message(roots: State<'_, Roots>, repo: String) -> Result<String, String> {
    let repo = roots.check(&repo)?;
    blocking(move || {
        // Lo que hay en stage; si no hay nada, todo lo cambiado (sin stagear nada por su cuenta).
        let mut diff = run(git_cmd(&repo, &["diff", "--cached", "--stat", "--patch"]), None, LOCAL_TIMEOUT)?;
        if diff.trim().is_empty() {
            diff = run(git_cmd(&repo, &["diff", "HEAD", "--stat", "--patch"]), None, LOCAL_TIMEOUT).unwrap_or_default();
            let untracked = run(git_cmd(&repo, &["ls-files", "--others", "--exclude-standard"]), None, LOCAL_TIMEOUT)
                .unwrap_or_default();
            if !untracked.trim().is_empty() {
                diff.push_str(&format!("\nArchivos nuevos:\n{untracked}"));
            }
        }
        if diff.trim().is_empty() {
            return Err("no hay cambios para describir".into());
        }
        if let Some((cut, _)) = diff.char_indices().nth(MAX_DIFF_CHARS) {
            diff.truncate(cut);
            diff.push_str("\n[diff recortado]");
        }
        let recent = run(git_cmd(&repo, &["log", "-15", "--format=%s"]), None, LOCAL_TIMEOUT).unwrap_or_default();
        let prompt = format!(
            "Escribí UN mensaje de commit para el diff staged de abajo.\n\
             Copiá el estilo, el idioma y el formato de estos mensajes recientes del repo:\n{recent}\n\
             Reglas: primera línea de 72 caracteres como máximo; si hace falta, una línea en blanco y \
             un cuerpo corto con viñetas. Respondé SOLO con el mensaje, sin comillas, sin bloques de \
             código y sin explicación.\n\n{diff}"
        );
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut cmd = Command::new(shell);
        // Login shell: `claude` vive en el PATH del usuario. El prompt va por stdin.
        // Sin persistir sesión y fuera del repo: no aparece en "Conversaciones" ni lo
        // retoma el próximo `claude --continue` del proyecto.
        cmd.args(["-l", "-c", "claude -p --model haiku --no-session-persistence"])
            .current_dir(std::env::temp_dir());
        let message = run(cmd, Some(&prompt), AI_TIMEOUT)?;
        let message = message.trim().trim_matches('`').trim().to_string();
        if message.is_empty() {
            return Err("Claude no devolvió un mensaje".into());
        }
        Ok(message)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branches_and_skips_origin_head() {
        let raw = "*\trefs/heads/main\thace 2 horas\tfix: algo\n \trefs/remotes/origin/HEAD\thace 2 horas\t\n \trefs/remotes/origin/feat\thace 3 días\tfeat: otra\n";
        let b = parse_branches(raw);
        assert_eq!(b.len(), 2);
        assert!(b[0].is_current && !b[0].is_remote && b[0].name == "main");
        assert!(b[1].is_remote && b[1].name == "origin/feat");
    }

    #[test]
    fn worktree_dir_is_a_sibling_folder() {
        let dir = worktree_dir(Path::new("/h"), Path::new("/p/code/api"), "feat/login").unwrap();
        assert_eq!(dir, Path::new("/h/.jig-worktrees/api/feat-login"));
    }

    #[test]
    fn validates_branch_names() {
        assert!(is_valid_branch("feat/precios-en-pesos"));
        assert!(!is_valid_branch("-f"));
        assert!(!is_valid_branch("a..b"));
        assert!(!is_valid_branch("con espacio"));
    }

    fn temp_repo(name: &str) -> PathBuf {
        let repo = std::env::temp_dir().join(format!("jig-ops-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&repo);
        std::fs::create_dir_all(&repo).unwrap();
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        g(&["init", "-q"]);
        g(&["config", "user.email", "t@t"]);
        g(&["config", "user.name", "t"]);
        repo
    }

    #[test]
    fn discard_keeps_staged_hunks_and_deletes_untracked() {
        let repo = temp_repo("discard");
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        std::fs::write(repo.join("a.txt"), "base\n").unwrap();
        std::fs::write(repo.join("ñandú.txt"), "base\n").unwrap();
        g(&["add", "-A"]);
        run(git_cmd(&repo, &["commit", "-q", "-F", "-"]), Some("base"), LOCAL_TIMEOUT).unwrap();
        // MM: un cambio en stage y otro sin stagear encima.
        std::fs::write(repo.join("a.txt"), "staged\n").unwrap();
        g(&["add", "a.txt"]);
        std::fs::write(repo.join("a.txt"), "staged\nsin stagear\n").unwrap();
        std::fs::write(repo.join("ñandú.txt"), "cambio\n").unwrap();
        std::fs::write(repo.join("nuevo.txt"), "x").unwrap();
        discard(&repo, &["a.txt".into(), "ñandú.txt".into(), "nuevo.txt".into()]).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "staged\n", "lo stageado se conserva");
        assert_eq!(std::fs::read_to_string(repo.join("ñandú.txt")).unwrap(), "base\n");
        assert!(!repo.join("nuevo.txt").exists());
        std::fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn detects_staged_files_outside_the_project_folder() {
        let repo = temp_repo("scope");
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        std::fs::create_dir_all(repo.join("clientes/feedlot")).unwrap();
        std::fs::write(repo.join("clientes/feedlot/go.mod"), "x").unwrap();
        std::fs::write(repo.join("otro.txt"), "y").unwrap();
        g(&["add", "-A"]);
        assert_eq!(staged_outside(&repo, "clientes/feedlot").unwrap(), vec!["otro.txt".to_string()]);
        std::fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn restore_and_timeout() {
        let repo = std::env::temp_dir().join(format!("jig-ops-{}", std::process::id()));
        std::fs::create_dir_all(&repo).unwrap();
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        g(&["init", "-q"]);
        g(&["config", "user.email", "t@t"]);
        g(&["config", "user.name", "t"]);
        std::fs::write(repo.join("a.txt"), "uno").unwrap();
        g(&["add", "-A"]);
        run(git_cmd(&repo, &["commit", "-q", "-F", "-"]), Some("primero"), LOCAL_TIMEOUT).unwrap();
        std::fs::write(repo.join("a.txt"), "dos").unwrap();
        let tracked: Vec<String> = vec!["a.txt".into()];
        let args = with_paths(&["restore", "--source=HEAD", "--staged", "--worktree"], &tracked);
        run(git_cmd(&repo, &args), None, LOCAL_TIMEOUT).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "uno");
        // Un proceso que no termina se corta en el tope.
        let mut sleep = Command::new("sleep");
        sleep.arg("5");
        assert!(run(sleep, None, Duration::from_millis(100)).is_err());
        std::fs::remove_dir_all(&repo).unwrap();
    }
}
