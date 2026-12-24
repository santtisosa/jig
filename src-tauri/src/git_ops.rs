//! Operaciones de git desde la UI (panel Cambios, selector de rama, historial).
//! Siempre el CLI con argumentos separados (nunca un shell), rutas validadas
//! contra las raíces y con tope de tiempo: push/pull nunca cuelgan la app.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;

const NETWORK_TIMEOUT: Duration = Duration::from_secs(90);
/// Los hooks de pre-commit (lint, tests) pueden tardar: tope amplio para no cortarlos.
pub(crate) const COMMIT_TIMEOUT: Duration = Duration::from_secs(600);
const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
const AI_TIMEOUT: Duration = Duration::from_secs(60);
/// El diff que se le pasa a Claude para el mensaje de commit (los gigantes se cortan).
const MAX_DIFF_CHARS: usize = 60_000;

/// `tools::run` con lo propio de git: sin prompts de credenciales y, si se corta
/// por tiempo, el aviso del index.lock.
pub(crate) fn run(mut cmd: Command, stdin: Option<&str>, timeout: Duration) -> Result<String, String> {
    // Sin prompts interactivos: si git necesita credenciales que no tiene, falla en vez de colgar.
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    crate::tools::run(cmd, stdin, timeout).map_err(|e| {
        if e.starts_with(crate::tools::TIMEOUT_PREFIX) {
            format!("{e} Si git quedó trabado, puede haber quedado un .git/index.lock")
        } else {
            e
        }
    })
}

pub(crate) fn git_cmd(repo: &Path, args: &[&str]) -> Command {
    let mut cmd = crate::tools::git();
    cmd.arg("-C").arg(repo).args(args);
    cmd
}

/// Repo y rutas relativas de lo que se va a stagear. Vale también en un repo seguido.
fn stage_paths(roots: &Roots, repo: &str, files: &[String]) -> Result<(PathBuf, Vec<String>), String> {
    let (repo, is_followed) = roots.commit_repo(repo)?;
    let rels = rel_paths(&repo, files, |f| if is_followed { roots.check_followed(f) } else { roots.check(f) })?;
    Ok((repo, rels))
}

/// Valida los archivos con `check` y devuelve sus rutas relativas al repo.
fn rel_paths(repo: &Path, files: &[String], check: impl Fn(&str) -> Result<PathBuf, String>) -> Result<Vec<String>, String> {
    files
        .iter()
        .map(|f| {
            let path = check(f)?;
            path.strip_prefix(repo)
                .map(|rel| rel.to_string_lossy().into_owned())
                .map_err(|_| format!("{f} no está dentro del repo"))
        })
        .collect()
}

/// Las rutas van literales: en Next.js `app/[id]/page.tsx` es un archivo, no un patrón que
/// también alcanza a `app/i/page.tsx`.
fn with_paths<'a>(base: &[&'a str], rels: &'a [String]) -> Vec<&'a str> {
    let mut args = vec!["--literal-pathspecs"];
    args.extend(base);
    args.push("--");
    args.extend(rels.iter().map(String::as_str));
    args
}

#[tauri::command]
pub async fn git_stage(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let (repo, rels) = stage_paths(&roots, &repo, &files)?;
    blocking(move || run(git_cmd(&repo, &with_paths(&["add", "-A"], &rels)), None, LOCAL_TIMEOUT).map(|_| ())).await
}

#[tauri::command]
pub async fn git_unstage(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let (repo, rels) = stage_paths(&roots, &repo, &files)?;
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
/// sin trackear van a la Papelera. La UI pide confirmación antes. En un repo seguido no se
/// puede: `check` lo rechaza.
#[tauri::command]
pub async fn git_discard(roots: State<'_, Roots>, repo: String, files: Vec<String>) -> Result<(), String> {
    let repo = roots.check_repo(&repo)?;
    let rels = rel_paths(&repo, &files, |f| roots.check(f))?;
    blocking(move || discard(&repo, &rels, |path| crate::macos::move_to_trash(path).map(drop))).await
}

fn discard(repo: &Path, rels: &[String], remove: impl Fn(&Path) -> Result<(), String>) -> Result<(), String> {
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
            remove(&path).map_err(|e| format!("no pude borrar {rel}: {e}"))?;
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

/// Repo donde se commitea y carpeta del proyecto relativa a él, si es una subcarpeta (None = el
/// repo entero; uno seguido siempre va entero).
fn commit_target(roots: &Roots, repo: &str, scope: Option<&str>) -> Result<(PathBuf, Option<String>), String> {
    let (repo, is_followed) = roots.commit_repo(repo)?;
    if is_followed {
        return Ok((repo, None));
    }
    let rel = roots.scope(&repo, scope)?;
    Ok((repo, Some(rel).filter(|rel| !rel.is_empty())))
}

/// `scope`: carpeta del proyecto cuando es una subcarpeta del repo (billing dentro
/// de monorepo). Si hay cosas en stage fuera de ella, no se commitea a ciegas.
#[tauri::command]
pub async fn git_commit(
    roots: State<'_, Roots>,
    repo: String,
    message: String,
    amend: bool,
    scope: Option<String>,
) -> Result<(), String> {
    let (repo, scope_rel) = commit_target(&roots, &repo, scope.as_deref())?;
    if message.trim().is_empty() {
        return Err("escribí un mensaje de commit".into());
    }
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
    let repo = roots.check_repo(&repo)?;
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
    let repo = roots.check_repo(&repo)?;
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
    let repo = roots.check_repo(&repo)?;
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
pub(crate) fn is_valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains("..")
        && !name.chars().any(|c| c.is_whitespace() || "~^:?*[\\".contains(c))
}

#[tauri::command]
pub async fn git_switch(roots: State<'_, Roots>, repo: String, branch: String, create: bool) -> Result<(), String> {
    let repo = roots.check_repo(&repo)?;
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

/// Ignora `pattern` solo en tu copia: `info/exclude` no se commitea (y lo comparten los worktrees).
pub(crate) fn exclude_locally(repo: &Path, pattern: &str) {
    let Ok(raw) = run(git_cmd(repo, &["rev-parse", "--git-path", "info/exclude"]), None, LOCAL_TIMEOUT) else {
        return;
    };
    let path = repo.join(raw.trim());
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    if current.lines().any(|l| l.trim() == pattern) {
        return;
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let sep = if current.is_empty() || current.ends_with('\n') { "" } else { "\n" };
    let _ = std::fs::write(&path, format!("{current}{sep}{pattern}\n"));
}

/// Carpeta neutral para los worktrees de Jig: `~/.jig-worktrees/<repo>/<rama>`.
/// Fuera del repo (y de repos que lo contengan): no ensucia ningún `git status`.
pub(crate) fn worktree_dir(home: &Path, repo: &Path, branch: &str) -> Result<PathBuf, String> {
    let name = repo.file_name().ok_or("ruta inválida")?.to_string_lossy().into_owned();
    Ok(home.join(".jig-worktrees").join(name).join(branch.replace('/', "-")))
}

/// Lo que un checkout limpio no trae y hace falta para trabajar: `.env*`
/// ignorados (se copian) y `node_modules` (se enlazan, no se reinstala nada).
/// También copia las rutas listadas en `.worktreeinclude` (como Orca).
/// Devuelve un resumen ("copié 2, enlacé 1").
pub(crate) fn prepare_worktree(repo: &Path, dir: &Path) -> String {
    let ignored = run(
        git_cmd(repo, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
        None,
        LOCAL_TIMEOUT,
    )
    .unwrap_or_default();
    let include = std::fs::read_to_string(repo.join(".worktreeinclude")).unwrap_or_default();
    let is_safe = |rel: &str| !rel.is_empty() && !rel.starts_with('/') && !rel.split('/').any(|p| p == "..");
    let (mut copied, mut linked) = (0, 0);
    let mut copy = |rel: &str| {
        let (src, dst) = (repo.join(rel), dir.join(rel));
        if !is_safe(rel) || !src.is_file() || dst.exists() {
            return;
        }
        if let Some(parent) = dst.parent()
            && std::fs::create_dir_all(parent).is_ok()
            && std::fs::copy(&src, &dst).is_ok()
        {
            copied += 1;
        }
    };
    for entry in ignored.split('\0').filter(|e| !e.is_empty()) {
        let rel = entry.trim_end_matches('/');
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if name == ".env" || (name.starts_with(".env.") && !name.ends_with(".example")) {
            copy(rel);
        } else if name == "node_modules" && is_safe(rel) {
            let (src, dst) = (repo.join(rel), dir.join(rel));
            if src.is_dir() && !dst.exists() && dst.parent().is_some_and(Path::is_dir) && std::os::unix::fs::symlink(&src, &dst).is_ok() {
                linked += 1;
            }
        }
    }
    for line in include.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        copy(line);
    }
    // `node_modules/` en un .gitignore no cubre un symlink: aparecía como archivo nuevo y se
    // podía commitear un link a tu disco.
    if linked > 0 {
        exclude_locally(dir, "node_modules");
    }
    match (copied, linked) {
        (0, 0) => String::new(),
        _ => format!("copié {copied} y enlacé {linked} (.env, node_modules)"),
    }
}

/// Worktree nuevo en una rama nueva para correr otro Claude en paralelo sin
/// pisarse con el principal. Devuelve la carpeta creada.
#[tauri::command]
pub async fn git_worktree_add(roots: State<'_, Roots>, repo: String, branch: String) -> Result<String, String> {
    let repo = roots.check_repo(&repo)?;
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
        prepare_worktree(&repo, &dir);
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
        // El proyecto puede ser una subcarpeta del worktree (billing dentro de monorepo):
        // se quita el worktree entero, desde su raíz.
        let root = run(git_cmd(&dir, &["rev-parse", "--show-toplevel"]), None, LOCAL_TIMEOUT)?;
        let root = root.trim().to_string();
        if !root.contains("/.jig-worktrees/") {
            return Err("solo se pueden quitar worktrees creados por Jig".into());
        }
        run(git_cmd(Path::new(&root), &["worktree", "remove", &root]), None, LOCAL_TIMEOUT).map(|_| ())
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

/// Historial de un archivo (sigue renombres), para la línea de tiempo.
#[tauri::command]
pub async fn git_file_log(roots: State<'_, Roots>, path: String) -> Result<Vec<Commit>, String> {
    let file = roots.check_followed(&path)?;
    blocking(move || {
        let dir = file.parent().ok_or("ruta inválida")?;
        let name = file.file_name().ok_or("ruta inválida")?.to_string_lossy().into_owned();
        let raw = run(
            git_cmd(dir, &["log", "-n", "100", "--format=%H%x09%an%x09%ar%x09%s", "--", &name]),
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

/// Contenido del archivo en un commit dado (sha validado como hex). Vacío si ahí no existía.
#[tauri::command]
pub async fn git_file_at(roots: State<'_, Roots>, path: String, rev: String) -> Result<String, String> {
    let file = roots.check_followed(&path)?;
    if rev.len() < 7 || rev.len() > 40 || !rev.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("revisión inválida".into());
    }
    blocking(move || file_at(&file, &rev)).await
}

fn file_at(file: &Path, rev: &str) -> Result<String, String> {
    let dir = file.ancestors().skip(1).find(|d| d.is_dir()).ok_or("ruta inválida")?;
    // Se mira aparte: si la versión ya no está, un "antes" vacío mostraría todo como nuevo.
    run(git_cmd(dir, &["cat-file", "-e", &format!("{rev}^{{tree}}")]), None, LOCAL_TIMEOUT)
        .map_err(|_| "esa versión ya no está en el repo")?;
    crate::git::show_file(file, rev)
}

/// Mensaje de commit escrito por Claude (`claude -p`, modelo chico) a partir del
/// diff staged y los últimos mensajes del repo (para copiar su estilo e idioma).
#[tauri::command]
pub async fn ai_commit_message(roots: State<'_, Roots>, repo: String, scope: Option<String>) -> Result<String, String> {
    let (repo, scope_rel) = commit_target(&roots, &repo, scope.as_deref())?;
    blocking(move || {
        // Proyecto que es subcarpeta del repo: solo se describe lo de esa carpeta.
        let spec = scope_rel.unwrap_or_else(|| ".".into());
        let with_spec = |args: &[&str]| -> Vec<String> {
            args.iter().map(|a| a.to_string()).chain(["--".to_string(), spec.clone()]).collect()
        };
        let git_s = |args: &[&str]| {
            let full = with_spec(args);
            let refs: Vec<&str> = full.iter().map(String::as_str).collect();
            run(git_cmd(&repo, &refs), None, LOCAL_TIMEOUT)
        };
        // Lo que hay en stage; si no hay nada, todo lo cambiado (sin stagear nada por su cuenta).
        let mut diff = git_s(&["diff", "--cached", "--stat", "--patch"])?;
        if diff.trim().is_empty() {
            diff = git_s(&["diff", "HEAD", "--stat", "--patch"]).unwrap_or_default();
            let untracked = git_s(&["ls-files", "--others", "--exclude-standard"]).unwrap_or_default();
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
        // `tool` lo encuentra aunque el PATH se arme en .zshrc (nvm, mise) y usa la cuenta activa.
        // El prompt va por stdin. Sin persistir sesión y fuera del repo: no aparece en
        // "Conversaciones" ni lo retoma el próximo `claude --continue` del proyecto.
        let mut cmd = crate::tools::tool("claude", "Instalá Claude Code y volvé a intentar.")?;
        cmd.args(["-p", "--model", "haiku", "--no-session-persistence"]).current_dir(std::env::temp_dir());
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
    fn prepares_worktrees_with_env_and_node_modules() {
        let repo = temp_repo("prep");
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        std::fs::write(repo.join(".gitignore"), ".env\n.env.local\nnode_modules/\n").unwrap();
        std::fs::create_dir_all(repo.join("web")).unwrap();
        std::fs::write(repo.join("web/a.ts"), "x").unwrap();
        g(&["add", "-A"]);
        run(git_cmd(&repo, &["commit", "-q", "-F", "-"]), Some("base"), LOCAL_TIMEOUT).unwrap();
        std::fs::write(repo.join(".env"), "SECRETO=1").unwrap();
        std::fs::write(repo.join("web/.env.local"), "X=2").unwrap();
        std::fs::create_dir_all(repo.join("web/node_modules/pkg")).unwrap();
        let wt = std::env::temp_dir().join(format!("jig-prep-wt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&wt);
        g(&["worktree", "add", "-b", "jig/prep", wt.to_str().unwrap()]);
        let summary = prepare_worktree(&repo, &wt);
        assert!(summary.contains("copié 2") && summary.contains("enlacé 1"), "{summary}");
        assert_eq!(std::fs::read_to_string(wt.join(".env")).unwrap(), "SECRETO=1");
        assert!(std::fs::symlink_metadata(wt.join("web/node_modules")).unwrap().file_type().is_symlink());
        g(&["worktree", "remove", "--force", wt.to_str().unwrap()]);
        std::fs::remove_dir_all(&repo).unwrap();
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
        let delete = |path: &Path| std::fs::remove_file(path).map_err(|e| e.to_string());
        discard(&repo, &["a.txt".into(), "ñandú.txt".into(), "nuevo.txt".into()], delete).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "staged\n", "lo stageado se conserva");
        assert_eq!(std::fs::read_to_string(repo.join("ñandú.txt")).unwrap(), "base\n");
        assert!(!repo.join("nuevo.txt").exists());
        std::fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn a_file_that_did_not_exist_yet_is_empty_but_a_lost_version_is_an_error() {
        let repo = temp_repo("file-at");
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join("src/viejo.txt"), "uno\n").unwrap();
        g(&["add", "-A"]);
        g(&["commit", "-qm", "uno"]);
        let before = g(&["rev-parse", "HEAD"]).trim().to_string();
        // Creado y commiteado en el turno: contra "antes" es todo nuevo, no un diff vacío.
        std::fs::write(repo.join("nuevo.txt"), "dos\n").unwrap();
        g(&["rm", "-rq", "src"]);
        g(&["add", "-A"]);
        g(&["commit", "-qm", "dos"]);
        assert_eq!(file_at(&repo.join("nuevo.txt"), &before).unwrap(), "");
        assert_eq!(file_at(&repo.join("nuevo.txt"), crate::git::EMPTY_TREE).unwrap(), "");
        // Se borró con su carpeta: igual se puede ver cómo era.
        assert_eq!(file_at(&repo.join("src/viejo.txt"), &before).unwrap(), "uno\n");
        assert!(file_at(&repo.join("nuevo.txt"), &"a".repeat(40)).is_err());
        std::fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn a_followed_repo_can_be_staged_and_committed_but_not_the_one_around_the_project() {
        let home = temp_repo("seguido").canonicalize().unwrap();
        let (project, other) = (home.join("mono/clientes/uno"), home.join("otro"));
        for dir in [&project, &other, &home.join("mono/.git"), &other.join(".git")] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let mono = home.join("mono");
        let roots = Roots(std::sync::Mutex::new(crate::roots::build(std::slice::from_ref(&project), &home)));
        let text = |p: &Path| p.to_string_lossy().into_owned();
        roots.follow(&project, vec![mono.clone(), other.clone()], &home).unwrap();
        let stage = |repo: &Path, file: &Path| stage_paths(&roots, &text(repo), &[text(file)]).map(|(_, rels)| rels);
        assert_eq!(stage(&other, &other.join("a.ts")).unwrap(), ["a.ts"]);
        assert!(stage(&other, &project.join("a.ts")).is_err(), "de otro repo");
        assert_eq!(stage(&mono, &project.join("a.ts")).unwrap(), ["clientes/uno/a.ts"]);
        assert!(stage(&mono, &mono.join("app/a.ts")).is_err(), "se ve, pero no se stagea");
        assert_eq!(commit_target(&roots, &text(&other), None).unwrap().1, None);
        assert_eq!(commit_target(&roots, &text(&mono), Some(&text(&project))).unwrap().1.as_deref(), Some("clientes/uno"));
        assert!(commit_target(&roots, &text(&mono), None).is_err());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn detects_staged_files_outside_the_project_folder() {
        let repo = temp_repo("scope");
        let g = |args: &[&str]| run(git_cmd(&repo, args), None, LOCAL_TIMEOUT).unwrap();
        std::fs::create_dir_all(repo.join("clientes/billing")).unwrap();
        std::fs::write(repo.join("clientes/billing/go.mod"), "x").unwrap();
        std::fs::write(repo.join("otro.txt"), "y").unwrap();
        g(&["add", "-A"]);
        assert_eq!(staged_outside(&repo, "clientes/billing").unwrap(), vec!["otro.txt".to_string()]);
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
