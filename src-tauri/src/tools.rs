//! Herramientas externas (gh, gcloud, go, npm, claude, lsof…): dónde están y
//! cómo correrlas con tope de tiempo. La app abierta desde el Dock no hereda el
//! PATH de tu shell, así que se buscan en los lugares de siempre y, si no, se le
//! pregunta al shell de login.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(50);
pub const TIMEOUT_PREFIX: &str = "tardó más de";

fn candidates(name: &str) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin"]
        .iter()
        .map(PathBuf::from)
        .collect();
    if let Some(home) = dirs::home_dir() {
        dirs.extend([home.join(".local/bin"), home.join("go/bin"), home.join(".cargo/bin")]);
    }
    dirs.into_iter().map(|d| d.join(name)).collect()
}

/// Nombre seguro para meter en `command -v <nombre>`.
fn is_tool_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Ruta de la herramienta. Se cachea solo cuando se encuentra: si no estaba,
/// instalarla y reintentar funciona sin reiniciar Jig.
pub fn find_tool(name: &str) -> Option<PathBuf> {
    static FOUND: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);
    if !is_tool_name(name) {
        return None;
    }
    if let Some(path) = FOUND.lock().ok()?.get_or_insert_with(HashMap::new).get(name) {
        return Some(path.clone());
    }
    let found = candidates(name).into_iter().find(|p| p.is_file()).or_else(|| {
        // Último recurso: el shell interactivo (mise/asdf/nvm agregan al PATH en .zshrc).
        // Solo la última línea: un .zprofile que imprime texto no la contamina.
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut cmd = Command::new(shell);
        cmd.args(["-l", "-i", "-c", &format!("command -v {name}")]);
        // Con tope, como `login_path`: un .zshrc que pregunta algo no deja el comando colgado.
        let stdout = run(cmd, None, Duration::from_secs(5)).ok()?;
        let path = PathBuf::from(stdout.lines().rev().find(|l| !l.trim().is_empty())?.trim());
        path.is_file().then_some(path)
    })?;
    FOUND.lock().ok()?.get_or_insert_with(HashMap::new).insert(name.to_string(), found.clone());
    Some(found)
}

/// PATH de tu shell de login (lo que ves en la terminal). Una app abierta desde el
/// Dock arranca con `/usr/bin:/bin:/usr/sbin:/sbin` y ahí no están ni los hooks de
/// husky (npx) ni git-lfs. Se calcula una vez.
pub fn login_path() -> String {
    static PATH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        let current = std::env::var("PATH").unwrap_or_default();
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut cmd = Command::new(shell);
        cmd.args(["-l", "-i", "-c", "printf '\\n%s' \"$PATH\""]);
        // Última línea: un .zshrc que imprime texto no la contamina.
        let from_shell = run(cmd, None, Duration::from_secs(5))
            .ok()
            .and_then(|out| out.lines().rev().find(|l| l.contains('/')).map(str::to_string));
        let base = from_shell.unwrap_or(current);
        format!("{base}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
    })
    .clone()
}

/// `git` con el PATH de tu shell (hooks de pre-commit, git-lfs, credential helpers).
pub fn git() -> Command {
    let mut cmd = Command::new("git");
    cmd.env("PATH", login_path());
    cmd
}

/// `Command` para la herramienta, o un error que dice cómo instalarla.
pub fn tool(name: &str, install_hint: &str) -> Result<Command, String> {
    let path = find_tool(name).ok_or_else(|| format!("no encontré `{name}`. {install_hint}"))?;
    let mut cmd = Command::new(path);
    // Las herramientas que lanzan otras (npm → node, go) necesitan un PATH razonable.
    if let Some(dir) = find_tool(name).and_then(|p| p.parent().map(|d| d.to_path_buf())) {
        cmd.env("PATH", format!("{}:{}", dir.display(), login_path()));
    }
    // Los `claude` del backend (mcp, harness, agentes, stats) usan la cuenta activa.
    if name == "claude" {
        crate::accounts::apply_env(&mut cmd);
    }
    Ok(cmd)
}

/// Corre un comando con stdin opcional y tope de tiempo; devuelve stdout o el stderr como error.
pub fn run(cmd: Command, stdin: Option<&str>, timeout: Duration) -> Result<String, String> {
    let out = run_full(cmd, stdin, timeout)?;
    if out.ok {
        Ok(out.stdout)
    } else {
        let message = if out.stderr.trim().is_empty() { out.stdout } else { out.stderr };
        Err(message.trim().to_string())
    }
}

pub struct Output {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Como `run`, pero sin interpretar el código de salida (npm outdated sale con 1
/// cuando hay algo desactualizado, y eso no es un error).
pub fn run_full(mut cmd: Command, stdin: Option<&str>, timeout: Duration) -> Result<Output, String> {
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Grupo de procesos propio: si hay que cortar, se cortan también los hijos.
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| format!("no pude ejecutar: {e}"))?;
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        // En un hilo: un proceso que no lee su entrada trabaría la escritura antes del tope de tiempo.
        // Si se cierra sin leer, el error que importa es el suyo, no el de la tubería rota.
        let text = text.to_string();
        std::thread::spawn(move || pipe.write_all(text.as_bytes()));
    }
    // stdout/stderr se leen en hilos: si el proceso escribe mucho no se traba.
    let out_reader = Reader::spawn(child.stdout.take().ok_or("sin stdout")?);
    let err_reader = Reader::spawn(child.stderr.take().ok_or("sin stderr")?);
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if started.elapsed() > timeout {
            // SIGTERM al grupo para que los hijos puedan limpiar.
            let group = format!("-{}", child.id());
            let _ = Command::new("/bin/kill").args(["-TERM", &group]).status();
            std::thread::sleep(Duration::from_millis(500));
            // Lo que ignoró el TERM (y los nietos que tienen los pipes abiertos) se corta igual.
            let _ = Command::new("/bin/kill").args(["-KILL", &group]).status();
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{TIMEOUT_PREFIX} {} s y lo corté.", timeout.as_secs()));
        }
        std::thread::sleep(POLL);
    };
    Ok(Output {
        ok: status.success(),
        stdout: out_reader.finish(),
        stderr: err_reader.finish(),
    })
}

/// Cuánto se espera el final de la salida cuando el proceso ya terminó.
const DRAIN: Duration = Duration::from_secs(1);

/// Lee una tubería en un hilo. No depende de que se cierre: un hook o un `.zshrc` que deja algo
/// corriendo con `&` hereda la salida y la mantiene abierta, y esperar ese final colgaba a Jig.
struct Reader {
    bytes: Arc<Mutex<Vec<u8>>>,
    done: mpsc::Receiver<()>,
}

impl Reader {
    fn spawn(mut pipe: impl Read + Send + 'static) -> Reader {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let (tell, done) = mpsc::channel();
        let sink = Arc::clone(&bytes);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 16 * 1024];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(n @ 1..) => {
                        if let Ok(mut all) = sink.lock() {
                            all.extend_from_slice(&chunk[..n]);
                        }
                    }
                    // Una señal cortó la lectura: no es el final de la salida.
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    _ => break,
                }
            }
            let _ = tell.send(());
        });
        Reader { bytes, done }
    }

    /// Lo leído. Un byte que no es UTF-8 (un diff en latin-1) se reemplaza, no borra el resto.
    fn finish(self) -> String {
        let _ = self.done.recv_timeout(DRAIN);
        self.bytes.lock().map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
    }
}

/// Corta texto largo por el final (logs): se queda con lo último, que es lo que importa.
pub fn tail_chars(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let tail: String = text.chars().skip(count - max).collect();
    format!("… (recortado)\n{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_tools_and_rejects_odd_names() {
        assert!(find_tool("ls").is_some());
        assert!(find_tool("ls; rm").is_none());
        assert!(tool("no-existe-jig", "Instalalo.").unwrap_err().contains("Instalalo"));
    }

    #[test]
    fn runs_with_timeout_and_tails() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        assert!(run(cmd, None, Duration::from_millis(200)).unwrap_err().starts_with(TIMEOUT_PREFIX));
        let sh = |script: &str, stdin: Option<&str>| {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", script]);
            run(cmd, stdin, Duration::from_secs(10))
        };
        // Un hijo en segundo plano con la salida abierta no retiene el resultado.
        let started = Instant::now();
        assert_eq!(sh("echo hola; sleep 8 &", None).unwrap(), "hola\n");
        assert!(started.elapsed() < Duration::from_secs(4));
        // Un byte que no es UTF-8 no vacía la salida.
        assert!(sh("printf 'a\\351b'", None).unwrap().starts_with('a'));
        // Un programa que no lee su entrada: importa lo que dice él, no la tubería rota.
        let big = "x".repeat(1024 * 1024);
        assert_eq!(sh("echo no >&2; exit 1", Some(&big)).unwrap_err(), "no");
        assert_eq!(sh("cat | wc -c", Some(&big)).unwrap().trim(), "1048576");
        assert_eq!(tail_chars("abcdef", 3), "… (recortado)\ndef");
        assert_eq!(tail_chars("ab", 3), "ab");
    }
}

/// Navegadores conocidos para abrir links (nombre de la app, como lo usa `open -a`).
const LINK_BROWSERS: &[&str] = &[
    "Dia", "Arc", "Google Chrome", "Safari", "Firefox", "Brave Browser", "Microsoft Edge", "Zen", "Orion", "Vivaldi",
];

/// Los navegadores de `LINK_BROWSERS` instalados en /Applications o ~/Applications.
#[tauri::command]
pub fn installed_browsers() -> Vec<String> {
    let mut dirs = vec![PathBuf::from("/Applications")];
    dirs.extend(dirs::home_dir().map(|h| h.join("Applications")));
    LINK_BROWSERS
        .iter()
        .filter(|name| dirs.iter().any(|d| d.join(format!("{name}.app")).exists()))
        .map(|name| (*name).to_string())
        .collect()
}
