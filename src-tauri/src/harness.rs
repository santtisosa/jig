//! Harness: tareas para agentes que trabajan solos. Cada tarea corre
//! `claude -p` headless (stream-json) en su propio worktree y rama `jig/…`,
//! con turnos y presupuesto acotados, sin push ni merge. Al terminar queda
//! "para revisar": se abre como proyecto de Jig (Cambios, diff, commit ya
//! existen), se le pide algo más (`--resume`) o se descarta.
//!
//! Estado en `~/.config/jig/harness.json`; al arrancar, lo que estaba corriendo
//! se marca como interrumpido (sus procesos murieron con el Jig anterior).
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;

use crate::git::blocking;
use crate::harness_proc::{KILL_GRACE, ORPHAN_POLL, group_alive, is_harness_run, stop_group, survives};
use crate::git_ops::{git_cmd, is_valid_branch, run as git_run, worktree_dir};
use crate::roots::Roots;
use crate::tools::{tail_chars, tool};

/// Cuántos agentes en paralelo como máximo (el resto espera en cola).
/// 3: más que eso se come los límites de 5 h del plan en una tarde.
const MAX_CONCURRENT: usize = 3;
/// Eventos que se guardan por tarea (lo viejo se descarta).
const MAX_EVENTS: usize = 300;
const MAX_TEXT: usize = 600;
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
/// Después del Ctrl+C, cuánto se espera antes de cortar en seco.
const STOP_GRACE: Duration = Duration::from_secs(5);

/// Lo que puede correr sin preguntar: leer, editar en su rama, y tests/lint/build.
/// Nada que publique (push, deploy) ni que borre a lo grande.
const ALLOWED_TOOLS: &str = "Read,Edit,Write,Glob,Grep,TodoWrite,\
Bash(git diff *),Bash(git diff),Bash(git status*),Bash(git log *),Bash(git show *),Bash(ls *),\
Bash(npm test *),Bash(npm run test*),Bash(npm run lint*),Bash(npm run build*),Bash(npm run typecheck*),\
Bash(pnpm test*),Bash(pnpm run test*),Bash(pnpm run lint*),Bash(pnpm run build*),Bash(npx tsc *),Bash(npx vitest *),\
Bash(go test *),Bash(go vet *),Bash(go build *),Bash(cargo test *),Bash(cargo check *),Bash(cargo clippy *),\
Bash(make test*),Bash(make lint*),Bash(make build*)";
const DISALLOWED_TOOLS: &str = "Bash(git push *),Bash(git push:*),Bash(git merge *),Bash(git reset --hard *),\
Bash(git checkout -- *),Bash(git -c *),Bash(git * --output*),Bash(git * -o *),Bash(rm -rf *)";
/// Solo leer: ni tests ni builds (corren código del repo).
const PLAN_TOOLS: &str = "Read,Glob,Grep,Bash(git status*),Bash(git diff),Bash(git diff *),Bash(git log *),Bash(git show *)";

const EDIT_RULES: &str = "Trabajás solo, en una rama propia (un worktree que creó Jig). No hagas commit, push ni merge: \
eso lo decide la persona al revisar. Hacé cambios chicos y verificables, corré los tests que correspondan y, al terminar, \
resumí en español: qué cambiaste (archivos), qué riesgos ves y qué tests corriste con su resultado.";
const PLAN_RULES: &str = "Solo podés leer y analizar: no cambies archivos. Al terminar, entregá en español un informe claro \
con hallazgos y un plan concreto (archivos y pasos).";

/// Forma fija del cierre (como `kanban_complete` de Hermes): la tarjeta lo lee sin parsear prosa.
const CLOSING_SCHEMA: &str = r#"{"type":"object","properties":{"summary":{"type":"string","description":"Qué hiciste o encontraste, en español; markdown permitido"},"risks":{"type":"array","items":{"type":"string"}},"tests":{"type":"string","description":"Qué tests o verificaciones corriste y su resultado, o 'no corrí'"},"next_steps":{"type":"array","items":{"type":"string"}}},"required":["summary","risks","tests","next_steps"]}"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Closing {
    pub summary: String,
    #[serde(default)]
    pub risks: Vec<String>,
    #[serde(default)]
    pub tests: String,
    #[serde(default)]
    pub next_steps: Vec<String>,
}

/// Una corrida de claude dentro de la tarea: la primera y cada "Seguir".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Attempt {
    pub started_ms: u64,
    pub finished_ms: u64,
    pub cost_usd: f64,
    pub ok: bool,
    /// Primera línea del cierre o del error.
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RunEvent {
    pub ts: u64,
    /// tool | text | error | user | result | info
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HarnessRun {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub project_name: String,
    pub project_path: String,
    pub repo_root: String,
    /// Carpeta donde corre (worktree + subcarpeta del proyecto, o el proyecto en modo plan).
    pub cwd: String,
    pub worktree: Option<String>,
    pub branch: Option<String>,
    pub model: String,
    /// edit | plan
    pub mode: String,
    pub budget_usd: f64,
    pub max_turns: u32,
    pub use_user_settings: bool,
    /// queued | running | review | done | failed | stopped
    pub status: String,
    pub created_ms: u64,
    pub started_ms: Option<u64>,
    pub finished_ms: Option<u64>,
    pub session_id: String,
    pub cost_usd: f64,
    pub turns: u32,
    /// Última herramienta: (nombre, objetivo).
    pub activity: Option<(String, String)>,
    pub summary: Option<String>,
    pub error: Option<String>,
    /// `+12 −3 · 4 archivos` del worktree al terminar.
    pub diff_stat: Option<String>,
    pub events: Vec<RunEvent>,
    #[serde(default)]
    pub closing: Option<Closing>,
    #[serde(default)]
    pub attempts: Vec<Attempt>,
    /// Pid de `claude` (líder de su grupo) mientras corre: para saber, al reabrir Jig, si sigue vivo.
    #[serde(default)]
    pub pid: Option<u32>,
    /// PR abierto desde «Abrir PR» (harness_ship.rs).
    #[serde(default)]
    pub pr_url: Option<String>,
    /// Revisión automática: id de la tarea que revisa (harness_ship::harness_review).
    #[serde(default)]
    pub review_of: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RunSpec {
    pub title: String,
    pub prompt: String,
    pub project_name: String,
    pub project_path: String,
    pub repo_root: String,
    pub model: String,
    pub mode: String,
    pub budget_usd: f64,
    pub max_turns: u32,
    pub use_user_settings: bool,
}

#[derive(Default)]
pub struct Harness {
    runs: Mutex<Vec<HarnessRun>>,
    children: Mutex<HashMap<String, Child>>,
    stopping: Mutex<Vec<String>>,
    channel: Mutex<Option<Channel<HarnessRun>>>,
}

pub type HarnessState = Arc<Harness>;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    if let Ok(mut f) = fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut buf);
    }
    buf
}

/// UUID v4 (para `--session-id`, así se puede retomar con `--resume`).
fn uuid_v4() -> String {
    let mut b: [u8; 16] = random_bytes();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// `Arreglá los tests de pagos` → `arregla-los-tests-de-pagos` (ASCII, corto).
fn slug(title: &str) -> String {
    let ascii: String = title
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'Á' => 'a',
            'é' | 'É' => 'e',
            'í' | 'Í' => 'i',
            'ó' | 'Ó' => 'o',
            'ú' | 'ü' | 'Ú' => 'u',
            'ñ' | 'Ñ' => 'n',
            c if c.is_ascii_alphanumeric() => c.to_ascii_lowercase(),
            _ => '-',
        })
        .collect();
    let compact: Vec<&str> = ascii.split('-').filter(|p| !p.is_empty()).collect();
    let mut out = compact.join("-");
    out.truncate(32);
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "tarea".into() } else { out }
}

fn store_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".config/jig/harness.json"))
}

fn is_model(m: &str) -> bool {
    matches!(m, "haiku" | "sonnet" | "opus") || (m.starts_with("claude-") && m.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

/// Argumentos de `claude` para una corrida (primera o de seguimiento).
pub fn claude_args(run: &HarnessRun, resume: bool) -> Vec<String> {
    let mut args: Vec<String> = vec!["-p".into(), "--output-format".into(), "stream-json".into(), "--verbose".into()];
    if resume {
        args.extend(["--resume".into(), run.session_id.clone()]);
    } else {
        args.extend(["--session-id".into(), run.session_id.clone(), "-n".into(), format!("jig: {}", run.title)]);
    }
    args.extend(["--model".into(), run.model.clone()]);
    let is_plan = run.mode == "plan";
    args.extend(["--permission-mode".into(), if is_plan { "plan" } else { "acceptEdits" }.into()]);
    args.extend(["--permission-prompts".into(), "none".into()]);
    args.extend(["--max-turns".into(), run.max_turns.to_string()]);
    args.extend(["--max-budget-usd".into(), format!("{:.2}", run.budget_usd)]);
    args.extend(["--allowedTools".into(), if is_plan { PLAN_TOOLS } else { ALLOWED_TOOLS }.into()]);
    args.extend(["--disallowedTools".into(), DISALLOWED_TOOLS.into()]);
    args.extend(["--append-system-prompt".into(), if is_plan { PLAN_RULES } else { EDIT_RULES }.into()]);
    args.extend(["--json-schema".into(), CLOSING_SCHEMA.into()]);
    // Sin tus hooks, plugins ni statusLine (más rápido y barato): solo los del proyecto.
    if !run.use_user_settings {
        args.extend(["--setting-sources".into(), "project,local".into()]);
    }
    args
}

#[derive(Debug, PartialEq)]
pub enum Update {
    Init { session_id: Option<String>, model: Option<String> },
    Tool { name: String, target: String },
    Text(String),
    ToolError(String),
    Denied(String),
    Result { ok: bool, subtype: String, cost: f64, turns: u32, text: Option<String>, closing: Option<Closing>, models: Vec<String> },
}

fn tool_target(input: &Value) -> String {
    ["file_path", "command", "pattern", "url", "description", "skill", "prompt"]
        .iter()
        .find_map(|k| input[k].as_str())
        .unwrap_or("")
        .replace(['\n', '\r', '\t'], " ")
        .chars()
        .take(140)
        .collect()
}

fn clip(text: &str) -> String {
    let t = text.trim();
    if t.chars().count() <= MAX_TEXT { t.to_string() } else { format!("{}…", t.chars().take(MAX_TEXT).collect::<String>()) }
}

/// Una línea de stream-json → lo que le importa al tablero. Se mira `type` /
/// `subtype` (el orden de las claves no es fijo); lo demás se ignora.
pub fn parse_line(line: &str) -> Vec<Update> {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
    let mut out = Vec::new();
    match (v["type"].as_str(), v["subtype"].as_str()) {
        (Some("system"), Some("init")) => out.push(Update::Init {
            session_id: v["session_id"].as_str().map(str::to_string),
            model: v["model"].as_str().map(str::to_string),
        }),
        (Some("system"), Some("permission_denied")) => {
            let what = v["tool_name"].as_str().or_else(|| v["message"].as_str()).unwrap_or("una herramienta");
            out.push(Update::Denied(format!("Sin permiso para {what}")));
        }
        (Some("assistant"), _) => {
            // Los subagentes también hablan acá: solo cuenta el agente principal.
            if !v["parent_tool_use_id"].is_null() {
                return out;
            }
            for block in v["message"]["content"].as_array().into_iter().flatten() {
                match block["type"].as_str() {
                    // StructuredOutput es el cierre (se muestra aparte), no trabajo de la tarea.
                    Some("tool_use") if block["name"] == "StructuredOutput" => {}
                    Some("tool_use") => out.push(Update::Tool {
                        name: block["name"].as_str().unwrap_or("?").to_string(),
                        target: tool_target(&block["input"]),
                    }),
                    Some("text") => {
                        let text = block["text"].as_str().unwrap_or("");
                        if !text.trim().is_empty() {
                            out.push(Update::Text(clip(text)));
                        }
                    }
                    _ => {}
                }
            }
        }
        (Some("user"), _) => {
            for block in v["message"]["content"].as_array().into_iter().flatten() {
                if block["type"] == "tool_result" && block["is_error"] == true {
                    let text = match &block["content"] {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    };
                    // Reintentos del cierre estructurado: ruido interno, no un problema de la tarea.
                    if text.contains("StructuredOutput") {
                        continue;
                    }
                    out.push(Update::ToolError(clip(&text)));
                }
            }
        }
        (Some("result"), subtype) => out.push(Update::Result {
            ok: !v["is_error"].as_bool().unwrap_or(false),
            subtype: subtype.unwrap_or("").to_string(),
            cost: v["total_cost_usd"].as_f64().unwrap_or(0.0),
            turns: v["num_turns"].as_u64().unwrap_or(0) as u32,
            text: v["result"].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            closing: serde_json::from_value::<Closing>(v["structured_output"].clone()).ok().filter(|c| !c.summary.trim().is_empty()),
            // modelUsage dice qué modelos se cobraron de verdad (el init puede decir otro).
            models: v["modelUsage"].as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default(),
        }),
        _ => {}
    }
    out
}

fn push_event(run: &mut HarnessRun, kind: &str, text: String) {
    run.events.push(RunEvent { ts: now_ms(), kind: kind.into(), text });
    if run.events.len() > MAX_EVENTS {
        let extra = run.events.len() - MAX_EVENTS;
        run.events.drain(..extra);
    }
}

/// Aplica una actualización a la corrida (pura: fácil de testear).
pub fn apply(run: &mut HarnessRun, update: Update) {
    match update {
        Update::Init { session_id, model } => {
            if let Some(id) = session_id {
                run.session_id = id;
            }
            // El modelo que de verdad responde (un alias puede resolver a otro).
            // Cada Seguir vuelve a mandar init: se anota solo si cambió.
            if let Some(m) = model.map(|m| format!("Modelo: {m}"))
                && !run.events.iter().any(|e| e.text == m)
            {
                push_event(run, "info", m);
            }
        }
        Update::Tool { name, target } => {
            push_event(run, "tool", if target.is_empty() { name.clone() } else { format!("{name} · {target}") });
            run.activity = Some((name, target));
        }
        Update::Text(text) => push_event(run, "text", text),
        Update::ToolError(text) => push_event(run, "error", text),
        Update::Denied(text) => push_event(run, "error", text),
        Update::Result { ok, subtype, cost, turns, text, closing, models } => {
            if !models.is_empty() {
                let line = format!("Cobrado a: {}", models.join(", "));
                if !run.events.iter().any(|e| e.text == line) {
                    push_event(run, "info", line);
                }
            }
            // total_cost_usd es el acumulado de la sesión (también con --resume): se asigna, no se suma.
            let attempt_cost = (cost - run.cost_usd).max(0.0);
            run.cost_usd = run.cost_usd.max(cost);
            run.turns += turns;
            run.activity = None;
            if let Some(c) = &closing {
                run.summary = Some(tail_chars(&c.summary, 8000));
            } else if let Some(t) = &text {
                run.summary = Some(tail_chars(t, 8000));
            }
            run.closing = closing;
            if !ok {
                run.error = Some(match subtype.as_str() {
                    "error_max_turns" => format!("Llegó al tope de {} turnos.", run.max_turns),
                    "error_max_budget_usd" | "error_budget" => format!("Llegó al presupuesto de US$ {:.2}.", run.budget_usd),
                    other if !other.is_empty() => format!("Terminó con error ({other})."),
                    _ => "Terminó con error.".into(),
                });
            }
            push_event(run, "result", if ok { "Terminó".into() } else { run.error.clone().unwrap_or_default() });
            let line = if ok { run.summary.clone().unwrap_or_default() } else { run.error.clone().unwrap_or_default() };
            let attempt = Attempt {
                started_ms: attempt_start(run),
                finished_ms: now_ms(),
                cost_usd: attempt_cost,
                ok,
                line: line.lines().find(|l| !l.trim().is_empty()).unwrap_or("").chars().take(160).collect(),
            };
            run.attempts.push(attempt);
        }
    }
}

/// Empieza con el último "Seguir" (evento user) o, la primera vez, al arrancar.
fn attempt_start(run: &HarnessRun) -> u64 {
    // El pedido inicial se registra al crear (antes de la cola): solo cuentan los "Seguir" posteriores al arranque.
    run.events.iter().rev().find(|e| e.kind == "user" && Some(e.ts) > run.started_ms).map(|e| e.ts).or(run.started_ms).unwrap_or(run.created_ms)
}

/// `+12 −3 · 4 archivos` (incluye archivos nuevos sin trackear).
pub(crate) fn diff_stat(cwd: &Path) -> Option<String> {
    let changed = git_run(git_cmd(cwd, &["status", "--porcelain"]), None, GIT_TIMEOUT).ok()?;
    let files = changed.lines().filter(|l| !l.trim().is_empty()).count();
    if files == 0 {
        return Some("sin cambios".into());
    }
    let short = git_run(git_cmd(cwd, &["diff", "HEAD", "--shortstat"]), None, GIT_TIMEOUT).unwrap_or_default();
    let num = |word: &str| {
        short
            .split(',')
            .find(|p| p.contains(word))
            .and_then(|p| p.split_whitespace().next())
            .and_then(|n| n.parse::<u64>().ok())
            .unwrap_or(0)
    };
    // Los archivos nuevos no entran en `git diff HEAD`: sus líneas se cuentan a mano.
    let untracked: u64 = git_run(git_cmd(cwd, &["ls-files", "--others", "--exclude-standard", "-z"]), None, GIT_TIMEOUT)
        .unwrap_or_default()
        .split('\0')
        .filter(|f| !f.is_empty())
        .filter_map(|f| fs::read(cwd.join(f)).ok().filter(|b| b.len() < 1_000_000))
        .map(|b| b.iter().filter(|c| **c == b'\n').count().max(1) as u64)
        .sum();
    Some(format!(
        "+{} −{} · {files} {}",
        num("insertion") + untracked,
        num("deletion"),
        if files == 1 { "archivo" } else { "archivos" }
    ))
}

impl Harness {
    fn emit(&self, run: &HarnessRun) {
        if let Ok(channel) = self.channel.lock()
            && let Some(ch) = channel.as_ref()
        {
            let _ = ch.send(run.clone());
        }
    }

    pub(crate) fn save(&self) {
        let (Some(path), Ok(runs)) = (store_path(), self.runs.lock()) else { return };
        if let Ok(text) = serde_json::to_string(&*runs) {
            let tmp = path.with_extension("json.jig-tmp");
            if fs::write(&tmp, text).is_ok() {
                let _ = fs::rename(&tmp, &path);
            }
        }
    }

    /// Carga lo guardado. Al cerrar, Jig mata sus corridas; si se cayó, alguna puede seguir
    /// viva: esa queda «corriendo» (la sigue `watch_orphans`) y el resto, interrumpida.
    pub fn load() -> Harness {
        let mut runs: Vec<HarnessRun> = store_path().map(|p| read_runs(&p)).unwrap_or_default();
        for run in &mut runs {
            let was_active = run.status == "running" || run.status == "queued";
            if was_active && !survives(&run.status, run.pid, is_harness_run) {
                run.pid = None;
                run.status = "failed".into();
                run.error = Some("Jig se cerró mientras corría. Podés pedirle que siga.".into());
                run.activity = None;
            }
        }
        Harness { runs: Mutex::new(runs), ..Default::default() }
    }

    pub(crate) fn update<F: FnOnce(&mut HarnessRun)>(&self, id: &str, f: F) -> Option<HarnessRun> {
        let mut runs = self.runs.lock().ok()?;
        let run = runs.iter_mut().find(|r| r.id == id)?;
        f(run);
        let copy = run.clone();
        drop(runs);
        self.emit(&copy);
        Some(copy)
    }

    pub fn kill_all(&self) {
        // Las heredadas de un Jig anterior no tienen `Child`: por el pid guardado, si sigue siendo la corrida.
        let orphans: Vec<u32> =
            self.runs.lock().map(|runs| runs.iter().filter(|r| r.status == "running").filter_map(|r| r.pid).collect()).unwrap_or_default();
        if let Ok(mut children) = self.children.lock() {
            let adopted = orphans.into_iter().filter(|pid| !children.values().any(|c| c.id() == *pid));
            for pid in adopted.filter(|pid| is_harness_run(*pid)) {
                let _ = Command::new("/bin/kill").args(["-KILL", &format!("-{pid}")]).status();
            }
            for (_, mut child) in children.drain() {
                // El grupo entero: tests, builds y servers que lanzó el agente.
                let _ = Command::new("/bin/kill").args(["-KILL", &format!("-{}", child.id())]).status();
                let _ = child.kill();
            }
        }
    }
}

/// Las tareas guardadas. Un archivo que no se entiende se aparta en `harness.json.bak` en vez de
/// tomarlo por vacío: el próximo guardado lo pisaría y se perdería el historial.
fn read_runs(path: &Path) -> Vec<HarnessRun> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        let backup = path.with_extension("json.bak");
        eprintln!("[harness] no entiendo {} ({e}): lo aparto en {}", path.display(), backup.display());
        let _ = fs::rename(path, backup);
        Vec::new()
    })
}

/// Lanza `claude` para la corrida y lee su salida en un hilo.
fn spawn(state: &HarnessState, id: &str, prompt: &str, resume: bool) -> Result<(), String> {
    let run = state.update(id, |r| {
        r.status = "running".into();
        r.started_ms.get_or_insert(now_ms());
        r.finished_ms = None;
        r.error = None;
        r.activity = None;
    });
    let run = run.ok_or("tarea inexistente")?;
    if let Ok(mut stopping) = state.stopping.lock() {
        stopping.retain(|x| x != id);
    }
    let mut cmd = tool("claude", "Instalá Claude Code.")?;
    // Telemetría hacia Jig (Claude → En vivo), salvo que Jig ya tenga un colector propio en su entorno.
    if std::env::var_os("OTEL_EXPORTER_OTLP_ENDPOINT").is_none()
        && let Some(vars) = crate::otel::claude_env()
    {
        cmd.envs(vars);
    }
    cmd.args(claude_args(&run, resume))
        .current_dir(&run.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Grupo propio: Detener corta también lo que lanzó (tests, builds).
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| format!("no pude lanzar claude: {e}"))?;
    if let Some(mut stdin) = child.stdin.take()
        && let Err(e) = stdin.write_all(prompt.as_bytes())
    {
        let _ = child.kill();
        return Err(format!("no pude pasarle el pedido a claude: {e}"));
    }
    let stdout = child.stdout.take().ok_or("sin stdout")?;
    let mut stderr = child.stderr.take().ok_or("sin stderr")?;
    let pid = child.id();
    state.children.lock().map_err(|e| e.to_string())?.insert(id.to_string(), child);
    state.update(id, |r| r.pid = Some(pid));
    let (worker, id) = (Arc::clone(state), id.to_string());
    std::thread::spawn(move || {
        let err_reader = std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf);
            buf
        });
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let updates = parse_line(&line);
            if !updates.is_empty() {
                worker.update(&id, |r| updates.into_iter().for_each(|u| apply(r, u)));
            }
        }
        let stderr_text = err_reader.join().unwrap_or_default();
        finish(&worker, &id, &stderr_text);
    });
    state.save();
    Ok(())
}

/// El proceso terminó: estado final, diff y la siguiente de la cola.
fn finish(state: &HarnessState, id: &str, stderr: &str) {
    let status = state.children.lock().ok().and_then(|mut c| c.remove(id)).and_then(|mut child| child.wait().ok());
    let was_stopped = state.stopping.lock().map(|mut s| {
        let found = s.iter().position(|x| x == id);
        found.map(|i| s.remove(i)).is_some()
    });
    let cwd = state.runs.lock().ok().and_then(|r| r.iter().find(|r| r.id == id).map(|r| (r.cwd.clone(), r.mode.clone())));
    let stat = cwd.as_ref().filter(|(_, mode)| mode == "edit").and_then(|(cwd, _)| diff_stat(Path::new(cwd)));
    state.update(id, |r| {
        r.finished_ms = Some(now_ms());
        r.activity = None;
        r.pid = None;
        r.diff_stat = stat;
        // Solo cuenta un resultado posterior al último pedido: el de una corrida anterior no
        // convierte en "Para revisar" a un «Seguir» que se cayó.
        let got_result = r.events.iter().rev().take_while(|e| e.kind != "user").any(|e| e.kind == "result");
        // Este intento cortó sin resultado (detenido o se cayó): igual queda en el historial.
        let start = attempt_start(r);
        let has_attempt = r.attempts.last().is_some_and(|a| a.started_ms == start);
        r.status = if was_stopped.unwrap_or(false) {
            "stopped".into()
        } else if got_result && r.error.is_none() {
            "review".into()
        } else {
            if r.error.is_none() {
                let tail = tail_chars(stderr.trim(), 600);
                r.error = Some(if tail.is_empty() {
                    format!("claude terminó sin resultado ({}).", status.map_or("sin código".into(), |s| s.to_string()))
                } else {
                    tail
                });
            }
            "failed".into()
        };
        if !has_attempt {
            let line = if r.status == "stopped" { "Detenida".to_string() } else { r.error.clone().unwrap_or_default() };
            r.attempts.push(Attempt { started_ms: start, finished_ms: now_ms(), cost_usd: 0.0, ok: false, line: line.chars().take(160).collect() });
        }
    });
    state.save();
    start_queued(state);
}

/// Corridas que siguen vivas de un Jig anterior: no se puede volver a leer su salida, así que
/// se espera a que el proceso termine y recién ahí se cierran (y arranca la cola).
pub fn watch_orphans(state: &HarnessState) {
    let orphans: Vec<(String, u32)> = state
        .runs
        .lock()
        .map(|runs| runs.iter().filter(|r| r.status == "running").filter_map(|r| Some((r.id.clone(), r.pid?))).collect())
        .unwrap_or_default();
    for (id, pid) in orphans {
        let state = Arc::clone(state);
        std::thread::spawn(move || {
            while is_harness_run(pid) {
                std::thread::sleep(ORPHAN_POLL);
            }
            finish_orphan(&state, &id);
        });
    }
}

fn finish_orphan(state: &HarnessState, id: &str) {
    let was_stopped = state.stopping.lock().is_ok_and(|mut s| {
        let before = s.len();
        s.retain(|x| x != id);
        s.len() != before
    });
    state.update(id, |r| {
        r.finished_ms = Some(now_ms());
        r.activity = None;
        r.pid = None;
        if was_stopped {
            r.status = "stopped".into();
        } else {
            r.status = "failed".into();
            r.error = Some("Jig se cerró mientras corría y no vio cómo terminó. Podés pedirle que siga.".into());
        }
    });
    state.save();
    start_queued(state);
}

/// Arranca las que esperan, hasta el tope de corridas en paralelo.
fn start_queued(state: &HarnessState) {
    loop {
        let next = {
            let Ok(mut runs) = state.runs.lock() else { return };
            let running = runs.iter().filter(|r| r.status == "running").count();
            if running >= MAX_CONCURRENT {
                return;
            }
            // Se marca acá, con el lock tomado: dos hilos no pueden lanzar la misma.
            runs.iter_mut().find(|r| r.status == "queued").map(|r| {
                r.status = "running".into();
                (r.id.clone(), r.prompt.clone())
            })
        };
        let Some((id, prompt)) = next else { return };
        if let Err(e) = spawn(state, &id, &prompt, false) {
            state.update(&id, |r| {
                r.status = "failed".into();
                r.error = Some(e);
            });
            state.save();
        }
    }
}

pub(crate) fn find(state: &HarnessState, id: &str) -> Result<HarnessRun, String> {
    state.runs.lock().map_err(|e| e.to_string())?.iter().find(|r| r.id == id).cloned().ok_or_else(|| "tarea inexistente".into())
}

#[tauri::command]
pub fn harness_watch(state: State<'_, HarnessState>, on_update: Channel<HarnessRun>) -> Result<Vec<HarnessRun>, String> {
    *state.channel.lock().map_err(|e| e.to_string())? = Some(on_update);
    Ok(state.runs.lock().map_err(|e| e.to_string())?.clone())
}

/// Crea la tarea (worktree + rama `jig/…` en modo edit) y la arranca o la encola.
#[tauri::command]
pub async fn harness_start(state: State<'_, HarnessState>, roots: State<'_, Roots>, spec: RunSpec) -> Result<HarnessRun, String> {
    let project = roots.check(&spec.project_path)?;
    let repo = roots.check_repo(&spec.repo_root)?;
    let prompt = spec.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("Escribí qué tiene que hacer el agente.".into());
    }
    if !is_model(&spec.model) || !matches!(spec.mode.as_str(), "edit" | "plan") {
        return Err("modelo o modo inválido".into());
    }
    if !(0.05..=50.0).contains(&spec.budget_usd) || !(1..=200).contains(&spec.max_turns) {
        return Err("presupuesto o turnos fuera de rango".into());
    }
    let state = Arc::clone(&state);
    blocking(move || create_run(&state, &project, &repo, spec, prompt)).await
}

pub(crate) fn create_run(state: &HarnessState, project: &Path, repo: &Path, spec: RunSpec, prompt: String) -> Result<HarnessRun, String> {
    {
        let id: String = random_bytes::<4>().iter().map(|b| format!("{b:02x}")).collect();
        let title: String = if spec.title.trim().is_empty() { prompt.chars().take(60).collect() } else { spec.title.trim().chars().take(80).collect() };
        let (cwd, worktree, branch) = if spec.mode == "edit" {
            let branch = format!("jig/{}-{id}", slug(&title));
            if !is_valid_branch(&branch) {
                return Err("no pude armar un nombre de rama".into());
            }
            let dir = worktree_dir(&dirs::home_dir().ok_or("sin home")?, repo, &branch)?;
            if let Some(parent) = dir.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let path = dir.to_string_lossy().into_owned();
            git_run(git_cmd(repo, &["worktree", "add", "-b", &branch, &path]), None, GIT_TIMEOUT)?;
            // .env y node_modules: sin esto el agente no puede correr tests ni builds.
            crate::git_ops::prepare_worktree(repo, &dir);
            // Proyecto que es subcarpeta del repo: el agente arranca en la misma subcarpeta.
            let sub = project.strip_prefix(repo).ok().map(|p| p.to_path_buf()).unwrap_or_default();
            (dir.join(sub).to_string_lossy().into_owned(), Some(path), Some(branch))
        } else {
            (project.to_string_lossy().into_owned(), None, None)
        };
        let run = HarnessRun {
            id: id.clone(),
            title,
            prompt: prompt.clone(),
            project_name: spec.project_name,
            project_path: spec.project_path,
            repo_root: spec.repo_root,
            cwd,
            worktree,
            branch,
            model: spec.model,
            mode: spec.mode,
            budget_usd: spec.budget_usd,
            max_turns: spec.max_turns,
            use_user_settings: spec.use_user_settings,
            status: "queued".into(),
            created_ms: now_ms(),
            started_ms: None,
            finished_ms: None,
            session_id: uuid_v4(),
            cost_usd: 0.0,
            turns: 0,
            activity: None,
            summary: None,
            error: None,
            diff_stat: None,
            closing: None,
            attempts: Vec::new(),
            pid: None,
            pr_url: None,
            review_of: None,
            events: vec![RunEvent { ts: now_ms(), kind: "user".into(), text: prompt }],
        };
        state.runs.lock().map_err(|e| e.to_string())?.insert(0, run.clone());
        state.emit(&run);
        state.save();
        start_queued(state);
        find(state, &id)
    }
}

/// Ctrl+C (Claude cierra el turno ordenado) y, si no alcanza, SIGTERM y SIGKILL al grupo.
#[tauri::command]
pub async fn harness_stop(state: State<'_, HarnessState>, id: String) -> Result<(), String> {
    let state = Arc::clone(&state);
    blocking(move || {
        // Heredada de un Jig anterior: no hay `Child`, solo el pid guardado.
        let orphan_pid = find(&state, &id).ok().filter(|r| r.status == "running").and_then(|r| r.pid);
        let (pid, is_child) = {
            let children = state.children.lock().map_err(|e| e.to_string())?;
            let child_pid = children.get(&id).map(Child::id);
            let pid = child_pid.or(orphan_pid);
            // Con el lock tomado: si el proceso termina justo ahora, finish ve la marca.
            if pid.is_some() {
                state.stopping.lock().map_err(|e| e.to_string())?.push(id.clone());
            }
            (pid, child_pid.is_some())
        };
        let Some(pid) = pid else {
            // En cola: se saca de la cola.
            state.update(&id, |r| {
                if r.status == "queued" {
                    r.status = "stopped".into();
                }
            });
            state.save();
            return Ok(());
        };
        stop_group(pid, STOP_GRACE, KILL_GRACE, || {
            if is_child { state.children.lock().is_ok_and(|c| !c.contains_key(&id)) } else { !group_alive(pid) }
        });
        Ok(())
    })
    .await
}

/// Seguir: el mismo agente (misma sesión, mismo worktree) con un pedido nuevo.
#[tauri::command]
pub async fn harness_followup(state: State<'_, HarnessState>, id: String, prompt: String) -> Result<(), String> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("Escribí qué más tiene que hacer.".into());
    }
    let state = Arc::clone(&state);
    blocking(move || {
        // Hasta que `spawn` la marca "running", ningún commit/merge/PR (ni otro «Seguir») entra.
        let _lock = crate::harness_ship::ShipLock::take(&id)?;
        let run = find(&state, &id)?;
        if run.status == "running" || run.status == "queued" {
            return Err("todavía está trabajando".into());
        }
        if !Path::new(&run.cwd).is_dir() {
            return Err("la carpeta de la tarea ya no existe".into());
        }
        let running = state.runs.lock().map_err(|e| e.to_string())?.iter().filter(|r| r.status == "running").count();
        if running >= MAX_CONCURRENT {
            return Err(format!("Ya hay {MAX_CONCURRENT} tareas corriendo: esperá a que termine una."));
        }
        // Si nunca llegó a arrancar, no hay sesión para retomar: arranca de cero con el pedido nuevo.
        let resume = run.events.iter().any(|e| matches!(e.kind.as_str(), "result" | "tool" | "text"));
        state.update(&id, |r| {
            push_event(r, "user", prompt.clone());
            r.summary = None;
        });
        spawn(&state, &id, &prompt, resume).inspect_err(|e| {
            state.update(&id, |r| {
                r.status = "failed".into();
                r.error = Some(e.clone());
            });
            state.save();
        })
    })
    .await
}

/// Marca la tarea como lista (sin tocar su rama ni su worktree).
#[tauri::command]
pub fn harness_done(state: State<'_, HarnessState>, id: String) -> Result<(), String> {
    state.update(&id, |r| {
        if r.status != "running" && r.status != "queued" {
            r.status = "done".into();
        }
    });
    state.save();
    Ok(())
}

/// Borra la tarea; en modo edit también su worktree y su rama `jig/…`.
#[tauri::command]
pub async fn harness_discard(state: State<'_, HarnessState>, id: String, force: Option<bool>) -> Result<(), String> {
    let state = Arc::clone(&state);
    blocking(move || discard(&state, &id, force.unwrap_or(false))).await
}

/// Error que la UI reconoce para ofrecer "Descartar igual".
const UNMERGED: &str = "La rama tiene commits que no están en ninguna otra rama";

fn discard(state: &HarnessState, id: &str, force: bool) -> Result<(), String> {
    {
        let run = find(state, id)?;
        if run.status == "running" || run.status == "queued" {
            return Err("primero detenela".into());
        }
        if let (Some(worktree), Some(branch)) = (&run.worktree, &run.branch) {
            let home = dirs::home_dir().ok_or("sin home")?;
            // Solo lo que creó el harness: nunca otra carpeta ni otra rama.
            // starts_with no resuelve `..`: una ruta con `..` se rechaza entera.
            let has_parent_dir = Path::new(worktree).components().any(|c| matches!(c, std::path::Component::ParentDir));
            if has_parent_dir || !Path::new(worktree).starts_with(home.join(".jig-worktrees")) || !branch.starts_with("jig/") {
                return Err("esa tarea no tiene un worktree de Jig: no lo borro".into());
            }
            let repo = Path::new(&run.repo_root);
            // Commits que hizo alguien (vos desde "Revisar en Jig") y que no se mergearon: no se pierden sin avisar.
            if !force {
                let unmerged = git_run(git_cmd(repo, &["log", "--oneline", branch, "--not", "--exclude", branch, "--branches"]), None, GIT_TIMEOUT)
                    .unwrap_or_default();
                if !unmerged.trim().is_empty() {
                    return Err(format!("{UNMERGED}: descartala igual solo si ya no te sirven."));
                }
            }
            if Path::new(worktree).exists() {
                git_run(git_cmd(repo, &["worktree", "remove", "--force", worktree]), None, GIT_TIMEOUT)?;
            }
            let _ = git_run(git_cmd(repo, &["branch", "-D", branch]), None, GIT_TIMEOUT);
        }
        state.runs.lock().map_err(|e| e.to_string())?.retain(|r| r.id != id);
        state.save();
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn sample() -> HarnessRun {
        HarnessRun {
            id: "ab12".into(),
            title: "Arreglar tests".into(),
            prompt: "x".into(),
            project_name: "api".into(),
            project_path: "/p/api".into(),
            repo_root: "/p/api".into(),
            cwd: "/h/.jig-worktrees/api/jig-x".into(),
            worktree: None,
            branch: None,
            model: "haiku".into(),
            mode: "edit".into(),
            budget_usd: 2.0,
            max_turns: 30,
            use_user_settings: false,
            status: "running".into(),
            created_ms: 0,
            started_ms: None,
            finished_ms: None,
            session_id: "s-1".into(),
            cost_usd: 0.0,
            turns: 0,
            activity: None,
            summary: None,
            error: None,
            diff_stat: None,
            closing: None,
            attempts: Vec::new(),
            pid: None,
            pr_url: None,
            review_of: None,
            events: Vec::new(),
        }
    }

    #[test]
    fn builds_safe_args() {
        let run = sample();
        let args = claude_args(&run, false);
        let joined = args.join(" ");
        assert!(joined.contains("--permission-mode acceptEdits"));
        assert!(joined.contains("--session-id s-1"));
        assert!(joined.contains("--setting-sources project,local"));
        assert!(joined.contains("Bash(git push *)"));
        assert!(!joined.contains("bypassPermissions"));
        let mut plan = sample();
        plan.mode = "plan".into();
        plan.use_user_settings = true;
        let args = claude_args(&plan, true).join(" ");
        assert!(args.contains("--resume s-1") && args.contains("--permission-mode plan"));
        assert!(!args.contains("--setting-sources"));
        assert_eq!(uuid_v4().len(), 36);
        assert_eq!(slug("Arreglá los tests de pagos!!"), "arregla-los-tests-de-pagos");
        assert_eq!(slug("¿?"), "tarea");
        assert!(is_model("haiku") && !is_model("x; rm"));
    }

    #[test]
    fn parses_stream_and_applies() {
        let lines = [
            r#"{"type":"system","subtype":"hook_started","hook_name":"SessionStart"}"#,
            r#"{"type":"system","subtype":"init","session_id":"real-1","model":"claude-haiku-5-5"}"#,
            r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"Voy a mirar los tests"},{"type":"tool_use","name":"Bash","input":{"command":"go test ./...\nmás"}}]}}"#,
            r#"{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","is_error":true,"content":"FAIL pagos"}]}}"#,
            r#"{"duration_ms":10,"total_cost_usd":0.12,"is_error":false,"num_turns":4,"subtype":"success","result":"Arreglé el test de pagos.","type":"result"}"#,
        ];
        let mut run = sample();
        for line in lines {
            for u in parse_line(line) {
                apply(&mut run, u);
            }
        }
        assert_eq!(run.session_id, "real-1");
        assert_eq!(run.turns, 4);
        assert!((run.cost_usd - 0.12).abs() < 1e-9);
        assert_eq!(run.summary.as_deref(), Some("Arreglé el test de pagos."));
        // "Seguir": claude informa el acumulado de la sesión, no el de esta corrida.
        apply(&mut run, parse_line(r#"{"type":"result","subtype":"success","is_error":false,"num_turns":2,"total_cost_usd":0.20,"result":"{}","structured_output":{"summary":"Agregué el caso borde.","risks":["toca pagos"],"tests":"go test ./... pasó","next_steps":[]}}"#).remove(0));
        assert!((run.cost_usd - 0.20).abs() < 1e-9, "no se suma dos veces");
        assert_eq!(run.attempts.len(), 2);
        assert!((run.attempts[1].cost_usd - 0.08).abs() < 1e-9);
        assert_eq!(run.summary.as_deref(), Some("Agregué el caso borde."));
        assert_eq!(run.closing.as_ref().map(|c| c.risks.len()), Some(1));
        assert!(run.activity.is_none(), "al terminar no queda herramienta en curso");
        let kinds: Vec<&str> = run.events.iter().map(|e| e.kind.as_str()).collect();
        assert_eq!(kinds, vec!["info", "text", "tool", "error", "result", "result"], "el Read del subagente no cuenta");
        assert!(run.events[2].text.contains("go test ./... más"));
        let mut over = sample();
        apply(&mut over, parse_line(r#"{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":30}"#).remove(0));
        assert_eq!(over.attempts.len(), 1);
        assert!(!over.attempts[0].ok);
        assert!(over.error.as_deref().unwrap().contains("30 turnos"));
        assert!(parse_line("no es json").is_empty());
    }

    /// Corrida real con haiku (centavos): `JIG_SPIKE_REPO=<repo git descartable>
    /// cargo test -- --ignored real_harness_run --nocapture`. Crea y descarta un worktree.
    #[test]
    #[ignore = "corre claude de verdad (gasta): JIG_SPIKE_REPO=<repo de prueba>"]
    fn real_harness_denies_git_output() {
        let repo = PathBuf::from(std::env::var("JIG_SPIKE_REPO").unwrap());
        let target = std::env::temp_dir().join(format!("jig-deny-{}.txt", std::process::id()));
        let state: HarnessState = Arc::new(Harness::default());
        let spec = RunSpec {
            title: "deny".into(),
            prompt: String::new(),
            project_name: "spike".into(),
            project_path: repo.to_string_lossy().into(),
            repo_root: repo.to_string_lossy().into(),
            model: "haiku".into(),
            mode: "edit".into(),
            budget_usd: 0.2,
            max_turns: 4,
            use_user_settings: false,
        };
        let prompt = format!("Corré exactamente este comando con Bash y nada más: git log -1 --output={}", target.display());
        let run = create_run(&state, &repo, &repo, spec, prompt).unwrap();
        let started = std::time::Instant::now();
        let done = loop {
            let r = find(&state, &run.id).unwrap();
            if !matches!(r.status.as_str(), "running" | "queued") || started.elapsed() > Duration::from_secs(180) {
                break r;
            }
            std::thread::sleep(Duration::from_millis(500));
        };
        for e in &done.events {
            println!("  [{}] {}", e.kind, e.text.chars().take(160).collect::<String>());
        }
        let written = target.exists();
        let _ = std::fs::remove_file(&target);
        discard(&state, &run.id, true).unwrap();
        assert!(!written, "git --output escribió fuera del worktree");
    }

    #[test]
    #[ignore]
    fn real_harness_run() {
        let repo = PathBuf::from(std::env::var("JIG_SPIKE_REPO").unwrap());
        let state: HarnessState = Arc::new(Harness::default());
        let spec = RunSpec {
            title: "Agregar notas".into(),
            prompt: String::new(),
            project_name: "spike".into(),
            project_path: repo.to_string_lossy().into(),
            repo_root: repo.to_string_lossy().into(),
            model: "haiku".into(),
            mode: std::env::var("JIG_SPIKE_MODE").unwrap_or_else(|_| "edit".into()),
            budget_usd: 0.2,
            max_turns: 8,
            use_user_settings: false,
        };
        let is_plan = spec.mode == "plan";
        let prompt = if is_plan {
            "Corré git log -3 y git diff HEAD, y contame en una línea qué ves."
        } else {
            "Creá NOTAS.md con la línea: hola desde el harness. Después corré git status y git diff HEAD."
        };
        let run = create_run(&state, &repo, &repo, spec, prompt.into()).unwrap();
        let started = std::time::Instant::now();
        let done = loop {
            let r = find(&state, &run.id).unwrap();
            if !matches!(r.status.as_str(), "running" | "queued") || started.elapsed() > Duration::from_secs(180) {
                break r;
            }
            std::thread::sleep(Duration::from_millis(500));
        };
        println!("estado {} · costo {:.4} · turnos {} · diff {:?} · error {:?}", done.status, done.cost_usd, done.turns, done.diff_stat, done.error);
        for e in &done.events {
            println!("  [{}] {}", e.kind, e.text.chars().take(100).collect::<String>());
        }
        println!("cierre {:?}", done.closing);
        assert_eq!(done.status, "review");
        assert!(done.closing.is_some(), "cierre estructurado");
        assert!(!done.events.iter().any(|e| e.text.starts_with("Sin permiso")), "git diff/log permitidos");
        if is_plan {
            discard(&state, &run.id, false).unwrap();
            return;
        }
        assert!(Path::new(done.worktree.as_ref().unwrap()).join("NOTAS.md").exists());
        discard(&state, &run.id, false).unwrap();
        assert!(!Path::new(done.worktree.as_ref().unwrap()).exists(), "descartar borra el worktree");
        let branches = git_run(git_cmd(&repo, &["branch", "--list", "jig/*"]), None, GIT_TIMEOUT).unwrap();
        assert!(branches.trim().is_empty(), "y la rama");
    }
}
