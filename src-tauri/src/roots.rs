//! Límite de seguridad y espacio de rutas.
//!
//! - **Raíces**: rutas canónicas de los proyectos (y de las carpetas a las que
//!   apuntan sus symlinks). `fs` y `git` no tocan nada fuera de ellas.
//! - **Alias**: billing/backend es un symlink a erp/billing-backend. La UI usa la
//!   ruta "como la ves" (vía symlink); FSEvents avisa con la ruta real. Los alias
//!   traducen real → visible para que el watcher hable el mismo idioma que la UI.
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::watch::is_noise_dir;

/// Hasta qué profundidad se buscan carpetas-symlink dentro de un proyecto.
const ALIAS_DEPTH: usize = 2;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct PathSpace {
    pub roots: Vec<PathBuf>,
    /// Permitidos para leer/escribir pero no vigilados (memoria y reglas de Claude).
    pub extra: Vec<PathBuf>,
    /// (prefijo real canónico, prefijo visible vía symlink)
    pub aliases: Vec<(PathBuf, PathBuf)>,
    /// Repos que contienen a un proyecto (`~/mono` para `~/mono/apps/web`). Solo para comandos
    /// de git sobre el repo: no habilitan leer ni escribir archivos fuera del proyecto.
    pub repos: Vec<PathBuf>,
    /// Por proyecto (ruta canónica), los repos de afuera donde su conversación editó archivos.
    /// Solo valen con `check_followed`: ver y commitear. El resto de los comandos los rechaza.
    pub followed: BTreeMap<PathBuf, Vec<PathBuf>>,
}

#[derive(Default)]
pub struct Roots(pub Mutex<PathSpace>);

fn canonical_or_parent(path: &Path) -> Result<PathBuf, String> {
    if let Ok(p) = path.canonicalize() {
        return Ok(p);
    }
    // Lo que no existe (un archivo nuevo, o uno dentro de una carpeta que Claude
    // borró): se sube hasta el primer ancestro que existe, se lo resuelve y se le
    // vuelven a pegar los nombres que faltan.
    let mut missing: Vec<&std::ffi::OsStr> = Vec::new();
    let mut current = path;
    loop {
        // Existe pero no se resuelve = symlink roto: podría apuntar afuera y
        // escribir en él crearía el archivo fuera de los proyectos.
        if current.symlink_metadata().is_ok() {
            return Err(format!("symlink roto: {}", current.display()));
        }
        // `file_name` es None para `..` y `.`: nunca se sube por fuera de la ruta.
        missing.push(current.file_name().ok_or("ruta inválida")?);
        current = current.parent().ok_or("ruta inválida")?;
        if let Ok(base) = current.canonicalize() {
            return Ok(missing.iter().rev().fold(base, |acc, name| acc.join(name)));
        }
    }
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
        if space.roots.iter().chain(space.extra.iter()).any(|r| canonical.starts_with(r)) {
            Ok(original.to_path_buf())
        } else {
            Err(format!("fuera de los proyectos: {}", canonical.display()))
        }
    }

    /// Como `check`, para la raíz de un repo: vale también el que contiene al proyecto.
    pub fn check_repo(&self, path: &str) -> Result<PathBuf, String> {
        self.check(path).or_else(|e| {
            let original = Path::new(path);
            let canonical = original.canonicalize().map_err(|_| e.clone())?;
            let space = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
            if original.is_absolute() && space.repos.contains(&canonical) { Ok(original.to_path_buf()) } else { Err(e) }
        })
    }

    /// El repo es más grande que un proyecto de Jig que vive adentro: su stage no es de uno solo.
    pub fn contains_a_project(&self, repo: &Path) -> bool {
        let repo = repo.to_string_lossy();
        self.check(&repo).is_err() && self.check_repo(&repo).is_ok()
    }

    /// Como `check`, y además acepta los repos seguidos. Usarlo solo para ver y commitear:
    /// descartar, restaurar, escribir y borrar siguen con `check`, que los rechaza.
    pub fn check_followed(&self, path: &str) -> Result<PathBuf, String> {
        self.check(path).or_else(|e| {
            let original = Path::new(path);
            if !original.is_absolute() {
                return Err(e);
            }
            let canonical = canonical_or_parent(original)?;
            let space = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
            if space.followed.values().flatten().any(|r| canonical.starts_with(r)) {
                Ok(original.to_path_buf())
            } else {
                Err(e)
            }
        })
    }

    /// Repo donde se puede stagear y commitear, y si es uno seguido. El que contiene a un proyecto
    /// nunca cuenta como seguido: su stage es de varios proyectos, y se commitea por carpeta.
    pub fn commit_repo(&self, repo: &str) -> Result<(PathBuf, bool), String> {
        if let Ok(own) = self.check_repo(repo) {
            return Ok((own, false));
        }
        let path = self.check_followed(repo)?;
        let canonical = path.canonicalize().map_err(|e| format!("no pude abrir el repo: {e}"))?;
        let space = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
        if space.followed.values().flatten().any(|r| *r == canonical) {
            Ok((path, true))
        } else {
            Err(format!("no es la raíz de un repo: {}", canonical.display()))
        }
    }

    /// Reemplaza los repos seguidos de un proyecto y devuelve los aceptados (ver `can_follow`).
    /// `project`, `repos` y `home` van canónicos.
    pub fn follow(&self, project: &Path, repos: Vec<PathBuf>, home: &Path) -> Result<Vec<PathBuf>, String> {
        let allowed: Vec<PathBuf> = repos.into_iter().filter(|r| can_follow(r, home)).collect();
        let mut space = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
        if !space.roots.iter().any(|r| r == project) {
            return Err(format!("no es un proyecto: {}", project.display()));
        }
        space.followed.insert(project.to_path_buf(), allowed.clone());
        Ok(allowed)
    }

    /// Carpeta de `project` relativa a `repo` ("" = el repo entero). El repo entero solo vale si
    /// todo él es tuyo en Jig; si se llegó por `check_repo`, hay que decir qué parte se toca.
    pub fn scope(&self, repo: &Path, project: Option<&str>) -> Result<String, String> {
        if let Some(project) = project
            && let Ok(rel) = self.check(project)?.strip_prefix(repo)
        {
            return Ok(rel.to_string_lossy().into_owned());
        }
        self.check(&repo.to_string_lossy())
            .map(|_| String::new())
            .map_err(|_| "el proyecto no está dentro de ese repo".into())
    }

    pub fn snapshot(&self) -> Result<PathSpace, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "estado de raíces corrupto")?
            .clone())
    }

    /// Guardar la config rearma las raíces. Lo seguido se conserva, salvo el de los proyectos
    /// que ya no están.
    pub fn replace(&self, space: PathSpace) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|_| "estado de raíces corrupto")?;
        let mut followed = std::mem::take(&mut current.followed);
        followed.retain(|project, _| space.roots.contains(project));
        *current = PathSpace { followed, ..space };
        Ok(())
    }
}

/// Qué repo se puede seguir. La ruta sale de una conversación, no de algo que elegiste: solo
/// dentro del home o en un disco externo, y nunca el home, `~/Library` ni una carpeta oculta
/// directa (`~/.ssh`, `~/.claude`). Una más adentro sí: `~/erp/.wt/rama` es un worktree común.
pub(crate) fn can_follow(repo: &Path, home: &Path) -> bool {
    let Ok(inside_home) = repo.strip_prefix(home) else {
        // `/Volumes/Disco/repo`: el disco entero no.
        return repo.strip_prefix("/Volumes").is_ok_and(|rest| rest.components().count() > 1);
    };
    inside_home.components().next().is_some_and(|first| {
        let name = first.as_os_str().to_string_lossy();
        !name.starts_with('.') && name != "Library"
    })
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

/// Un symlink dentro de un repo no puede agrandar el límite a cualquier lado.
/// Se acepta si apunta dentro de otro proyecto configurado (billing/backend →
/// monorepo/erp/...). Si no, solo dentro del home, sin ser el home, sin
/// contener proyectos y fuera de carpetas sensibles (`~/.ssh`, `~/Library`, …).
fn is_safe_alias_target(target: &Path, home: &Path, projects: &[PathBuf]) -> bool {
    if projects.iter().any(|p| target.starts_with(p)) {
        return true;
    }
    let Ok(inside_home) = target.strip_prefix(home) else {
        return false;
    };
    let is_sensitive = inside_home.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        name.starts_with('.') || name == "Library"
    });
    target != home && !is_sensitive && !projects.iter().any(|p| p.starts_with(target))
}

/// Arma raíces y alias para las carpetas de proyecto que existen.
pub fn build(project_dirs: &[PathBuf], home: &Path) -> PathSpace {
    let mut space = PathSpace::default();
    let canonical_projects: Vec<(PathBuf, PathBuf)> = project_dirs
        .iter()
        .filter_map(|dir| dir.canonicalize().ok().map(|c| (dir.clone(), c)))
        .collect();
    let all: Vec<PathBuf> = canonical_projects.iter().map(|(_, c)| c.clone()).collect();
    for (dir, canonical) in &canonical_projects {
        space.roots.push(canonical.clone());
        // El proyecto mismo pasa por un symlink: la UI usa `dir`, FSEvents `canonical`.
        if dir != canonical {
            space.aliases.push((canonical.clone(), dir.clone()));
        }
        let mut links = Vec::new();
        find_symlinked_dirs(dir, ALIAS_DEPTH, &mut links);
        for link in links {
            match link.canonicalize() {
                Ok(target) if is_safe_alias_target(&target, home, &all) => {
                    space.roots.push(target.clone());
                    space.aliases.push((target, link));
                }
                Ok(target) => eprintln!(
                    "[roots] ignoro el symlink {} → {}: apunta fuera de lo permitido",
                    link.display(),
                    target.display()
                ),
                Err(_) => {}
            }
        }
    }
    space.roots.sort();
    space.roots.dedup();
    // `.git` es carpeta o archivo (worktree): el ancestro más cercano que lo tiene es el repo.
    space.repos = space
        .roots
        .iter()
        .filter_map(|root| root.ancestors().find(|dir| dir.join(".git").exists()).map(Path::to_path_buf))
        // Tu carpeta personal versionada (dotfiles) no es el repo del proyecto: un checkpoint
        // ahí fotografiaría todo el home, `~/.ssh` incluido.
        .filter(|repo| !home.starts_with(repo))
        .collect();
    space.repos.sort();
    space.repos.dedup();
    // Memoria y reglas de Claude: editables desde Jig, pero fuera del watcher
    // (~/.claude/projects se escribe en cada mensaje de cada conversación).
    let claude = home.join(".claude");
    space.extra = ["CLAUDE.md", "rules", "projects", "commands", "skills"]
        .iter()
        .filter_map(|p| claude.join(p).canonicalize().ok())
        .collect();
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
        let roots = Roots(Mutex::new(build(std::slice::from_ref(&dir), &std::env::temp_dir())));
        assert!(roots.check(dir.join("nuevo.txt").to_str().unwrap()).is_ok());
        assert!(roots.check("/etc/hosts").is_err());
        assert!(
            roots
                .check(dir.join("../../etc/hosts").to_str().unwrap())
                .is_err()
        );
        assert!(roots.check("relativo/x").is_err());
        // Archivo dentro de una carpeta que ya no existe (Claude la borró): vale.
        assert!(roots.check(dir.join("borrada/sub/a.ts").to_str().unwrap()).is_ok());
        // Pero no se puede escapar a través de una carpeta que no existe.
        assert!(roots.check(dir.join("noexiste/../../../etc/x").to_str().unwrap()).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_project_inside_a_repo_can_use_its_git_but_not_its_files() {
        let mono = temp("mono");
        let project = mono.join("apps/web");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir(mono.join(".git")).unwrap();
        let path = |p: &Path| p.to_string_lossy().into_owned();
        // `~/.git` (dotfiles) no cuenta como repo del proyecto.
        let as_home = Roots(Mutex::new(build(std::slice::from_ref(&project), &mono)));
        assert!(as_home.check_repo(&path(&mono)).is_err());

        let roots = Roots(Mutex::new(build(std::slice::from_ref(&project), Path::new("/Users/x"))));
        assert_eq!(roots.check_repo(&path(&mono)).unwrap(), mono);
        assert!(roots.check_repo(&path(&project)).is_ok());
        assert!(roots.check(&path(&mono)).is_err(), "el resto del monorepo no se lee ni se escribe");
        assert!(roots.check_repo(&path(&mono.join("apps"))).is_err(), "solo la raíz del repo");
        assert!(roots.check_repo("/etc").is_err());
        // Sobre el repo contenedor siempre hay que decir qué carpeta: nunca es "todo".
        assert_eq!(roots.scope(&mono, Some(&path(&project))).unwrap(), "apps/web");
        assert!(roots.scope(&mono, None).is_err());
        assert_eq!(roots.scope(&project, None).unwrap(), "");
        let other = temp("otro");
        let both = Roots(Mutex::new(build(&[project.clone(), other.clone()], Path::new("/Users/x"))));
        assert!(both.scope(&mono, Some(&path(&other))).is_err(), "otro proyecto no habilita el repo entero");
        fs::remove_dir_all(&other).unwrap();
        fs::remove_dir_all(&mono).unwrap();
    }

    #[test]
    fn only_normal_folders_can_be_followed() {
        let ok = |p: &str| can_follow(Path::new(p), Path::new("/Users/x"));
        assert!(ok("/Users/x/dev/erp/.wt/rama"));
        assert!(ok("/Volumes/Disco/repo"));
        for bad in ["/", "/Users", "/Users/x", "/Users/x/.ssh", "/Users/x/.claude/skills/a", "/Users/x/Library/a"] {
            assert!(!ok(bad), "{bad}");
        }
        for bad in ["/Users/otra/repo", "/private/tmp/repo", "/etc", "/Volumes/Disco"] {
            assert!(!ok(bad), "{bad}");
        }
    }

    #[test]
    fn a_followed_repo_is_only_valid_where_it_was_allowed() {
        let base = temp("follow");
        let (project, worktree) = (base.join("web"), base.join("worktrees/rama"));
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&worktree).unwrap();
        let path = |p: &Path| p.to_string_lossy().into_owned();
        let file = path(&worktree.join("a.ts"));
        let roots = Roots(Mutex::new(build(std::slice::from_ref(&project), &base)));
        assert!(roots.check_followed(&file).is_err(), "todavía no se sigue");

        let accepted = roots.follow(&project, vec![worktree.clone(), base.clone()], &base).unwrap();
        assert_eq!(accepted, [worktree.clone()], "el home no se sigue");
        assert!(roots.check_followed(&file).is_ok());
        assert!(roots.check_followed(&path(&worktree.join("../otra/a.ts"))).is_err());
        // Descartar, restaurar, escribir y borrar pasan por estos: siguen cerrados.
        assert!(roots.check(&file).is_err());
        assert!(roots.check_repo(&path(&worktree)).is_err());
        assert!(roots.scope(&worktree, None).is_err());
        assert!(roots.follow(&worktree, vec![], &base).is_err(), "solo un proyecto sigue repos");
        // Commitear: en la raíz del repo seguido, no en una carpeta de adentro.
        assert_eq!(roots.commit_repo(&path(&worktree)).unwrap(), (worktree.clone(), true));
        assert_eq!(roots.commit_repo(&path(&project)).unwrap(), (project.clone(), false));
        fs::create_dir(worktree.join("src")).unwrap();
        assert!(roots.commit_repo(&path(&worktree.join("src"))).is_err());
        assert!(roots.commit_repo(&path(&base)).is_err());

        // Guardar la config no los pierde; quitar el proyecto, sí.
        roots.replace(build(std::slice::from_ref(&project), &base)).unwrap();
        assert!(roots.check_followed(&file).is_ok());
        roots.replace(build(&[], &base)).unwrap();
        assert!(roots.check_followed(&file).is_err());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn symlinked_dirs_become_roots_and_aliases() {
        let base = temp("alias");
        let project = base.join("billing");
        let real = base.join("erp/billing-backend");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(real.join("src")).unwrap();
        symlink(&real, project.join("backend")).unwrap();

        let space = build(std::slice::from_ref(&project), &base);
        assert!(space.roots.contains(&real));
        let roots = Roots(Mutex::new(space.clone()));
        // Se valida por la ruta real pero se devuelve la ruta visible.
        let visible = project.join("backend/src/a.rs");
        assert_eq!(roots.check(visible.to_str().unwrap()).unwrap(), visible);
        let mapped = with_aliases(&real.join("src/a.rs"), &space.aliases);
        assert_eq!(mapped, vec![real.join("src/a.rs"), visible]);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn rejects_unsafe_alias_targets_and_dangling_links() {
        let home = Path::new("/Users/x");
        let projects = vec![PathBuf::from("/Users/x/Documents/api")];
        assert!(!is_safe_alias_target(Path::new("/"), home, &projects));
        assert!(!is_safe_alias_target(home, home, &projects));
        assert!(!is_safe_alias_target(Path::new("/Users/x/Documents"), home, &projects));
        assert!(!is_safe_alias_target(Path::new("/etc"), home, &projects));
        assert!(is_safe_alias_target(Path::new("/Users/x/Documents/erp/back"), home, &projects));
        assert!(!is_safe_alias_target(Path::new("/Users/x/.ssh"), home, &projects));
        assert!(!is_safe_alias_target(Path::new("/Users/x/Library/Keychains"), home, &projects));
        // Dentro de otro proyecto siempre vale (aunque tenga un punto en la ruta).
        assert!(is_safe_alias_target(Path::new("/Users/x/Documents/api/.github"), home, &projects));

        let base = temp("dangling");
        symlink("/no/existe/nunca", base.join("roto")).unwrap();
        let roots = Roots(Mutex::new(build(std::slice::from_ref(&base), &base)));
        assert!(roots.check(base.join("roto").to_str().unwrap()).is_err());
        fs::remove_dir_all(&base).unwrap();
    }
}
