//! Límite de seguridad y espacio de rutas.
//!
//! - **Raíces**: rutas canónicas de los proyectos (y de las carpetas a las que
//!   apuntan sus symlinks). `fs` y `git` no tocan nada fuera de ellas.
//! - **Alias**: feedlot/backend es un symlink a erp/feedlot-backend. La UI usa la
//!   ruta "como la ves" (vía symlink); FSEvents avisa con la ruta real. Los alias
//!   traducen real → visible para que el watcher hable el mismo idioma que la UI.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::watch::is_noise_dir;

/// Hasta qué profundidad se buscan carpetas-symlink dentro de un proyecto.
const ALIAS_DEPTH: usize = 2;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct PathSpace {
    pub roots: Vec<PathBuf>,
    /// (prefijo real canónico, prefijo visible vía symlink)
    pub aliases: Vec<(PathBuf, PathBuf)>,
}

#[derive(Default)]
pub struct Roots(pub Mutex<PathSpace>);

fn canonical_or_parent(path: &Path) -> Result<PathBuf, String> {
    if let Ok(p) = path.canonicalize() {
        return Ok(p);
    }
    // Archivo que todavía no existe (guardar uno nuevo): validar la carpeta padre.
    let parent = path.parent().ok_or("ruta inválida")?;
    let name = path.file_name().ok_or("ruta inválida")?;
    Ok(parent
        .canonicalize()
        .map_err(|e| format!("ruta inválida: {e}"))?
        .join(name))
}

impl Roots {
    /// Valida que `path` (resuelto) caiga dentro de alguna raíz y devuelve la ruta
    /// tal como vino: así las rutas vía symlink siguen siendo las que ve la UI.
    pub fn check(&self, path: &str) -> Result<PathBuf, String> {
        let original = Path::new(path);
        if !original.is_absolute() {
            return Err("la ruta tiene que ser absoluta".into());
        }
        let canonical = canonical_or_parent(original)?;
        let space = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
        if space.roots.iter().any(|r| canonical.starts_with(r)) {
            Ok(original.to_path_buf())
        } else {
            Err(format!("fuera de los proyectos: {}", canonical.display()))
        }
    }

    pub fn snapshot(&self) -> Result<PathSpace, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "estado de raíces corrupto")?
            .clone())
    }

    pub fn replace(&self, space: PathSpace) -> Result<(), String> {
        *self.0.lock().map_err(|_| "estado de raíces corrupto")? = space;
        Ok(())
    }
}

fn find_symlinked_dirs(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        if is_noise_dir(&name.to_string_lossy()) || !path.is_dir() {
            continue;
        }
        let is_link = entry.file_type().is_ok_and(|t| t.is_symlink());
        if is_link {
            out.push(path);
        } else if depth > 1 {
            find_symlinked_dirs(&path, depth - 1, out);
        }
    }
}

/// Arma raíces y alias para las carpetas de proyecto que existen.
pub fn build(project_dirs: &[PathBuf]) -> PathSpace {
    let mut space = PathSpace::default();
    for dir in project_dirs {
        let Ok(canonical) = dir.canonicalize() else {
            continue;
        };
        space.roots.push(canonical);
        let mut links = Vec::new();
        find_symlinked_dirs(dir, ALIAS_DEPTH, &mut links);
        for link in links {
            if let Ok(target) = link.canonicalize() {
                space.roots.push(target.clone());
                space.aliases.push((target, link));
            }
        }
    }
    space.roots.sort();
    space.roots.dedup();
    space
}

/// Ruta real del watcher → la misma ruta más sus alias visibles.
pub fn with_aliases(real: &Path, aliases: &[(PathBuf, PathBuf)]) -> Vec<PathBuf> {
    let mut out = vec![real.to_path_buf()];
    for (target, link) in aliases {
        if let Ok(rest) = real.strip_prefix(target) {
            out.push(link.join(rest));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("jig-roots-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_outside_and_relative_paths() {
        let dir = temp("check");
        let roots = Roots(Mutex::new(build(std::slice::from_ref(&dir))));
        assert!(roots.check(dir.join("nuevo.txt").to_str().unwrap()).is_ok());
        assert!(roots.check("/etc/hosts").is_err());
        assert!(
            roots
                .check(dir.join("../../etc/hosts").to_str().unwrap())
                .is_err()
        );
        assert!(roots.check("relativo/x").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn symlinked_dirs_become_roots_and_aliases() {
        let base = temp("alias");
        let project = base.join("feedlot");
        let real = base.join("erp/feedlot-backend");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(real.join("src")).unwrap();
        symlink(&real, project.join("backend")).unwrap();

        let space = build(std::slice::from_ref(&project));
        assert!(space.roots.contains(&real));
        let roots = Roots(Mutex::new(space.clone()));
        // Se valida por la ruta real pero se devuelve la ruta visible.
        let visible = project.join("backend/src/a.rs");
        assert_eq!(roots.check(visible.to_str().unwrap()).unwrap(), visible);
        let mapped = with_aliases(&real.join("src/a.rs"), &space.aliases);
        assert_eq!(mapped, vec![real.join("src/a.rs"), visible]);
        fs::remove_dir_all(&base).unwrap();
    }
}
