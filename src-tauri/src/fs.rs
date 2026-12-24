//! Árbol de archivos (respeta .gitignore) y lectura/escritura, siempre dentro
//! de las raíces de la config.
use std::fs;
use std::io::Write;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use ignore::WalkBuilder;
use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::watch::is_noise_dir;

/// Tope de archivos para el quick open (⌘P): repos enormes no congelan la UI.
const MAX_LISTED_FILES: usize = 30_000;

/// Monaco no abre archivos más grandes que esto (edge case del spec).
pub const MAX_EDITABLE_BYTES: u64 = 1024 * 1024;
/// Bytes que se miran para detectar un binario (un NUL = binario, como git).
const BINARY_SNIFF_BYTES: usize = 8000;

#[derive(Debug, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// Hijos directos de `path`: carpetas primero, después por nombre.
/// El árbol se carga carpeta por carpeta al expandir (repos grandes).
#[tauri::command]
pub async fn list_dir(roots: State<'_, Roots>, path: String) -> Result<Vec<DirEntry>, String> {
    let dir = roots.check(&path)?;
    blocking(move || {
        let mut entries: Vec<DirEntry> = WalkBuilder::new(&dir)
            .max_depth(Some(1))
            .hidden(false)
            .filter_entry(|e| !is_noise_dir(&e.file_name().to_string_lossy()))
            .build()
            .filter_map(Result::ok)
            .filter(|e| e.depth() == 1)
            .map(|e| DirEntry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: e.path().to_string_lossy().into_owned(),
                // `path().is_dir()` sigue symlinks (billing/backend → erp/billing-backend).
                is_dir: e.path().is_dir(),
            })
            .collect();
        entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
        Ok(entries)
    })
    .await
}

/// Todos los archivos del proyecto (respetando .gitignore), como rutas
/// relativas, para el buscador. Sigue symlinks solo si apuntan dentro de las raíces.
#[tauri::command]
pub async fn list_files(roots: State<'_, Roots>, path: String) -> Result<Vec<String>, String> {
    let dir = roots.check(&path)?;
    let allowed = roots.snapshot()?.roots;
    blocking(move || {
        let files = WalkBuilder::new(&dir)
            .hidden(false)
            .follow_links(true)
            .filter_entry(move |e| {
                if is_noise_dir(&e.file_name().to_string_lossy()) {
                    return false;
                }
                if !e.path_is_symlink() {
                    return true;
                }
                e.path()
                    .canonicalize()
                    .is_ok_and(|real| allowed.iter().any(|r| real.starts_with(r)))
            })
            .build()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
            .filter_map(|e| {
                e.path()
                    .strip_prefix(&dir)
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned())
            })
            .take(MAX_LISTED_FILES)
            .collect();
        Ok(files)
    })
    .await
}

#[tauri::command]
pub async fn read_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check_followed(&path)?;
    blocking(move || {
        let size = fs::metadata(&file)
            .map_err(|e| format!("no pude leer: {e}"))?
            .len();
        if size > MAX_EDITABLE_BYTES {
            return Err("el archivo pesa más de 1 MB: no se abre en el editor".into());
        }
        let bytes = fs::read(&file).map_err(|e| format!("no pude leer: {e}"))?;
        editable_text(bytes)
    })
    .await
}

/// Bytes → texto para Monaco, con los mismos límites para disco e historial
/// (el frontend reconoce estos mensajes y muestra un aviso en vez del editor).
pub fn editable_text(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() as u64 > MAX_EDITABLE_BYTES {
        return Err("el archivo pesa más de 1 MB: no se abre en el editor".into());
    }
    if bytes.iter().take(BINARY_SNIFF_BYTES).any(|b| *b == 0) {
        return Err("archivo binario: no se abre en el editor".into());
    }
    String::from_utf8(bytes).map_err(|_| "no es UTF-8: no se abre en el editor".into())
}

fn tmp_counter() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// Guardado atómico: temporal en la misma carpeta + rename. Un disco lleno o un
/// corte a mitad nunca deja el archivo truncado. Se escribe sobre el destino real
/// (si es symlink, el link queda intacto) y se conservan sus permisos.
pub(crate) fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    let target = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let dir = target.parent().ok_or("ruta inválida")?;
    let name = target.file_name().ok_or("ruta inválida")?.to_string_lossy();
    // Nombre único + create_new (O_EXCL): un symlink plantado con ese nombre en el
    // repo no se sigue; si existe algo, falla en vez de escribir afuera.
    let tmp = dir.join(format!(".{name}.{}-{}.jig-tmp", std::process::id(), tmp_counter()));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        if let Ok(meta) = fs::metadata(&target) {
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, &target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| format!("no pude guardar: {e}"))
}

#[tauri::command]
pub async fn write_file(roots: State<'_, Roots>, path: String, text: String) -> Result<(), String> {
    let file = roots.check(&path)?;
    blocking(move || write_atomic(&file, &text)).await
}

/// Renombrar o borrar la carpeta de un proyecto (o una que contiene otro) lo dejaría roto en
/// Jig. Un symlink sí se puede: se toca el link, no su destino.
fn ensure_movable(path: &Path, protected: &[PathBuf]) -> Result<(), String> {
    let meta = path.symlink_metadata().map_err(|_| "ya no existe".to_string())?;
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    let canonical = path.canonicalize().map_err(|e| format!("no pude leer: {e}"))?;
    if protected.iter().any(|root| root.starts_with(&canonical)) {
        return Err("es la carpeta de un proyecto, o contiene una".into());
    }
    Ok(())
}

fn create_entry(path: &Path, is_dir: bool) -> Result<(), String> {
    let parent = path.parent().ok_or("ruta inválida")?;
    let result = fs::create_dir_all(parent).and_then(|()| {
        if is_dir {
            fs::create_dir(path)
        } else {
            // create_new: si ya existe falla, nunca lo vacía.
            fs::OpenOptions::new().write(true).create_new(true).open(path).map(drop)
        }
    });
    result.map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => "ya existe algo con ese nombre".into(),
        _ => format!("no pude crear: {e}"),
    })
}

fn rename_entry(from: &Path, to: &Path) -> Result<(), String> {
    let source = from.symlink_metadata().map_err(|_| "ya no existe".to_string())?;
    // `rename` pisa el destino sin avisar. El mismo inodo es `foo` → `Foo`: en macOS el disco
    // no distingue mayúsculas y el "destino" es el propio archivo.
    if let Ok(target) = to.symlink_metadata()
        && (target.dev(), target.ino()) != (source.dev(), source.ino())
    {
        return Err("ya existe algo con ese nombre".into());
    }
    fs::rename(from, to).map_err(|e| format!("no pude renombrar: {e}"))
}

/// Crea un archivo vacío o una carpeta, con las carpetas intermedias que falten.
#[tauri::command]
pub async fn create_path(roots: State<'_, Roots>, path: String, is_dir: bool) -> Result<(), String> {
    let path = roots.check(&path)?;
    blocking(move || create_entry(&path, is_dir)).await
}

#[tauri::command]
pub async fn rename_path(roots: State<'_, Roots>, from: String, to: String) -> Result<(), String> {
    let (from, to) = (roots.check(&from)?, roots.check(&to)?);
    let protected = roots.snapshot()?.roots;
    blocking(move || {
        ensure_movable(&from, &protected)?;
        rename_entry(&from, &to)
    })
    .await
}

/// A la Papelera: nunca se borra del todo.
#[tauri::command]
pub async fn trash_path(roots: State<'_, Roots>, path: String) -> Result<(), String> {
    let path = roots.check(&path)?;
    let protected = roots.snapshot()?.roots;
    blocking(move || {
        ensure_movable(&path, &protected)?;
        crate::macos::move_to_trash(&path).map(drop)
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    #[test]
    fn create_and_rename_never_overwrite() {
        let base = std::env::temp_dir().join(format!("jig-entries-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (a, b) = (base.join("sub/a.txt"), base.join("sub/b.txt"));
        super::create_entry(&a, false).unwrap();
        std::fs::write(&a, "a").unwrap();
        assert!(super::create_entry(&a, false).is_err());
        assert!(super::create_entry(&base.join("sub"), true).is_err());
        std::fs::write(&b, "b").unwrap();
        assert!(super::rename_entry(&a, &b).is_err());
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "b");
        // Solo mayúsculas: se puede aunque el disco no las distinga.
        super::rename_entry(&a, &base.join("sub/A.txt")).unwrap();
        let names: Vec<_> = std::fs::read_dir(base.join("sub")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert!(names.contains(&"A.txt".into()) && !names.contains(&"a.txt".into()));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn project_folders_cannot_be_moved() {
        let base = std::env::temp_dir().canonicalize().unwrap().join(format!("jig-movable-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let project = base.join("mono/app");
        std::fs::create_dir_all(project.join("src")).unwrap();
        symlink(&project, base.join("link")).unwrap();
        let protected = [project.clone()];
        assert!(super::ensure_movable(&project, &protected).is_err());
        assert!(super::ensure_movable(&base.join("mono"), &protected).is_err());
        assert!(super::ensure_movable(&project.join("src"), &protected).is_ok());
        assert!(super::ensure_movable(&base.join("link"), &protected).is_ok());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn atomic_write_keeps_symlink_and_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("jig-write-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let real = base.join("real.sh");
        std::fs::write(&real, "viejo").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&real, base.join("link.sh")).unwrap();
        super::write_atomic(&base.join("link.sh"), "nuevo").unwrap();
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "nuevo");
        assert!(std::fs::symlink_metadata(base.join("link.sh")).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o755);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn symlinked_dirs_count_as_dirs() {
        let base = std::env::temp_dir().join(format!("jig-fs-{}", std::process::id()));
        std::fs::create_dir_all(base.join("real")).unwrap();
        symlink(base.join("real"), base.join("link")).unwrap();
        assert!(base.join("link").is_dir());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
