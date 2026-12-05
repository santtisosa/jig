//! Árbol de archivos (respeta .gitignore) y lectura/escritura, siempre dentro
//! de las raíces de la config.
use std::fs;

use ignore::WalkBuilder;
use serde::Serialize;
use tauri::State;

use crate::roots::Roots;
use crate::watch::is_noise_dir;

/// Tope de archivos para el quick open (⌘P): repos enormes no congelan la UI.
const MAX_LISTED_FILES: usize = 30_000;

/// Monaco no abre archivos más grandes que esto (edge case del spec).
const MAX_EDITABLE_BYTES: u64 = 1024 * 1024;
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
            // `path().is_dir()` sigue symlinks (feedlot/backend → erp/feedlot-backend).
            is_dir: e.path().is_dir(),
        })
        .collect();
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(entries)
}

/// Todos los archivos del proyecto (respetando .gitignore y siguiendo symlinks),
/// como rutas relativas, para el buscador de archivos.
#[tauri::command]
pub async fn list_files(roots: State<'_, Roots>, path: String) -> Result<Vec<String>, String> {
    let dir = roots.check(&path)?;
    let files = WalkBuilder::new(&dir)
        .hidden(false)
        .follow_links(true)
        .filter_entry(|e| !is_noise_dir(&e.file_name().to_string_lossy()))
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
}

#[tauri::command]
pub async fn read_file(roots: State<'_, Roots>, path: String) -> Result<String, String> {
    let file = roots.check(&path)?;
    let size = fs::metadata(&file)
        .map_err(|e| format!("no pude leer: {e}"))?
        .len();
    if size > MAX_EDITABLE_BYTES {
        return Err("el archivo pesa más de 1 MB: no se abre en el editor".into());
    }
    let bytes = fs::read(&file).map_err(|e| format!("no pude leer: {e}"))?;
    if bytes.iter().take(BINARY_SNIFF_BYTES).any(|b| *b == 0) {
        return Err("archivo binario: no se abre en el editor".into());
    }
    String::from_utf8(bytes).map_err(|_| "no es UTF-8: no se abre en el editor".into())
}

#[tauri::command]
pub async fn write_file(roots: State<'_, Roots>, path: String, text: String) -> Result<(), String> {
    let file = roots.check(&path)?;
    fs::write(&file, text).map_err(|e| format!("no pude guardar: {e}"))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    #[test]
    fn symlinked_dirs_count_as_dirs() {
        let base = std::env::temp_dir().join(format!("jig-fs-{}", std::process::id()));
        std::fs::create_dir_all(base.join("real")).unwrap();
        symlink(base.join("real"), base.join("link")).unwrap();
        assert!(base.join("link").is_dir());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
