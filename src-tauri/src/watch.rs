//! Un watcher (FSEvents vía notify) sobre todas las raíces de proyecto, con
//! debounce. Avisa al frontend con la lista de rutas que cambiaron.
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    Config as DebounceConfig, DebounceEventResult, Debouncer, NoCache, new_debouncer_opt,
};
use tauri::State;
use tauri::ipc::Channel;

use crate::roots::{Roots, with_aliases};

/// Criterio de aceptación: un cambio aparece en ≤ 1 s.
const DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct WatchState(Mutex<Option<Debouncer<RecommendedWatcher, NoCache>>>);

/// TODO(human): qué carpetas son ruido para el watcher, el árbol y la búsqueda de repos.
/// Default: dependencias y salidas de build típicas de tus proyectos (JS, Rust, Next).
pub fn is_noise_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | "target" | "dist" | "build" | ".next" | ".turbo" | ".git"
    )
}

/// Dentro de `.git` solo importan HEAD e index: un commit o checkout cambia el
/// status sin tocar el working tree. El resto de `.git` es ruido.
fn is_relevant(path: &Path) -> bool {
    let names: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    match names.iter().position(|n| n == ".git") {
        // HEAD/index del repo, o de un worktree (`.git/worktrees/<nombre>/HEAD`).
        Some(i) => match names.get(i + 1..).unwrap_or(&[]) {
            [f] => f == "HEAD" || f == "index",
            [w, _, f] => w == "worktrees" && (f == "HEAD" || f == "index"),
            _ => false,
        },
        None => !names.iter().any(|n| is_noise_dir(n)),
    }
}

/// Saca las raíces que ya están dentro de otra (9 pestañas comparten customERP).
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
    let space = roots.snapshot()?;
    let roots = dedupe(space.roots);
    let aliases = space.aliases;
    let handler = move |result: DebounceEventResult| {
        let events = match result {
            Ok(events) => events,
            Err(errors) => return errors.iter().for_each(|e| eprintln!("[watch] {e}")),
        };
        let mut paths: Vec<String> = events
            .iter()
            .flat_map(|e| e.paths.iter())
            .filter(|p| is_relevant(p))
            // FSEvents da la ruta real; la UI conoce también la ruta vía symlink.
            .flat_map(|p| with_aliases(p, &aliases))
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
    let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
        DebounceConfig::default().with_timeout(DEBOUNCE),
        handler,
        NoCache::new(),
    )
    .map_err(|e| e.to_string())?;
    for root in &roots {
        if let Err(e) = debouncer.watch(root, RecursiveMode::Recursive) {
            eprintln!("[watch] no pude vigilar {}: {e}", root.display());
        }
    }
    // Reemplazar el anterior lo dropea y deja de vigilar (recarga / StrictMode).
    *state.0.lock().map_err(|_| "estado del watcher corrupto")? = Some(debouncer);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_noise_but_keeps_git_head_and_index() {
        assert!(is_relevant(Path::new("/p/src/app.ts")));
        assert!(is_relevant(Path::new("/p/.git/index")));
        assert!(is_relevant(Path::new("/p/.git/HEAD")));
        assert!(!is_relevant(Path::new("/p/.git/objects/ab/cd")));
        assert!(is_relevant(Path::new("/p/.git/worktrees/ohig/HEAD")));
        assert!(!is_relevant(Path::new("/p/node_modules/x/index.js")));
    }

    #[test]
    fn dedupes_nested_roots() {
        let got = dedupe(vec!["/a/b".into(), "/a".into(), "/c".into()]);
        assert_eq!(got, vec![PathBuf::from("/a"), PathBuf::from("/c")]);
    }
}
