//! Menú propio de macOS. El menú por defecto de Tauri trae "Cerrar ventana" con
//! ⌘W: por costumbre de editor, cerraba la ventana entera. Acá ⌘W no tiene ítem
//! nativo y llega al webview, que cierra la pestaña del editor.
use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{App, Emitter, Manager};

/// Evento que recibe el frontend cuando se elige un ítem propio del menú.
pub const MENU_EVENT: &str = "jig://menu";

pub fn install(app: &App) -> tauri::Result<()> {
    let settings = MenuItemBuilder::with_id("settings", "Ajustes…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let about = PredefinedMenuItem::about(app, Some("Acerca de Jig"), Some(AboutMetadata::default()))?;

    let app_menu = SubmenuBuilder::new(app, "Jig")
        .item(&about)
        .separator()
        .item(&settings)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    // Edición: sin estos ítems, ⌘C/⌘V/⌘Z no llegan a los inputs del webview.
    let edit_menu = SubmenuBuilder::new(app, "Edición")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window_menu = SubmenuBuilder::new(app, "Ventana")
        .minimize()
        .maximize()
        .separator()
        .fullscreen()
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &edit_menu, &window_menu])
        .build()?;
    app.set_menu(menu)?;

    app.on_menu_event(|handle, event| {
        if event.id() == "settings"
            && let Err(e) = handle.emit(MENU_EVENT, "settings")
        {
            eprintln!("[menu] no pude avisar al frontend: {e}");
        }
    });
    Ok(())
}

/// Cerrar la ventana la oculta: las terminales (y los `claude`) siguen vivos y
/// el ícono del Dock la vuelve a mostrar. ⌘Q sí cierra todo.
pub fn show_main_window(handle: &tauri::AppHandle) {
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}
