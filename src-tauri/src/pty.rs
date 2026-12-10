//! Terminales: una PTY por sesión. La salida viaja en bytes crudos por un
//! `Channel<InvokeResponseBody>` y llega a JS como `ArrayBuffer`.

use crate::claude_bridge;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, mpsc};
use std::sync::atomic::{AtomicU32, Ordering};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

const READ_BUFFER_BYTES: usize = 8192;
const FALLBACK_SHELL: &str = "/bin/zsh";

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    /// Escribir en la PTY puede bloquear (si nadie lee y la cola de la tty se
    /// llena): lo hace un hilo propio. Soltar el Sender termina ese hilo.
    input: mpsc::Sender<Vec<u8>>,
    child: Box<dyn Child + Send + Sync>,
}

fn spawn_writer(mut writer: Box<dyn Write + Send>, id: u32) -> mpsc::Sender<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        for chunk in rx {
            if let Err(e) = writer.write_all(&chunk).and_then(|_| writer.flush()) {
                eprintln!("[pty {id}] no pude escribir: {e}");
                break;
            }
        }
    });
    tx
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
        // En paralelo: cada kill puede esperar ~250 ms a que el proceso salga.
        let handles: Vec<_> = sessions
            .drain()
            .map(|(id, session)| thread::spawn(move || kill_session(id, session)))
            .collect();
        for handle in handles {
            let _ = handle.join();
        }
    }
}

/// `Child::kill` manda SIGHUP y espera hasta ~250 ms antes de SIGKILL.
fn kill_session(id: u32, mut session: PtySession) {
    if let Err(e) = session.child.kill() {
        eprintln!("[pty] no se pudo matar la sesión {id}: {e}");
    }
}

fn to_err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Carpeta donde Claude Code guarda las conversaciones de `cwd`: cada carácter
/// no alfanumérico ASCII (incluida la ñ) pasa a `-`.
fn claude_sessions_dir(home: &Path, cwd: &Path) -> std::path::PathBuf {
    let encoded: String = cwd
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    home.join(".claude/projects").join(encoded)
}

/// `claude` → `claude --continue` si ya hay una conversación en esa carpeta.
/// Sin conversación previa, `--continue` falla: por eso se mira antes.
fn resolve_startup(command: &str, cwd: &Path) -> String {
    // Claude guarda las sesiones bajo su cwd real (con symlinks resueltos);
    // se mira también la ruta tal cual por si eso cambiara.
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let has_jsonl = |dir: PathBuf| {
        std::fs::read_dir(dir).is_ok_and(|mut entries| {
            entries.any(|e| e.is_ok_and(|e| e.path().extension().is_some_and(|x| x == "jsonl")))
        })
    };
    let has_session = dirs::home_dir().is_some_and(|home| {
        has_jsonl(claude_sessions_dir(&home, &real)) || has_jsonl(claude_sessions_dir(&home, cwd))
    });
    // Los bots arrancan limpios: cada pedido sin arrastrar la conversación anterior.
    // Ruta real: un `..` o un symlink no hacen pasar un proyecto por bot (ni al revés).
    let is_bot = dirs::home_dir().is_some_and(|home| {
        let bots = home.join(".config/jig/bots");
        real.starts_with(bots.canonicalize().unwrap_or(bots))
    });
    if command == "claude" && has_session && !is_bot {
        "claude --continue".into()
    } else {
        command.into()
    }
}

/// Agrega el `--settings` de Jig (hooks + statusLine) a `claude …`.
fn with_bridge(command: &str) -> String {
    let Some(dir) = claude_bridge::bridge_dir() else { return command.to_string() };
    let injected = claude_bridge::inject_settings(command, &dir.join("settings.json"));
    if injected == command {
        return injected;
    }
    // Telemetría solo para este claude (no para el shell ni tus dev servers).
    // `env` ya corre el binario, así que `command claude` pasa a `claude`.
    match crate::otel::claude_env_prefix() {
        Some(prefix) => format!("{prefix}{}", injected.strip_prefix("command ").unwrap_or(&injected)),
        None => injected,
    }
}

/// Una app abierta desde el Dock no hereda el PATH de zsh: el shell de login
/// interactivo (`-l -i`) carga .zprofile/.zshrc, y ahí vive `~/.local/bin`.
/// El comando de arranque va por `-c` (escribirlo en la TTY lo mostraba dos veces);
/// cuando termina, `exec` deja un shell normal en su lugar, como en Warp.
fn login_shell(cwd: &Path, startup: Option<&str>, id: u32, bridge: bool) -> CommandBuilder {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| FALLBACK_SHELL.to_string());
    let mut cmd = CommandBuilder::new(&shell);
    cmd.args(["-l", "-i"]);
    if let Some(command) = startup {
        let command = resolve_startup(command, cwd);
        let command = if bridge { with_bridge(&command) } else { command };
        // Salto de línea, no `;`: un comando que termina en `&` o trae un `# comentario`
        // rompería o se comería el `exec`. `$SHELL` evita citar la ruta del shell.
        cmd.args([
            "-c",
            &format!("{command}\nexec \"$SHELL\" -l -i"),
        ]);
    }
    // Los hooks de Claude usan esto para decir de qué terminal vienen.
    cmd.env("JIG_PTY", id.to_string());
    if let Some(dir) = claude_bridge::run_dir() {
        cmd.env("JIG_BRIDGE_DIR", dir);
    }
    // Cuenta de Claude activa (Principal = sin variable). Va por env y no en `-c`:
    // así también la usa un `claude` que tipees a mano en esta terminal.
    // Principal la quita: una variable heredada por jig no tiene que colarse.
    match crate::accounts::active_config_dir() {
        Some(dir) => cmd.env("CLAUDE_CONFIG_DIR", dir),
        None => cmd.env_remove("CLAUDE_CONFIG_DIR"),
    }
    cmd.env("SHELL", &shell);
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
    claude_bridge::forget(id);
    // Chunk vacío = el proceso terminó; el frontend ofrece relanzar.
    if let Err(e) = on_data.send(InvokeResponseBody::Raw(Vec::new())) {
        eprintln!("[pty {id}] no pude avisar el fin: {e}");
    }
}

#[tauri::command]
pub async fn pty_spawn(
    state: State<'_, PtyState>,
    cwd: String,
    cols: u16,
    rows: u16,
    startup: Option<String>,
    // Ajustes → Claude: con el puente apagado, claude arranca sin `--settings`.
    bridge: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let cwd = Path::new(&cwd);
    if !cwd.is_dir() {
        return Err(format!("la carpeta no existe: {}", cwd.display()));
    }
    // Un bot arranca sin diálogos: su carpeta se marca confiable antes de lanzar Claude.
    // Si falla, Claude igual arranca (a lo sumo te pide confirmar la carpeta).
    let trust_cwd = cwd.to_path_buf();
    if let Err(e) = crate::git::blocking(move || crate::bots::trust_if_bot(&trust_cwd)).await {
        eprintln!("[jig] confianza del bot en {}: {e}", cwd.display());
    }

    let pair = native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(to_err)?;
    // El id se reserva antes de lanzar: va en JIG_PTY.
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let child = pair
        .slave
        .spawn_command(login_shell(cwd, startup.as_deref(), id, bridge.unwrap_or(true)))
        .map_err(to_err)?;
    // El hijo tiene su copia del slave; soltar la nuestra hace que read() termine cuando el hijo sale.
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().map_err(to_err)?;
    let writer = pair.master.take_writer().map_err(to_err)?;

    thread::spawn(move || pump_output(reader, on_data, id));

    let session = PtySession {
        master: pair.master,
        input: spawn_writer(writer, id),
        child,
    };
    state.sessions.lock().map_err(to_err)?.insert(id, session);
    Ok(id)
}

/// No bloquea: encola para el hilo escritor de la sesión.
#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(to_err)?;
    let session = sessions.get(&id).ok_or(format!("sesión {id} inexistente"))?;
    session.input.send(data.into_bytes()).map_err(|_| format!("la sesión {id} ya terminó"))
}

/// Nombre del proceso en primer plano de la terminal (ej. `claude`, `zsh`). Sirve
/// para no mandarle un mensaje "para Claude" al shell cuando Claude ya salió.
#[tauri::command]
pub async fn pty_foreground(state: State<'_, PtyState>, id: u32) -> Result<Option<String>, String> {
    let pid = {
        let sessions = state.sessions.lock().map_err(to_err)?;
        sessions.get(&id).and_then(|s| s.master.process_group_leader())
    };
    let Some(pid) = pid else { return Ok(None) };
    let out = std::process::Command::new("/bin/ps")
        .args(["-o", "comm=", "-p", &pid.to_string()])
        .output()
        .map_err(to_err)?;
    let comm = String::from_utf8_lossy(&out.stdout).trim().to_string();
    // `comm` trae la ruta completa: alcanza con el nombre.
    Ok((!comm.is_empty()).then(|| comm.rsplit('/').next().unwrap_or(&comm).to_string()))
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(to_err)?;
    let session = sessions
        .get(&id)
        .ok_or(format!("sesión {id} inexistente"))?;
    session.master.resize(pty_size(cols, rows)).map_err(to_err)
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyState>, id: u32) -> Result<(), String> {
    let removed = state.sessions.lock().map_err(to_err)?.remove(&id);
    // Fuera del hilo principal: esperar a que el proceso muera no congela la UI.
    // Si ya estaba cerrada, matar dos veces no es un error.
    if let Some(session) = removed {
        thread::spawn(move || kill_session(id, session));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreground_process_is_visible_from_the_master() {
        let pair = native_pty_system().openpty(pty_size(80, 24)).unwrap();
        let mut cmd = CommandBuilder::new("/bin/zsh");
        cmd.args(["-l", "-i", "-c", "sleep 3\nexec /bin/zsh -i"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let pid = pair.master.process_group_leader().expect("pgid");
        let out = std::process::Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().unwrap();
        let comm = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let _ = child.kill();
        assert!(comm.ends_with("sleep"), "primer plano: {comm}");
    }

    #[test]
    fn encodes_cwd_like_claude_code() {
        let dir = claude_sessions_dir(Path::new("/h"), Path::new("/Users/x/Facu/Diseño de app 2"));
        assert_eq!(
            dir,
            Path::new("/h/.claude/projects/-Users-x-Facu-Dise-o-de-app-2")
        );
    }

    #[test]
    fn keeps_custom_commands_untouched() {
        assert_eq!(
            resolve_startup("./factory run", Path::new("/nada")),
            "./factory run"
        );
        assert_eq!(
            resolve_startup("claude", Path::new("/no/existe/jig")),
            "claude"
        );
    }
}
