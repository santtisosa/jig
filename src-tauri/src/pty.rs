//! Terminales: una PTY por sesión. La salida viaja en bytes crudos por un
//! `Channel<InvokeResponseBody>` y llega a JS como `ArrayBuffer`.

use crate::claude_bridge;
use crate::codex_sessions;
use crate::herdr;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::sync::atomic::{AtomicU32, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

const READ_BUFFER_BYTES: usize = 8192;
pub(crate) const FALLBACK_SHELL: &str = "/bin/zsh";

/// Al abrir Jig, todos los proyectos piden su terminal a la vez: de a uno, así no se levantan
/// varios servidores de herdr ni dos pedidos del mismo key crean dos paneles.
static HERDR_LOCK: Mutex<()> = Mutex::new(());

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    /// Escribir en la PTY puede bloquear (si nadie lee y la cola de la tty se
    /// llena): lo hace un hilo propio. Soltar el Sender termina ese hilo.
    input: mpsc::Sender<Vec<u8>>,
    child: Box<dyn Child + Send + Sync>,
    /// Panel de herdr que muestra esta PTY (el proceso vive allá; acá corre el `attach`).
    herdr_pane: Option<HerdrPane>,
    /// Freno de la salida: el frontend lo pone cuando xterm no da abasto (ver `Flow`).
    flow: Arc<Flow>,
}

/// Control de flujo. Con el freno puesto, el hilo que reenvía la salida espera; el lector deja
/// de sacar bytes de la PTY (su canal es acotado) y el kernel frena al programa, como en
/// cualquier terminal. Sin esto un `cat` enorme se acumulaba en xterm, que descarta pasados 50 MB.
#[derive(Default)]
struct Flow {
    is_paused: Mutex<bool>,
    resumed: Condvar,
}

/// Tope de una pausa: si el frontend no la levanta (recarga, error), la salida sigue sola.
const MAX_PAUSE: Duration = Duration::from_secs(5);
/// Lecturas en cola entre el lector y el reenvío (× 8 KB): lo que se junta antes de frenar la PTY.
const READER_QUEUE: usize = 64;

impl Flow {
    fn set_paused(&self, is_paused: bool) {
        *self.is_paused.lock().unwrap_or_else(|e| e.into_inner()) = is_paused;
        self.resumed.notify_all();
    }

    fn wait_until_resumed(&self) {
        let guard = self.is_paused.lock().unwrap_or_else(|e| e.into_inner());
        let (mut guard, _) =
            self.resumed.wait_timeout_while(guard, MAX_PAUSE, |paused| *paused).unwrap_or_else(|e| e.into_inner());
        // Venció el tope: se suelta el freno para no quedar frenado en cada lote.
        *guard = false;
    }
}

struct HerdrPane {
    bin: PathBuf,
    pane: String,
    /// Argumentos de herdr para mostrar el panel.
    attach: Vec<String>,
    /// `JIG_PTY` estable del panel.
    agent_id: u32,
    /// Prefijo de herdr (ver `herdr::prefix_byte`): esa tecla sola se manda dos veces.
    prefix: Option<u8>,
}

/// `id` = la PTY de esta ejecución (escribir, redimensionar, matar). `agent_id` = el
/// `JIG_PTY` que usan los hooks y jig-send: igual a `id`, salvo en herdr (estable).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnedPty {
    id: u32,
    agent_id: u32,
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
    bridged_command(&injected, crate::otel::claude_env_prefix().as_deref())
}

/// `JIG_BRIDGE=1` marca al claude que ya trae los hooks por `--settings`: los hooks
/// globales de Jig (global_hooks.rs) lo ven y no se ejecutan dos veces. Va en el
/// comando, no en el entorno del shell: un `claude` escrito a mano no lo hereda.
/// Telemetría solo para este claude (no para el shell ni tus dev servers).
/// `env` ya corre el binario, así que `command claude` pasa a `claude`.
fn bridged_command(injected: &str, env_prefix: Option<&str>) -> String {
    match env_prefix {
        Some(prefix) => format!("{prefix}JIG_BRIDGE=1 {}", injected.strip_prefix("command ").unwrap_or(injected)),
        None => format!("JIG_BRIDGE=1 {injected}"),
    }
}

/// Una app abierta desde el Dock no hereda el PATH de zsh: el shell de login
/// interactivo (`-l -i`) carga .zprofile/.zshrc, y ahí vive `~/.local/bin`.
/// El comando de arranque va por `-c` (escribirlo en la TTY lo mostraba dos veces);
/// cuando termina, `exec` deja un shell normal en su lugar, como en Warp.
/// El comando de arranque tal como se corre: `--continue` si corresponde y el puente.
fn startup_command(command: &str, cwd: &Path, bridge: bool) -> String {
    if codex_sessions::is_codex(command) {
        return codex_sessions::resolve_startup(command, cwd);
    }
    let command = resolve_startup(command, cwd);
    if bridge { with_bridge(&command) } else { command }
}

fn login_shell(cwd: &Path, startup: Option<&str>, id: u32, bridge: bool) -> CommandBuilder {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| FALLBACK_SHELL.to_string());
    let mut cmd = CommandBuilder::new(&shell);
    cmd.args(["-l", "-i"]);
    if let Some(command) = startup {
        let command = startup_command(command, cwd, bridge);
        // Salto de línea, no `;`: un comando que termina en `&` o trae un `# comentario`
        // rompería o se comería el `exec`. `$SHELL` evita citar la ruta del shell.
        cmd.args([
            "-c",
            &format!("{command}\nexec \"$SHELL\" -l -i"),
        ]);
    }
    // Los hooks de Claude usan esto para decir de qué terminal vienen.
    cmd.env("JIG_PTY", id.to_string());
    // Jig lanzado desde un claude con puente (ej. `tauri dev`): sus terminales no lo heredan,
    // o los hooks globales se saltearían en los claude escritos a mano.
    cmd.env_remove("JIG_BRIDGE");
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

/// Panel de herdr para la terminal `key`: el que ya vive (Jig se había cerrado) o uno nuevo
/// con el entorno de Jig y el comando de arranque. Bloquea (varios comandos de herdr).
fn herdr_pane_for(bin: &Path, key: &str, cwd: &Path, startup: Option<&str>, bridge: bool) -> Result<HerdrPane, String> {
    let _lock = HERDR_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    herdr::ensure_server(bin)?;
    let agent_id = herdr::stable_id(key);
    let is_codex = startup.is_some_and(codex_sessions::is_codex);
    let existing = herdr::find_pane(bin, key)?;
    let is_new = existing.is_none();
    let pane = match existing {
        Some(pane) => {
            // Se vuelve a marcar: corrige paneles creados con la marca vieja (`idle`).
            if !is_codex {
                herdr::mark_attachable(bin, &pane)?;
            }
            pane
        }
        None => {
            let mut env = vec![("JIG_PTY".to_string(), agent_id.to_string()), ("COLORTERM".to_string(), "truecolor".to_string())];
            if let Some(dir) = claude_bridge::herdr_run_dir() {
                env.push(("JIG_BRIDGE_DIR".to_string(), dir.to_string_lossy().into_owned()));
            }
            // Principal = sin variable: el servidor arranca sin ella, así que alcanza con no pasarla.
            if let Some(dir) = crate::accounts::active_config_dir() {
                env.push(("CLAUDE_CONFIG_DIR".to_string(), dir.to_string_lossy().into_owned()));
            }
            let command = startup.map(|c| startup_command(c, cwd, bridge));
            herdr::create_pane(bin, key, cwd, &env, command.as_deref(), !is_codex)?
        }
    };
    let attach = if is_codex { herdr::attach_terminal_args(bin, &pane) } else { Ok(herdr::attach_args(&pane)) };
    let attach = attach.inspect_err(|_| {
        // Jig sigue con la PTY directa: el recién creado quedaría corriendo la misma conversación a la vez.
        if is_new {
            if let Err(e) = herdr::close_pane(bin, &pane) {
                eprintln!("[pty] no pude cerrar el panel {pane} de herdr: {e}");
            }
        }
    })?;
    // Si herdr restaura el panel sin nuestro entorno, los hooks sacan el id de acá.
    if let Err(e) = claude_bridge::map_herdr_pane(&pane, agent_id) {
        eprintln!("[pty] no pude anotar el panel {pane} de herdr: {e}");
    }
    Ok(HerdrPane { bin: bin.to_path_buf(), pane, attach, agent_id, prefix: herdr::prefix_byte() })
}

fn attach_command(herdr: &HerdrPane, cwd: &Path) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(&herdr.bin);
    cmd.args(&herdr.attach);
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd
}

/// Tope de un mensaje al frontend: una salida enorme igual llega en varios, no en uno gigante.
const MAX_BATCH_BYTES: usize = 64 * 1024;
/// Salida seguida = el envío anterior fue hace menos que esto (un `cat` grande, Claude redibujando).
const FLOOD_GAP: Duration = Duration::from_millis(10);
/// En una salida seguida se espera esto a que llegue más antes de mandar.
const BATCH_WAIT: Duration = Duration::from_millis(4);

/// Lee la PTY en un hilo propio (el reader es bloqueante) y reenvía la salida al frontend.
fn pump_output(reader: Box<dyn Read + Send>, on_data: Channel<InvokeResponseBody>, id: u32, flow: Arc<Flow>) {
    let rx = spawn_reader(reader, id);
    forward_batches(&rx, |batch| {
        flow.wait_until_resumed();
        match on_data.send(InvokeResponseBody::Raw(batch)) {
            Ok(()) => true,
            Err(e) => {
                eprintln!("[pty {id}] el frontend dejó de escuchar: {e}");
                false
            }
        }
    });
    claude_bridge::forget(id);
    // Chunk vacío = el proceso terminó; el frontend ofrece relanzar.
    if let Err(e) = on_data.send(InvokeResponseBody::Raw(Vec::new())) {
        eprintln!("[pty {id}] no pude avisar el fin: {e}");
    }
}

/// Hilo lector: cada `read` de la PTY entra al canal; se cierra cuando el proceso termina.
fn spawn_reader(mut reader: Box<dyn Read + Send>, id: u32) -> mpsc::Receiver<Vec<u8>> {
    // Acotado: con el reenvío frenado, `send` bloquea y la PTY deja de leerse.
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(READER_QUEUE);
    thread::spawn(move || {
        let mut buf = [0u8; READ_BUFFER_BYTES];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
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
    });
    rx
}

/// Cada envío cruza el IPC de Tauri (eval + fetch): una salida seguida se junta en pocos
/// mensajes. Un eco de teclado llega aislado y sale al instante: tipear no suma latencia.
/// Termina cuando el lector terminó y no queda nada, o cuando `send` devuelve false.
fn forward_batches(rx: &mpsc::Receiver<Vec<u8>>, mut send: impl FnMut(Vec<u8>) -> bool) {
    let mut last_send = Instant::now().checked_sub(FLOOD_GAP).unwrap_or_else(Instant::now);
    while let Ok(mut batch) = rx.recv() {
        let is_flood = last_send.elapsed() < FLOOD_GAP;
        while batch.len() < MAX_BATCH_BYTES {
            let more = if is_flood { rx.recv_timeout(BATCH_WAIT).ok() } else { rx.try_recv().ok() };
            match more {
                Some(more) => batch.extend_from_slice(&more),
                None => break,
            }
        }
        if !send(batch) {
            break;
        }
        last_send = Instant::now();
    }
}

// Comando de Tauri: cada argumento es un campo de `invoke`, no hay struct que agrupar.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn pty_spawn(
    state: State<'_, PtyState>,
    cwd: String,
    cols: u16,
    rows: u16,
    startup: Option<String>,
    // Ajustes → Claude: con el puente apagado, claude arranca sin `--settings`.
    bridge: Option<bool>,
    // Terminal con identidad estable (`Atlas/main`, `Atlas/split-3`): con herdr, sobrevive a Jig.
    key: Option<String>,
    // Ajustes → Claude: con «Usar herdr» apagado, PTY directa aunque herdr esté instalado.
    herdr: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<SpawnedPty, String> {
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

    let bridge = bridge.unwrap_or(true);
    let herdr_bin = if herdr.unwrap_or(true) { herdr::binary() } else { None };
    let herdr_pane = match (key, herdr_bin) {
        (Some(key), Some(bin)) => {
            let (cwd, startup) = (cwd.to_path_buf(), startup.clone());
            match crate::git::blocking(move || herdr_pane_for(&bin, &key, &cwd, startup.as_deref(), bridge)).await {
                Ok(pane) => Some(pane),
                // herdr falló: la terminal igual abre, como siempre (sin sobrevivir a Jig).
                Err(e) => {
                    eprintln!("[pty] herdr no disponible, uso la PTY directa: {e}");
                    None
                }
            }
        }
        _ => None,
    };

    let pair = native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(to_err)?;
    // El id se reserva antes de lanzar: va en JIG_PTY.
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let command = match &herdr_pane {
        Some(herdr) => attach_command(herdr, cwd),
        None => login_shell(cwd, startup.as_deref(), id, bridge),
    };
    let child = pair.slave.spawn_command(command).map_err(to_err)?;
    // El hijo tiene su copia del slave; soltar la nuestra hace que read() termine cuando el hijo sale.
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().map_err(to_err)?;
    let writer = pair.master.take_writer().map_err(to_err)?;

    let flow = Arc::new(Flow::default());
    let pump_flow = flow.clone();
    thread::spawn(move || pump_output(reader, on_data, id, pump_flow));

    let agent_id = herdr_pane.as_ref().map_or(id, |h| h.agent_id);
    let session = PtySession {
        master: pair.master,
        input: spawn_writer(writer, id),
        child,
        herdr_pane,
        flow,
    };
    state.sessions.lock().map_err(to_err)?.insert(id, session);
    Ok(SpawnedPty { id, agent_id })
}

/// La tecla del prefijo de herdr, sola, va dos veces: así le llega al programa del panel
/// en vez de quedar retenida. Dentro de un texto más largo (un pegado) no se toca.
fn escape_prefix(data: Vec<u8>, prefix: Option<u8>) -> Vec<u8> {
    match prefix {
        Some(p) if data == [p] => vec![p, p],
        _ => data,
    }
}

/// No bloquea: encola para el hilo escritor de la sesión.
#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(to_err)?;
    let session = sessions.get(&id).ok_or(format!("sesión {id} inexistente"))?;
    let prefix = session.herdr_pane.as_ref().and_then(|h| h.prefix);
    session.input.send(escape_prefix(data.into_bytes(), prefix)).map_err(|_| format!("la sesión {id} ya terminó"))
}

/// Nombre del proceso en primer plano de la terminal (ej. `claude`, `zsh`). Sirve
/// para no mandarle un mensaje "para Claude" al shell cuando Claude ya salió.
#[tauri::command]
pub async fn pty_foreground(state: State<'_, PtyState>, id: u32) -> Result<Option<String>, String> {
    let (pid, herdr) = {
        let sessions = state.sessions.lock().map_err(to_err)?;
        let session = sessions.get(&id);
        let herdr = session.and_then(|s| s.herdr_pane.as_ref()).map(|h| (h.bin.clone(), h.pane.clone()));
        (session.and_then(|s| s.master.process_group_leader()), herdr)
    };
    // En herdr la PTY corre el `attach`: lo que importa es qué corre en el panel.
    if let Some((bin, pane)) = herdr {
        return crate::git::blocking(move || herdr::foreground(&bin, &pane)).await;
    }
    let Some(pid) = pid else { return Ok(None) };
    let out = std::process::Command::new("/bin/ps")
        .args(["-o", "comm=", "-p", &pid.to_string()])
        .output()
        .map_err(to_err)?;
    let comm = String::from_utf8_lossy(&out.stdout).trim().to_string();
    // `comm` trae la ruta completa: alcanza con el nombre.
    Ok((!comm.is_empty()).then(|| comm.rsplit('/').next().unwrap_or(&comm).to_string()))
}

/// El frontend frena (`true`) o suelta (`false`) la salida de la terminal. Una sesión que ya
/// terminó no es error: el aviso puede llegar tarde.
#[tauri::command]
pub fn pty_flow(state: State<'_, PtyState>, id: u32, is_paused: bool) -> Result<(), String> {
    if let Some(session) = state.sessions.lock().map_err(to_err)?.get(&id) {
        session.flow.set_paused(is_paused);
    }
    Ok(())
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
pub async fn pty_kill(state: State<'_, PtyState>, id: u32, keep_pane: Option<bool>) -> Result<(), String> {
    let removed = state.sessions.lock().map_err(to_err)?.remove(&id);
    // Fuera del hilo principal: esperar a que el proceso muera no congela la UI.
    // Si ya estaba cerrada, matar dos veces no es un error.
    // Desmontar la terminal (reiniciar, cerrar el split, quitar el proyecto) la cierra de
    // verdad: también el panel de herdr. Cerrar Jig no pasa por acá (kill_all solo suelta).
    // `keep_pane`: solo se suelta el attach (otra terminal ya se adjuntó al mismo panel).
    if let Some(mut session) = removed {
        // Un freno puesto no deja colgado al hilo que reenvía.
        session.flow.set_paused(false);
        // Antes de volver: el front espera este kill para pedir otro panel con el mismo key.
        if let Some(h) = session.herdr_pane.take().filter(|_| keep_pane != Some(true)) {
            let pane = h.pane.clone();
            if let Err(e) = crate::git::blocking(move || herdr::close_pane(&h.bin, &h.pane)).await {
                eprintln!("[pty {id}] no pude cerrar el panel de herdr {pane}: {e}");
            }
            claude_bridge::forget_herdr(h.agent_id);
        }
        thread::spawn(move || kill_session(id, session));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_floods_are_batched_complete_and_in_order() {
        let pair = native_pty_system().openpty(pty_size(80, 24)).unwrap();
        let mut cmd = CommandBuilder::new("seq");
        cmd.args(["1", "200000"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        // Cuenta los `read` de la PTY para compararlos con los envíos.
        struct Counting(Box<dyn Read + Send>, std::sync::Arc<AtomicU32>);
        impl Read for Counting {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let n = self.0.read(buf)?;
                if n > 0 {
                    self.1.fetch_add(1, Ordering::Relaxed);
                }
                Ok(n)
            }
        }
        let reads = std::sync::Arc::new(AtomicU32::new(0));
        let rx = spawn_reader(Box::new(Counting(pair.master.try_clone_reader().unwrap(), reads.clone())), 0);
        let mut out = Vec::new();
        let mut sends = 0;
        forward_batches(&rx, |batch| {
            sends += 1;
            out.extend_from_slice(&batch);
            // Un envío por IPC no es gratis: ~0.2 ms.
            std::thread::sleep(Duration::from_micros(200));
            true
        });
        child.wait().unwrap();
        // Sin los `\r`: con la cola de la tty llena, macOS a veces repite el `\r` del `\r\n`
        // (`516\r\r\n`). Es del kernel, no de los lotes, y en pantalla no cambia nada.
        let expected: String = (1..=200_000).map(|n| format!("{n}\n")).collect();
        assert_eq!(String::from_utf8_lossy(&out).replace('\r', ""), expected, "completa y en orden");
        let reads = reads.load(Ordering::Relaxed);
        assert!(sends * 4 < reads, "se juntan: {sends} envíos para {reads} lecturas");
    }

    #[test]
    fn foreground_process_is_visible_from_the_master() {
        let pair = native_pty_system().openpty(pty_size(80, 24)).unwrap();
        let mut cmd = CommandBuilder::new("/bin/zsh");
        // `-f`: sin el .zshrc de cada uno (oh-my-zsh puede quedarse preguntando si actualiza).
        cmd.args(["-f", "-i", "-c", "sleep 30\nexec /bin/zsh -i"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        // Se espera a que aparezca, en vez de una pausa fija.
        let mut comm = String::new();
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let pid = pair.master.process_group_leader().expect("pgid");
            let out = std::process::Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().unwrap();
            comm = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if comm.ends_with("sleep") {
                break;
            }
        }
        let _ = child.kill();
        assert!(comm.ends_with("sleep"), "primer plano: {comm}");
    }

    #[test]
    fn paused_flow_holds_output_until_resumed() {
        let flow = Arc::new(Flow::default());
        flow.set_paused(true);
        let (tx, rx) = mpsc::channel();
        let waiter = flow.clone();
        thread::spawn(move || {
            waiter.wait_until_resumed();
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err(), "frenado: no pasa nada");
        flow.set_paused(false);
        assert!(rx.recv_timeout(Duration::from_secs(1)).is_ok(), "al soltar, sigue");
        // Sin freno no espera.
        flow.wait_until_resumed();
    }

    #[test]
    fn herdr_prefix_key_is_doubled_only_when_typed_alone() {
        assert_eq!(escape_prefix(vec![0x02], Some(0x02)), vec![0x02, 0x02]);
        assert_eq!(escape_prefix(b"a\x02b".to_vec(), Some(0x02)), b"a\x02b".to_vec());
        assert_eq!(escape_prefix(vec![0x02], None), vec![0x02]);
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

    #[test]
    fn bridged_claude_is_marked_for_the_global_hooks() {
        let injected = "claude --settings '/s.json' --continue";
        assert_eq!(bridged_command(injected, None), format!("JIG_BRIDGE=1 {injected}"));
        assert_eq!(
            bridged_command("command claude --settings '/s.json'", Some("env A=1 ")),
            "env A=1 JIG_BRIDGE=1 claude --settings '/s.json'"
        );
    }
}
