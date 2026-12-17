//! Ajustes de macOS que Jig fija para sí mismo al arrancar.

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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn press_and_hold_reads_as_off_after_registering() {
        use objc2_foundation::{NSUserDefaults, ns_string};
        super::disable_press_and_hold();
        // Sin un `defaults write` tuyo que lo prenda, lo registrado es lo que se lee.
        assert!(!NSUserDefaults::standardUserDefaults().boolForKey(ns_string!("ApplePressAndHoldEnabled")));
    }
}
