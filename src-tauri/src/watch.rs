//! Un watcher (FSEvents vía notify) sobre todas las raíces de proyecto, con
//! debounce. Avisa al frontend con la lista de rutas que cambiaron.
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    Config as DebounceConfig, DebounceEventResult, Debouncer, NoCache, new_debouncer_opt,
};
use tauri::State;
use tauri::ipc::Channel;

use crate::roots::{PathSpace, Roots, with_aliases};

/// Criterio de aceptación: un cambio aparece en ≤ 1 s.
const DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct WatchState(Mutex<Option<Watching>>);

struct Watching {
    debouncer: Debouncer<RecommendedWatcher, NoCache>,
    /// Lo comparte con el que recibe los avisos: cambia cuando Claude empieza a editar en otro repo.
    plan: Arc<Mutex<Plan>>,
    /// Carpetas que se están vigilando de verdad.
    dirs: Vec<PathBuf>,
}

/// Qué se vigila y cómo se traduce cada aviso.
#[derive(Debug, Default, Clone, PartialEq)]
struct Plan {
    /// Proyectos y repos seguidos, los de más adentro primero (ver `is_relevant`).
    watched: Vec<PathBuf>,
    /// (`.git` de afuera, carpeta a la que pertenece)
    outer: Vec<(PathBuf, PathBuf)>,
    aliases: Vec<(PathBuf, PathBuf)>,
    /// Carpetas a vigilar, sin repetir las que ya cubre otra.
    dirs: Vec<PathBuf>,
}

fn plan(space: PathSpace) -> Plan {
    let mut watched: Vec<PathBuf> = space.roots.into_iter().chain(space.followed.into_values().flatten()).collect();
    watched.sort_by(|a, b| b.components().count().cmp(&a.components().count()).then_with(|| a.cmp(b)));
    watched.dedup();
    // Antes de deduplicar: un worktree dentro de otro proyecto también tiene su `.git` afuera.
    let outer: Vec<(PathBuf, PathBuf)> =
        watched.iter().filter_map(|root| Some((outer_git_dir(root)?, root.clone()))).collect();
    let dirs = dedupe(watched.iter().cloned().chain(outer.iter().map(|(git_dir, _)| git_dir.clone())).collect());
    Plan { watched, outer, aliases: space.aliases, dirs }
}

/// Qué carpetas son ruido para el watcher, el árbol y la búsqueda de repos:
/// dependencias y salidas de build típicas de tus proyectos (JS, Rust, Next).
pub fn is_noise_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | "target" | "dist" | "build" | ".next" | ".turbo" | ".git"
    )
}

/// Dentro de `.git` importa lo que cambia el estado que muestra Jig sin tocar el working
/// tree: HEAD e index (commit, checkout, stage) y las refs (push, fetch, reset: mueven
/// adelantados/atrasados). El resto (objects, logs, locks) es ruido.
fn is_git_state(inside_git: &[String]) -> bool {
    match inside_git {
        [f] => matches!(f.as_str(), "HEAD" | "index" | "packed-refs" | "FETCH_HEAD" | "ORIG_HEAD"),
        // `refs/heads/main.lock` es el paso intermedio de git: avisa el archivo final.
        [dir, .., last] if dir == "refs" => !last.ends_with(".lock"),
        // HEAD/index de un worktree (`.git/worktrees/<nombre>/HEAD`).
        [w, _, f] => w == "worktrees" && (f == "HEAD" || f == "index"),
        _ => false,
    }
}

/// `roots` = carpetas vigiladas: el ruido se busca en la ruta *dentro* del proyecto. Un
/// proyecto en `~/build/app` no queda mudo por el `build` de más arriba.
fn is_relevant(path: &Path, roots: &[PathBuf]) -> bool {
    let inside = roots.iter().find_map(|root| path.strip_prefix(root).ok()).unwrap_or(path);
    let names: Vec<String> = inside
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    match names.iter().position(|n| n == ".git") {
        Some(i) => is_git_state(names.get(i + 1..).unwrap_or(&[])),
        None => !names.iter().any(|n| is_noise_dir(n)),
    }
}

/// El `.git` que manda sobre `root` cuando no está adentro: el de más arriba (proyecto =
/// subcarpeta de un monorepo) o el del repo principal (proyecto = worktree enlazado, cuyo
/// `.git` es un archivo `gitdir: <principal>/.git/worktrees/<nombre>`). None = `root/.git`
/// es una carpeta (ya se vigila con la raíz) o no hay repo.
fn outer_git_dir(root: &Path) -> Option<PathBuf> {
    let (dir, dot_git) = root.ancestors().map(|dir| (dir, dir.join(".git"))).find(|(_, dot)| dot.exists())?;
    if dot_git.is_dir() {
        return (dir != root).then_some(dot_git);
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let git_dir = dir.join(text.strip_prefix("gitdir:")?.trim());
    // `join` con una ruta absoluta devuelve esa ruta; con una relativa, la resuelve desde `dir`.
    let git_dir = git_dir.canonicalize().unwrap_or(git_dir);
    git_dir.ancestors().find(|a| a.file_name().is_some_and(|n| n == ".git")).map(Path::to_path_buf)
}

/// Un cambio en un `.git` de afuera se avisa como `<proyecto>/.git/HEAD`: es la ruta que el
/// frontend ya entiende como "cambió el estado de git de este proyecto".
fn outer_git_aliases(path: &Path, outer: &[(PathBuf, PathBuf)]) -> Vec<PathBuf> {
    outer
        .iter()
        .filter(|(git_dir, _)| path.starts_with(git_dir))
        .map(|(_, root)| root.join(".git").join("HEAD"))
        .collect()
}

/// Saca las raíces que ya están dentro de otra (9 pestañas comparten monorepo).
fn dedupe(mut roots: Vec<PathBuf>) -> Vec<PathBuf> {
    roots.sort();
    let mut out: Vec<PathBuf> = Vec::new();
    for root in roots {
        if !out.iter().any(|kept| root.starts_with(kept)) {
            out.push(root);
        }
    }
    out
}

// `async` + `NoCache`: el cache de file IDs por defecto recorre (stat) todo el árbol
// vigilado al arrancar —node_modules incluidos— y congelaba el hilo principal.
// Sin él solo se pierde el emparejado de renames, que acá no se usa.
#[tauri::command]
pub async fn watch_start(
    state: State<'_, WatchState>,
    roots: State<'_, Roots>,
    on_change: Channel<Vec<String>>,
) -> Result<(), String> {
    let shared = Arc::new(Mutex::new(Plan::default()));
    let current = Arc::clone(&shared);
    let handler = move |result: DebounceEventResult| {
        let events = match result {
            Ok(events) => events,
            Err(errors) => return errors.iter().for_each(|e| eprintln!("[watch] {e}")),
        };
        let Ok(Plan { watched, outer, aliases, .. }) = current.lock().map(|plan| plan.clone()) else {
            return eprintln!("[watch] estado del watcher corrupto");
        };
        let mut paths: Vec<String> = events
            .iter()
            .flat_map(|e| e.paths.iter())
            .filter(|p| is_relevant(p, &watched))
            .flat_map(|p| std::iter::once(p.clone()).chain(outer_git_aliases(p, &outer)))
            // FSEvents da la ruta real; la UI conoce también la ruta vía symlink.
            .flat_map(|p| with_aliases(&p, &aliases))
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        paths.sort();
        paths.dedup();
        if !paths.is_empty()
            && let Err(e) = on_change.send(paths)
        {
            eprintln!("[watch] no pude avisar al frontend: {e}");
        }
    };
    let debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
        DebounceConfig::default().with_timeout(DEBOUNCE),
        handler,
        NoCache::new(),
    )
    .map_err(|e| e.to_string())?;
    // Reemplazar el anterior lo dropea y deja de vigilar (recarga / StrictMode).
    *state.0.lock().map_err(|_| "estado del watcher corrupto")? = Some(Watching { debouncer, plan: shared, dirs: Vec::new() });
    rewatch(&state, &roots)
}

/// Pone al día lo que se vigila después de un cambio en los repos seguidos. Si nada cambió, no
/// toca el watcher: cada alta reinicia FSEvents. Antes de `watch_start` no hace nada.
pub fn rewatch(state: &WatchState, roots: &Roots) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "estado del watcher corrupto")?;
    let Some(watching) = guard.as_mut() else { return Ok(()) };
    // Con el candado tomado: dos proyectos a la vez no pueden dejar puesto un plan viejo.
    let next = plan(roots.snapshot()?);
    *watching.plan.lock().map_err(|_| "estado del watcher corrupto")? = next.clone();
    let (kept, gone): (Vec<PathBuf>, Vec<PathBuf>) = watching.dirs.drain(..).partition(|dir| next.dirs.contains(dir));
    for dir in gone {
        // Un worktree borrado ya no está: no hay nada que dejar de vigilar.
        if let Err(e) = watching.debouncer.unwatch(&dir) {
            eprintln!("[watch] no pude dejar de vigilar {}: {e}", dir.display());
        }
    }
    let mut dirs = kept;
    for dir in next.dirs {
        if dirs.contains(&dir) {
            continue;
        }
        match watching.debouncer.watch(&dir, RecursiveMode::Recursive) {
            Ok(()) => dirs.push(dir),
            Err(e) => eprintln!("[watch] no pude vigilar {}: {e}", dir.display()),
        }
    }
    watching.dirs = dirs;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_noise_but_keeps_git_state() {
        let roots = [PathBuf::from("/p")];
        let ok = |p: &str| is_relevant(Path::new(p), &roots);
        assert!(ok("/p/src/app.ts"));
        assert!(ok("/p/.git/index"));
        assert!(ok("/p/.git/HEAD"));
        assert!(!ok("/p/.git/index.lock"));
        assert!(!ok("/p/.git/objects/ab/cd"));
        assert!(ok("/p/.git/worktrees/ohig/HEAD"));
        assert!(!ok("/p/node_modules/x/index.js"));
        // push, fetch y reset no tocan HEAD ni index: mueven refs.
        assert!(ok("/p/.git/refs/remotes/origin/main"));
        assert!(ok("/p/.git/refs/heads/feat/x"));
        assert!(!ok("/p/.git/refs/heads/main.lock"));
        assert!(ok("/p/.git/packed-refs"));
        assert!(ok("/p/.git/FETCH_HEAD"));
        // Un .git de afuera (no cuelga de ninguna raíz) se filtra igual.
        assert!(ok("/mono/.git/HEAD"));
        assert!(!ok("/mono/.git/logs/HEAD"));
    }

    #[test]
    fn noise_is_judged_inside_the_project_not_above_it() {
        let roots = [PathBuf::from("/Users/x/build/app")];
        assert!(is_relevant(Path::new("/Users/x/build/app/src/a.ts"), &roots));
        assert!(!is_relevant(Path::new("/Users/x/build/app/dist/a.js"), &roots));
    }

    #[test]
    fn finds_the_git_dir_that_lives_outside_the_project() {
        let tmp = std::env::temp_dir().join(format!("jig-watch-{}", std::process::id()));
        let tmp = { std::fs::create_dir_all(&tmp).unwrap(); tmp.canonicalize().unwrap() };
        let mk = |p: &str| std::fs::create_dir_all(tmp.join(p)).unwrap();
        // Repo normal: su .git está adentro, no hay nada extra que vigilar.
        mk("repo/.git/worktrees/wt");
        assert_eq!(outer_git_dir(&tmp.join("repo")), None);
        // Subcarpeta de un monorepo: manda el .git de arriba.
        mk("repo/apps/web");
        assert_eq!(outer_git_dir(&tmp.join("repo/apps/web")), Some(tmp.join("repo/.git")));
        // Worktree enlazado: manda el .git del repo principal.
        mk("wt");
        std::fs::write(tmp.join("wt/.git"), format!("gitdir: {}\n", tmp.join("repo/.git/worktrees/wt").display())).unwrap();
        assert_eq!(outer_git_dir(&tmp.join("wt")), Some(tmp.join("repo/.git")));
        // Y un cambio ahí se avisa como cambio de git del worktree.
        let outer = [(tmp.join("repo/.git"), tmp.join("wt"))];
        assert_eq!(
            outer_git_aliases(&tmp.join("repo/.git/worktrees/wt/index"), &outer),
            vec![tmp.join("wt/.git/HEAD")]
        );
        assert!(outer_git_aliases(&tmp.join("repo/src/a.ts"), &outer).is_empty());
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn followed_repos_are_watched_like_projects() {
        let tmp = std::env::temp_dir().join(format!("jig-watch-plan-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let tmp = tmp.canonicalize().unwrap();
        let (project, nested, other) = (tmp.join("web"), tmp.join("web/build/wt"), tmp.join("otro"));
        for dir in [project.join(".git/worktrees/wt"), nested.clone(), other.join(".git")] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let link = format!("gitdir: {}\n", project.join(".git/worktrees/wt").display());
        std::fs::write(nested.join(".git"), link).unwrap();
        let mut space = PathSpace { roots: vec![project.clone()], ..Default::default() };
        assert_eq!(plan(space.clone()).dirs, [project.clone()]);

        space.followed.insert(project.clone(), vec![nested.clone(), other.clone()]);
        let next = plan(space);
        // El anidado ya lo cubre su proyecto; el de afuera se suma.
        assert_eq!(next.dirs, [other.clone(), project.clone()]);
        // `build` es ruido en el proyecto, pero no adentro del worktree que vive ahí.
        assert!(is_relevant(&nested.join("src/a.ts"), &next.watched));
        assert!(!is_relevant(&project.join("build/a.js"), &next.watched));
        // Un commit en el worktree se avisa como cambio suyo.
        let head = project.join(".git/worktrees/wt/HEAD");
        assert_eq!(outer_git_aliases(&head, &next.outer), [nested.join(".git/HEAD")]);
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn dedupes_nested_roots() {
        let got = dedupe(vec!["/a/b".into(), "/a".into(), "/c".into()]);
        assert_eq!(got, vec![PathBuf::from("/a"), PathBuf::from("/c")]);
    }
}
