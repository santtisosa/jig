//! Lo que Jig le pide directo a macOS: ajustes propios al arrancar y la Papelera.

/// Mantener una letra apretada la repite (como en Terminal, iTerm y VS Code) en vez de abrir
/// el menú de acentos: en una terminal se mantiene `j`, `l` o `e` para moverse o borrar.
/// `registerDefaults` es el valor de último recurso: no se guarda en disco y cualquier
/// `defaults write` tuyo (de la app o global) le gana.
#[cfg(target_os = "macos")]
pub fn disable_press_and_hold() {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSDictionary, NSNumber, NSUserDefaults, ns_string};

    let off = NSNumber::new_bool(false);
    let value: &AnyObject = &off;
    let defaults = NSDictionary::from_slices(&[ns_string!("ApplePressAndHoldEnabled")], &[value]);
    // SAFETY: el diccionario es NSString → NSNumber, un valor válido de preferencias.
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&defaults) };
}

#[cfg(not(target_os = "macos"))]
pub fn disable_press_and_hold() {}

/// Manda a la Papelera (se recupera desde Finder) y devuelve dónde quedó. Un symlink se
/// manda él, no su destino.
#[cfg(target_os = "macos")]
pub fn move_to_trash(path: &std::path::Path) -> Result<Option<String>, String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let text = path.to_str().ok_or("la ruta no es UTF-8")?;
    // Corre en un hilo del pool de Rust: sin esto, lo que Cocoa libera "después" no se libera.
    objc2::rc::autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath(&NSString::from_str(text));
        let mut trashed = None;
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, Some(&mut trashed))
            .map_err(|e| format!("no pude mandarlo a la Papelera: {}", e.localizedDescription()))?;
        Ok(trashed.and_then(|u| u.path()).map(|p| p.to_string()))
    })
}

#[cfg(not(target_os = "macos"))]
pub fn move_to_trash(_path: &std::path::Path) -> Result<Option<String>, String> {
    Err("la Papelera solo está en macOS".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// Usa la Papelera de verdad: se corre a mano con `--ignored` y limpia lo suyo.
    #[test]
    #[ignore]
    fn trash_moves_the_file_and_says_where() {
        let file = std::env::temp_dir().join(format!("jig-trash-{}.txt", std::process::id()));
        std::fs::write(&file, "hola").unwrap();
        let trashed = super::move_to_trash(&file).unwrap().expect("ruta en la Papelera");
        assert!(!file.exists());
        assert!(trashed.contains(".Trash"), "{trashed}");
        assert!(super::move_to_trash(&file).is_err());
        std::fs::remove_file(trashed).unwrap();
    }

    #[test]
    fn press_and_hold_reads_as_off_after_registering() {
        use objc2_foundation::{NSUserDefaults, ns_string};
        super::disable_press_and_hold();
        // Sin un `defaults write` tuyo que lo prenda, lo registrado es lo que se lee.
        assert!(!NSUserDefaults::standardUserDefaults().boolForKey(ns_string!("ApplePressAndHoldEnabled")));
    }
}
