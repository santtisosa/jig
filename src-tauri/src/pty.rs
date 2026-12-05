//! Terminales: una PTY por sesión. La salida viaja en bytes crudos por un
//! `Channel<InvokeResponseBody>` y llega a JS como `ArrayBuffer`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

const READ_BUFFER_BYTES: usize = 8192;
const FALLBACK_SHELL: &str = "/bin/zsh";

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState {
    sessions: Mutex<HashMap<u32, PtySession>>,
    next_id: AtomicU32,
}

impl PtyState {
    /// Mata todas las sesiones. Se llama al salir de la app.
    pub fn kill_all(&self) {
        let Ok(mut sessions) = self.sessions.lock() else {
            eprintln!("[pty] lock envenenado al salir; no se pudieron matar las sesiones");
            return;
        };
        for (id, mut session) in sessions.drain() {
            if let Err(e) = session.child.kill() {
                eprintln!("[pty] no se pudo matar la sesión {id}: {e}");
            }
        }
    }
}

fn to_err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

/// Una app abierta desde el Dock no hereda el PATH de zsh: el shell de login
/// interactivo (`-l -i`) carga .zprofile/.zshrc, y ahí vive `~/.local/bin`.
fn login_shell(cwd: &Path) -> CommandBuilder {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| FALLBACK_SHELL.to_string());
    let mut cmd = CommandBuilder::new(shell);
    cmd.args(["-l", "-i"]);
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd
}

/// Lee la PTY en un hilo propio (el reader es bloqueante) y reenvía cada chunk.
fn pump_output(mut reader: Box<dyn Read + Send>, on_data: Channel<InvokeResponseBody>, id: u32) {
    // ponytail: un send por read; juntar chunks (~4 ms) si xterm se atraganta con salidas enormes
    let mut buf = [0u8; READ_BUFFER_BYTES];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if let Err(e) = on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())) {
                    eprintln!("[pty {id}] el frontend dejó de escuchar: {e}");
                    break;
                }
            }
            // En macOS, cuando el proceso termina, read devuelve EIO: es el fin normal.
            Err(e) => {
                eprintln!("[pty {id}] fin de lectura: {e}");
                break;
            }
        }
    }
}

#[tauri::command]
pub fn pty_spawn(
    state: State<'_, PtyState>,
    cwd: String,
    cols: u16,
    rows: u16,
    startup: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let cwd = Path::new(&cwd);
    if !cwd.is_dir() {
        return Err(format!("la carpeta no existe: {}", cwd.display()));
    }

    let pair = native_pty_system().openpty(pty_size(cols, rows)).map_err(to_err)?;
    let child = pair.slave.spawn_command(login_shell(cwd)).map_err(to_err)?;
    // El hijo tiene su copia del slave; soltar la nuestra hace que read() termine cuando el hijo sale.
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().map_err(to_err)?;
    let mut writer = pair.master.take_writer().map_err(to_err)?;
    if let Some(command) = startup {
        // La TTY guarda el input hasta que el shell termina de cargar.
        writer.write_all(format!("{command}\r").as_bytes()).map_err(to_err)?;
    }

    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    thread::spawn(move || pump_output(reader, on_data, id));

    let session = PtySession { master: pair.master, writer, child };
    state.sessions.lock().map_err(to_err)?.insert(id, session);
    Ok(id)
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(to_err)?;
    let session = sessions.get_mut(&id).ok_or(format!("sesión {id} inexistente"))?;
    session.writer.write_all(data.as_bytes()).map_err(to_err)?;
    session.writer.flush().map_err(to_err)
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(to_err)?;
    let session = sessions.get(&id).ok_or(format!("sesión {id} inexistente"))?;
    session.master.resize(pty_size(cols, rows)).map_err(to_err)
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyState>, id: u32) -> Result<(), String> {
    let removed = state.sessions.lock().map_err(to_err)?.remove(&id);
    match removed {
        Some(mut session) => session.child.kill().map_err(to_err),
        None => Ok(()), // ya estaba cerrada: matar dos veces no es un error
    }
}
