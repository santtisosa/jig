//! Procesos de las corridas del harness: saber si siguen vivos y cortarlos de verdad.

use std::process::Command;
use std::time::{Duration, Instant};

/// Espera tras SIGTERM antes de SIGKILL: un proceso que ignora las señales no queda vivo.
pub const KILL_GRACE: Duration = Duration::from_secs(2);
/// Cada cuánto se mira si una corrida heredada de otro Jig sigue viva.
pub const ORPHAN_POLL: Duration = Duration::from_secs(2);
const DONE_POLL: Duration = Duration::from_millis(100);

fn signal(pgid: u32, name: &str) -> bool {
    Command::new("/bin/kill").args([name, &format!("-{pgid}")]).output().is_ok_and(|o| o.status.success())
}

/// ¿Queda algún proceso del grupo? (señal 0: no manda nada, solo pregunta).
pub fn group_alive(pgid: u32) -> bool {
    signal(pgid, "-0")
}

/// Argumentos que solo lleva un `claude` lanzado por el harness (ver `claude_args`).
const RUN_MARKER: &str = "--output-format stream-json";

/// ¿El pid sigue siendo una corrida del harness? Un pid vivo solo no alcanza: tras un
/// reinicio se reusan, y Detener le mandaría señales a otro programa.
pub fn is_harness_run(pid: u32) -> bool {
    Command::new("/bin/ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .output()
        .is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).contains(RUN_MARKER))
}

/// Al abrir Jig: una corrida guardada como «corriendo» lo sigue estando solo si su proceso vive.
pub fn survives(status: &str, pid: Option<u32>, is_alive: impl Fn(u32) -> bool) -> bool {
    status == "running" && pid.is_some_and(is_alive)
}

fn wait_until(is_done: &impl Fn() -> bool, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while !is_done() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(DONE_POLL);
    }
    true
}

/// Corta el grupo entero escalando: Ctrl+C (Claude cierra el turno ordenado), SIGTERM y,
/// si tampoco alcanza, SIGKILL. Al grupo: un nieto con la salida abierta (un test, un server)
/// es justo lo que dejaba la corrida «corriendo» para siempre.
pub fn stop_group(pgid: u32, int_grace: Duration, kill_grace: Duration, is_done: impl Fn() -> bool) {
    for (name, grace) in [("-INT", int_grace), ("-TERM", kill_grace)] {
        signal(pgid, name);
        if wait_until(&is_done, grace) {
            return;
        }
    }
    signal(pgid, "-KILL");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_running_run_survives_only_with_a_live_process() {
        assert!(survives("running", Some(7), |_| true));
        assert!(!survives("running", Some(7), |_| false), "proceso muerto");
        assert!(!survives("running", None, |_| true), "guardada por un Jig viejo, sin pid");
        assert!(!survives("queued", Some(7), |_| true), "en cola nunca tuvo proceso");
    }

    #[test]
    fn stop_escalates_to_kill_when_signals_are_ignored() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "trap '' INT TERM; sleep 30"]);
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd.spawn().expect("sh");
        let pgid = child.id();
        std::thread::sleep(Duration::from_millis(200)); // que llegue a instalar el trap
        let grace = Duration::from_millis(300);
        stop_group(pgid, grace, grace, || !group_alive(pgid));
        let status = child.wait().expect("wait");
        assert_eq!(std::os::unix::process::ExitStatusExt::signal(&status), Some(9), "murió por SIGKILL");
        assert!(wait_until(&|| !group_alive(pgid), Duration::from_secs(2)), "no queda nadie del grupo");
    }

    #[test]
    fn stop_does_not_escalate_once_the_run_is_done() {
        let started = Instant::now();
        // Grupo inexistente y corrida ya terminada: vuelve enseguida, sin esperar las gracias.
        stop_group(4_000_000, Duration::from_secs(5), Duration::from_secs(5), || true);
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn only_a_harness_claude_counts_as_the_run() {
        assert!(!is_harness_run(std::process::id()), "este test no es una corrida");
        assert!(!is_harness_run(4_000_000), "pid inexistente");
        let mut like_a_run =
            Command::new("/bin/sh").args(["-c", "sleep 5; :", "claude", "--output-format", "stream-json"]).spawn().expect("sh");
        std::thread::sleep(Duration::from_millis(100));
        assert!(is_harness_run(like_a_run.id()));
        let _ = like_a_run.kill();
        let _ = like_a_run.wait();
    }
}
