//! Árbol de archivos (respeta .gitignore) y lectura/escritura, siempre dentro
//! de las raíces de la config.
use std::fs;
use std::io::Write;
use std::path::Path;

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
    let file = roots.check(&path)?;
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

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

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
