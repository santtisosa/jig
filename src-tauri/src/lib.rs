mod pty;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(pty::PtyState::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill
        ])
        .build(tauri::generate_context!())
        .expect("error al iniciar Jig")
        .run(|app, event| {
            // Sin esto, cerrar Jig deja `claude` y `factory` corriendo huérfanos.
            if let RunEvent::Exit = event {
                app.state::<pty::PtyState>().kill_all();
            }
        });
}
