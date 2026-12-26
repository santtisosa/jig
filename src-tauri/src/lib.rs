mod accounts;
mod bots;
mod checkpoints;
mod ci;
mod cloudrun;
mod deps;
mod docker;
mod edited_repos;
mod issues;
mod mcp;
mod otel;
mod ports;
mod claude_agents;
mod claude_bridge;
mod claude_stats;
mod claude_assets;
mod claude_memory;
mod clipboard;
mod codex_sessions;
mod config;
mod fs;
mod git;
mod git_ops;
mod global_hooks;
mod harness;
mod harness_proc;
mod harness_ship;
mod herdr;
mod github;
mod macos;
mod menu;
mod profile;
mod pty;
mod roots;
mod search;
mod sessions;
mod tasks;
mod tools;
mod tunnel;
mod warp_import;
mod watch;

use tauri::{Manager, RunEvent, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(pty::PtyState::default())
        .manage(roots::Roots::default())
        .manage(edited_repos::Edited::default())
        .manage(watch::WatchState::default())
        .manage(claude_bridge::BridgeState::default())
        .manage::<harness::HarnessState>(std::sync::Arc::new(harness::Harness::load()))
        .manage::<tunnel::Tunnels>(std::sync::Arc::new(tunnel::TunnelState::default()))
        .setup(|app| {
            macos::disable_press_and_hold();
            // Corridas que sobrevivieron a un Jig que se cayó: se siguen hasta que terminen.
            harness::watch_orphans(&app.state::<harness::HarnessState>());
            // Túneles que quedaron de una sesión que no cerró bien: se cortan.
            tunnel::reap_orphans();
            // Receptor de telemetría local: las sesiones de claude lanzadas desde Jig le mandan sus eventos.
            otel::start(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64));
            // Antes de cualquier terminal: `claude --settings` exige que el archivo exista.
            if let Some(dir) = claude_bridge::bridge_dir()
                && let Err(e) = claude_bridge::install(&dir)
            {
                eprintln!("[bridge] sin puente con Claude: {e}");
            }
            // Hooks globales ya instalados: al día con esta versión de Jig.
            global_hooks::refresh();
            Ok(menu::install(app)?)
        })
        .on_window_event(|window, event| {
            // Cerrar la ventana = ocultarla: las terminales siguen vivas (ver menu.rs).
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(e) = window.hide() {
                    eprintln!("[jig] no pude ocultar la ventana: {e}");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            tools::installed_browsers,
            bots::bot_load,
            bots::bot_save,
            bots::bot_grant_dir,
            bots::bot_duplicate,
            accounts::accounts_list,
            accounts::accounts_add,
            accounts::accounts_set_active,
            clipboard::clipboard_file_paths,
            clipboard::clipboard_write,
            checkpoints::checkpoint_create,
            checkpoints::checkpoint_list,
            checkpoints::checkpoint_restore,
            checkpoints::checkpoint_turn,
            claude_assets::claude_commands,
            claude_memory::claude_memory,
            config::load_config,
            config::save_config,
            config::config_file_path,
            profile::get_profile,
            profile::log_frontend,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_flow,
            pty::pty_kill,
            herdr::herdr_stop_all,
            herdr::herdr_statuses,
            codex_sessions::agent_conversation,
            codex_sessions::agent_conversation_exists,
            codex_sessions::codex_installed,
            codex_sessions::codex_logged_in,
            claude_bridge::bridge_replay,
            herdr::herdr_prune,
            pty::pty_foreground,
            git::git_status,
            edited_repos::git_followed,
            git::git_head_file,
            git::git_index_file,
            git_ops::git_stage,
            git_ops::git_unstage,
            git_ops::git_discard,
            git_ops::git_commit,
            git_ops::git_push,
            git_ops::git_pull,
            git_ops::git_branches,
            git_ops::git_switch,
            git_ops::git_worktree_add,
            git_ops::git_worktree_remove,
            git_ops::git_file_log,
            git_ops::git_file_at,
            git_ops::ai_commit_message,
            github::github_summary,
            github::github_pr,
            watch::watch_start,
            claude_bridge::claude_bridge_start,
            claude_bridge::bridge_roster,
            global_hooks::global_hooks_status,
            global_hooks::global_hooks_install,
            global_hooks::global_hooks_uninstall,
            claude_stats::claude_stats,
            claude_agents::claude_agents,
            harness::harness_watch,
            harness::harness_start,
            harness::harness_stop,
            harness::harness_followup,
            harness::harness_done,
            harness::harness_discard,
            harness_ship::harness_commit,
            harness_ship::harness_merge,
            harness_ship::harness_open_pr,
            harness_ship::harness_review,
            harness_ship::harness_pr_state,
            ports::listening_ports,
            ports::kill_port,
            ci::ci_runs,
            docker::docker_containers,
            tunnel::tunnel_start,
            otel::otel_summary,
            ports::port_screenshot,
            tunnel::tunnel_stop,
            tunnel::tunnel_list,
            docker::docker_action,
            docker::docker_logs,
            ci::ci_failed_log,
            ci::ci_rerun_failed,
            issues::github_issues,
            deps::deps_outdated,
            deps::deps_audit,
            cloudrun::cloudrun_targets,
            cloudrun::cloudrun_status,
            cloudrun::cloudrun_logs,
            cloudrun::gcloud_projects,
            mcp::mcp_servers,
            mcp::mcp_health,
            mcp::mcp_remove,
            mcp::mcp_add,
            fs::list_dir,
            fs::list_files,
            search::search_text,
            sessions::claude_sessions,
            sessions::claude_chats,
            tasks::detect_tasks,
            fs::read_file,
            fs::write_file,
            fs::create_path,
            fs::rename_path,
            fs::trash_path
        ])
        .build(tauri::generate_context!())
        .expect("error al iniciar Jig")
        .run(|app, event| match event {
            // Clic en el Dock con la ventana oculta: volver a mostrarla.
            RunEvent::Reopen { .. } => menu::show_main_window(app),
            // Sin esto, cerrar Jig deja `claude` y `factory` corriendo huérfanos.
            RunEvent::Exit => {
                app.state::<pty::PtyState>().kill_all();
                app.state::<harness::HarnessState>().kill_all();
                app.state::<tunnel::Tunnels>().kill_all();
            }
            _ => {}
        });
}
