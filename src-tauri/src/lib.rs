mod config;
mod fs;
mod git;
mod profile;
mod pty;
mod roots;
mod warp_import;
mod watch;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(pty::PtyState::default())
        .manage(roots::Roots::default())
        .manage(watch::WatchState::default())
        .invoke_handler(tauri::generate_handler![
            config::load_config,
            config::save_config,
            config::config_file_path,
            profile::get_profile,
            profile::log_frontend,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            git::git_status,
            git::git_head_file,
            watch::watch_start,
            fs::list_dir,
            fs::list_files,
            fs::read_file,
            fs::write_file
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
