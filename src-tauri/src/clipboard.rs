//! Rutas de los archivos copiados en Finder (⌘C). El WebView no le da a JS la ruta de un
//! archivo pegado, así que la leemos del NSPasteboard con JXA (sin dependencias nuevas).

use std::process::Command;

/// Devuelve un JSON con las rutas de las URLs de archivo del portapapeles (`[]` si no hay).
const READ_FILE_URLS: &str = r#"
ObjC.import("AppKit");
const urls = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($([$.NSURL]), $({}));
const out = [];
for (let i = 0; urls && i < urls.count; i++) {
  const u = urls.objectAtIndex(i);
  if (u.isFileURL) out.push(ObjC.unwrap(u.path));
}
JSON.stringify(out);
"#;

#[tauri::command]
pub async fn clipboard_file_paths() -> Result<Vec<String>, String> {
    crate::git::blocking(|| {
        let out = Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", READ_FILE_URLS])
            .output()
            .map_err(|e| format!("no pude leer el portapapeles: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "no pude leer el portapapeles: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        serde_json::from_slice(&out.stdout).map_err(|e| format!("portapapeles ilegible: {e}"))
    })
    .await
}
