//! Tu uso de Claude Code, calculado de las conversaciones locales
//! (`~/.claude/projects/**/*.jsonl`, incluidos los subagentes): tokens, costo
//! equivalente de la API, modelos, proyectos, skills, agentes y herramientas.
//!
//! Son GB de JSONL: cada archivo se resume una vez y el resumen queda en
//! `~/.config/jig/claude-stats.json`; solo se vuelven a leer los que cambiaron.
//! Claude Code borra las conversaciones de más de `cleanupPeriodDays` (30 por
//! defecto), pero el resumen guardado sigue: el histórico de Jig crece igual.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;

use crate::git::blocking;

/// Cambia si cambia cómo se resume un archivo: invalida el caché entero.
const CACHE_VERSION: u32 = 2;
const MAX_SCAN_DEPTH: usize = 7;
const PARALLEL_FILES: usize = 8;

/// $ por millón de tokens: entrada, salida, lectura de caché (fuente: tabla de
/// precios de la API, 2026-12). Escribir caché cuesta 1.25× (5 min) o 2× (1 h)
/// la entrada. El orden importa: gana el primer prefijo que coincide.
/// ponytail: Haiku 5.5 se cobra 5× con más de 100k tokens de entrada y acá va siempre la base.
const PRICES: [(&str, f64, f64, f64); 21] = [
    ("claude-fable-5-2", 8.0, 40.0, 0.20),
    ("claude-mythos-5-2", 8.0, 40.0, 0.20),
    ("claude-fable-5-1", 10.0, 50.0, 0.25),
    ("claude-mythos-5-1", 10.0, 50.0, 0.25),
    ("claude-fable-5", 10.0, 50.0, 1.0),
    ("claude-mythos-5", 10.0, 50.0, 1.0),
    ("claude-opus-5-6", 4.0, 20.0, 0.20),
    ("claude-opus-5-5", 4.0, 20.0, 0.20),
    ("claude-opus-5", 5.0, 25.0, 0.50),
    // Opus 4 y 4.1 costaban el triple que los 4.5 en adelante.
    ("claude-opus-4-1", 15.0, 75.0, 1.50),
    ("claude-opus-4-0", 15.0, 75.0, 1.50),
    ("claude-opus-4-2025", 15.0, 75.0, 1.50),
    ("claude-opus-4", 5.0, 25.0, 0.50),
    ("claude-sonnet-5-6", 2.0, 10.0, 0.10),
    ("claude-sonnet-5-5", 2.0, 10.0, 0.10),
    ("claude-sonnet-5", 2.0, 10.0, 0.20),
    ("claude-sonnet-4", 3.0, 15.0, 0.30),
    ("claude-haiku-5-5", 0.10, 0.50, 0.01),
    ("claude-haiku-4", 1.0, 5.0, 0.10),
    ("claude-3-5-haiku", 0.8, 4.0, 0.08),
    ("claude-3", 3.0, 15.0, 0.30),
];

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// US$ equivalentes a la API (con un plan Max no se pagan: sirven para comparar).
    pub cost: f64,
    pub messages: u64,
}

impl Tokens {
    fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.cost += o.cost;
        self.messages += o.messages;
    }
}

fn price_of(model: &str) -> Option<(f64, f64, f64)> {
    PRICES.iter().find(|(p, ..)| model.starts_with(p)).map(|(_, i, o, r)| (*i, *o, *r))
}

/// Tokens y costo de un `message.usage` de la API.
fn tokens_of(model: &str, usage: &Value) -> Tokens {
    let n = |k: &str| usage[k].as_u64().unwrap_or(0);
    let (input, output, read, write) = (
        n("input_tokens"),
        n("output_tokens"),
        n("cache_read_input_tokens"),
        n("cache_creation_input_tokens"),
    );
    let write_1h = usage["cache_creation"]["ephemeral_1h_input_tokens"].as_u64().unwrap_or(0).min(write);
    let write_5m = write - write_1h;
    let cost = price_of(model).map_or(0.0, |(pi, po, pr)| {
        (input as f64 * pi + output as f64 * po + read as f64 * pr + write_5m as f64 * pi * 1.25 + write_1h as f64 * pi * 2.0)
            / 1_000_000.0
    });
    Tokens { input, output, cache_read: read, cache_write: write, cost, messages: 1 }
}

/// Resumen de un archivo JSONL (una conversación o un subagente).
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileSummary {
    pub size: u64,
    pub mtime: u64,
    pub cwd: Option<String>,
    pub is_subagent: bool,
    /// Por hora UTC (`2026-12-05T22`): el frontend lo pasa a tu zona horaria.
    pub hours: BTreeMap<String, Tokens>,
    pub models: BTreeMap<String, Tokens>,
    pub skills: BTreeMap<String, u64>,
    pub agents: BTreeMap<String, u64>,
    pub tools: BTreeMap<String, u64>,
    pub first: Option<String>,
    pub last: Option<String>,
}

fn bump(map: &mut BTreeMap<String, u64>, key: &str) {
    *map.entry(key.to_string()).or_default() += 1;
}

fn file_stamp(path: &Path) -> (u64, u64) {
    let meta = fs::metadata(path).ok();
    let size = meta.as_ref().map_or(0, |m| m.len());
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    (size, mtime)
}

/// Cuenta herramientas, skills y subagentes de un mensaje de Claude.
fn count_tools(s: &mut FileSummary, content: &Value) {
    for block in content.as_array().into_iter().flatten() {
        if block["type"] != "tool_use" {
            continue;
        }
        let name = block["name"].as_str().unwrap_or("?");
        bump(&mut s.tools, name);
        match name {
            "Skill" => {
                if let Some(skill) = block["input"]["skill"].as_str() {
                    bump(&mut s.skills, skill);
                }
            }
            "Agent" | "Task" => {
                bump(&mut s.agents, block["input"]["subagent_type"].as_str().unwrap_or("general-purpose"));
            }
            _ => {}
        }
    }
}

/// Lee un JSONL línea por línea. Un mensaje se parte en varias líneas que
/// repiten el mismo `usage`: se cuenta una vez por `message.id`.
pub fn summarize(path: &Path) -> FileSummary {
    let (size, mtime) = file_stamp(path);
    let mut s = FileSummary {
        size,
        mtime,
        is_subagent: path.components().any(|c| c.as_os_str() == "subagents"),
        ..Default::default()
    };
    let Ok(file) = fs::File::open(path) else { return s };
    let mut seen: HashSet<String> = HashSet::new();
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        // Atajo barato: solo las respuestas de Claude traen usage.
        if !line.contains("\"type\":\"assistant\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v["type"] != "assistant" {
            continue;
        }
        let message = &v["message"];
        let model = message["model"].as_str().unwrap_or("desconocido");
        // `<synthetic>`: mensajes que arma Claude Code sin llamar a la API.
        if model.starts_with('<') {
            continue;
        }
        if s.cwd.is_none() {
            s.cwd = v["cwd"].as_str().map(str::to_string);
        }
        count_tools(&mut s, &message["content"]);
        let id = message["id"].as_str().or_else(|| v["uuid"].as_str()).unwrap_or("").to_string();
        if !seen.insert(id) || message["usage"].is_null() {
            continue;
        }
        let ts = v["timestamp"].as_str().unwrap_or("");
        let tokens = tokens_of(model, &message["usage"]);
        if ts.len() >= 13 && ts.is_char_boundary(13) {
            s.hours.entry(ts[..13].to_string()).or_default().add(&tokens);
            if s.first.as_deref().is_none_or(|f| ts < f) {
                s.first = Some(ts.to_string());
            }
            if s.last.as_deref().is_none_or(|l| ts > l) {
                s.last = Some(ts.to_string());
            }
        }
        s.models.entry(model.to_string()).or_default().add(&tokens);
    }
    s
}

pub(crate) fn jsonl_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // file_type no sigue symlinks: un link circular no nos hace girar.
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() && depth < MAX_SCAN_DEPTH {
            jsonl_files(&path, depth + 1, out);
        } else if kind.is_file() && path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    version: u32,
    files: HashMap<String, FileSummary>,
}

fn cache_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".config/jig/claude-stats.json"))
}

fn load_cache() -> Cache {
    let empty = Cache { version: CACHE_VERSION, files: HashMap::new() };
    let Some(path) = cache_path() else { return empty };
    let Ok(text) = fs::read_to_string(&path) else { return empty };
    match serde_json::from_str::<Cache>(&text) {
        Ok(c) if c.version == CACHE_VERSION => c,
        // Versión vieja o dañado: se guarda aparte (tiene histórico de transcripts ya borrados).
        _ => {
            let _ = fs::copy(&path, path.with_extension("json.bak"));
            empty
        }
    }
}

fn save_cache(cache: &Cache) {
    let Some(path) = cache_path() else { return };
    let tmp = path.with_extension("json.jig-tmp");
    if let Ok(text) = serde_json::to_string(cache)
        && fs::write(&tmp, text).is_ok()
    {
        let _ = fs::rename(&tmp, &path);
    }
}

#[derive(Debug, Serialize)]
pub struct ProjectUsage {
    pub cwd: String,
    pub tokens: Tokens,
    pub sessions: u64,
    pub last: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Account {
    pub name: Option<String>,
    pub email: Option<String>,
    pub organization: Option<String>,
    /// claude_max, claude_pro, … (lo que dice Claude Code).
    pub plan: Option<String>,
    pub rate_tier: Option<String>,
    pub member_since: Option<String>,
    pub startups: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct Installed {
    pub name: String,
    pub source: String,
    pub description: String,
}

#[derive(Debug, Serialize)]
pub struct ClaudeStats {
    pub account: Account,
    pub version: Option<String>,
    pub total: Tokens,
    pub hours: BTreeMap<String, Tokens>,
    pub models: BTreeMap<String, Tokens>,
    pub projects: Vec<ProjectUsage>,
    pub skills_used: BTreeMap<String, u64>,
    pub agents_used: BTreeMap<String, u64>,
    pub tools_used: BTreeMap<String, u64>,
    pub sessions: u64,
    pub subagent_runs: u64,
    pub first: Option<String>,
    pub installed: Vec<Installed>,
    pub plugins: Vec<String>,
    /// Archivos que se leyeron ahora (el resto vino del caché).
    pub scanned: usize,
}

fn account(home: &Path) -> Account {
    let v: Value = fs::read_to_string(crate::accounts::claude_json(home))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let o = &v["oauthAccount"];
    let s = |x: &Value| x.as_str().map(str::to_string);
    Account {
        name: s(&o["displayName"]).or_else(|| s(&o["fullName"])),
        email: s(&o["emailAddress"]),
        organization: s(&o["organizationName"]),
        plan: s(&o["organizationType"]).or_else(|| s(&o["billingType"])),
        rate_tier: s(&o["organizationRateLimitTier"]).or_else(|| s(&o["userRateLimitTier"])),
        member_since: s(&o["subscriptionCreatedAt"]).or_else(|| s(&o["accountCreatedAt"])),
        startups: v["numStartups"].as_u64(),
    }
}

fn installed(home: &Path) -> (Vec<Installed>, Vec<String>) {
    // Proyecto inexistente: así las skills personales salen como "usuario"/"skill", no "proyecto".
    let skills = crate::claude_assets::list_commands(home, &home.join(".jig-sin-proyecto"))
        .into_iter()
        .map(|c| Installed { name: c.name, source: c.source, description: c.description })
        .collect();
    (skills, installed_plugins(home))
}

/// Ids `plugin@marketplace` instalados, ordenados.
pub fn installed_plugins(home: &Path) -> Vec<String> {
    let manifest: Value = fs::read_to_string(home.join(".claude/plugins/installed_plugins.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let mut plugins: Vec<String> = manifest["plugins"].as_object().into_iter().flatten().map(|(k, _)| k.clone()).collect();
    plugins.sort();
    plugins
}

fn claude_version() -> Option<String> {
    let mut cmd = crate::tools::tool("claude", "").ok()?;
    cmd.arg("--version");
    crate::tools::run(cmd, None, std::time::Duration::from_secs(10)).ok().map(|v| v.trim().to_string())
}

struct Totals {
    total: Tokens,
    hours: BTreeMap<String, Tokens>,
    models: BTreeMap<String, Tokens>,
    projects: Vec<ProjectUsage>,
}

/// Suma los resúmenes (todo lo pesado ya está hecho).
fn aggregate(files: &HashMap<String, FileSummary>) -> Totals {
    let mut total = Tokens::default();
    let mut hours: BTreeMap<String, Tokens> = BTreeMap::new();
    let mut models: BTreeMap<String, Tokens> = BTreeMap::new();
    let mut projects: HashMap<String, ProjectUsage> = HashMap::new();
    for f in files.values() {
        let mut file_total = Tokens::default();
        for (h, t) in &f.hours {
            hours.entry(h.clone()).or_default().add(t);
            file_total.add(t);
        }
        for (m, t) in &f.models {
            models.entry(m.clone()).or_default().add(t);
        }
        total.add(&file_total);
        let Some(cwd) = &f.cwd else { continue };
        let p = projects
            .entry(cwd.clone())
            .or_insert_with(|| ProjectUsage { cwd: cwd.clone(), tokens: Tokens::default(), sessions: 0, last: None });
        p.tokens.add(&file_total);
        if !f.is_subagent {
            p.sessions += 1;
        }
        if f.last > p.last {
            p.last = f.last.clone();
        }
    }
    let mut projects: Vec<ProjectUsage> = projects.into_values().collect();
    projects.sort_by(|a, b| b.tokens.cost.total_cmp(&a.tokens.cost));
    Totals { total, hours, models, projects }
}

fn merge_counts(files: &HashMap<String, FileSummary>, pick: fn(&FileSummary) -> &BTreeMap<String, u64>) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    for f in files.values() {
        for (k, n) in pick(f) {
            *out.entry(k.clone()).or_default() += n;
        }
    }
    out
}

/// Lee en paralelo los archivos nuevos o cambiados.
fn scan(stale: &[PathBuf], on_progress: &(impl Fn(usize, usize) + Sync)) -> Vec<(String, FileSummary)> {
    let total = stale.len();
    let done = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let handles: Vec<_> = stale
            .chunks(total.div_ceil(PARALLEL_FILES).max(1))
            .map(|chunk| {
                let done = &done;
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|p| {
                            let summary = summarize(p);
                            let n = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                            if n.is_multiple_of(25) || n == total {
                                on_progress(n, total);
                            }
                            (p.to_string_lossy().into_owned(), summary)
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    })
}

pub fn compute(home: &Path, on_progress: impl Fn(usize, usize) + Sync) -> ClaudeStats {
    let mut cache = load_cache();
    let mut paths = Vec::new();
    jsonl_files(&home.join(".claude/projects"), 0, &mut paths);
    // Lo que cambió (o es nuevo) se vuelve a leer; lo borrado por Claude Code queda en el caché.
    let stale: Vec<PathBuf> = paths
        .into_iter()
        .filter(|p| {
            let (size, mtime) = file_stamp(p);
            cache.files.get(p.to_string_lossy().as_ref()).is_none_or(|f| f.size != size || f.mtime != mtime)
        })
        .collect();
    let scanned = stale.len();
    cache.files.extend(scan(&stale, &on_progress));
    if scanned > 0 {
        save_cache(&cache);
    }
    let totals = aggregate(&cache.files);
    let (installed, plugins) = installed(home);
    ClaudeStats {
        account: account(home),
        version: claude_version(),
        total: totals.total,
        hours: totals.hours,
        models: totals.models,
        projects: totals.projects,
        skills_used: merge_counts(&cache.files, |f| &f.skills),
        agents_used: merge_counts(&cache.files, |f| &f.agents),
        tools_used: merge_counts(&cache.files, |f| &f.tools),
        sessions: cache.files.values().filter(|f| !f.is_subagent && !f.hours.is_empty()).count() as u64,
        subagent_runs: cache.files.values().filter(|f| f.is_subagent && !f.hours.is_empty()).count() as u64,
        first: cache.files.values().filter_map(|f| f.first.clone()).min(),
        installed,
        plugins,
        scanned,
    }
}

#[derive(Clone, Serialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

#[tauri::command]
pub async fn claude_stats(on_progress: Channel<Progress>) -> Result<ClaudeStats, String> {
    blocking(move || {
        let home = dirs::home_dir().ok_or("sin home")?;
        Ok(compute(&home, |done, total| {
            let _ = on_progress.send(Progress { done, total });
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prices_and_dedupes_streamed_lines() {
        let dir = std::env::temp_dir().join(format!("jig-stats-{}", std::process::id()));
        fs::create_dir_all(dir.join("s/subagents")).unwrap();
        let line = |id: &str, ts: &str, extra: &str| {
            format!(
                r#"{{"type":"assistant","timestamp":"{ts}","cwd":"/p/api","message":{{"id":"{id}","model":"claude-opus-5-5","usage":{{"input_tokens":1000000,"output_tokens":100000,"cache_read_input_tokens":1000000,"cache_creation_input_tokens":1000000,"cache_creation":{{"ephemeral_1h_input_tokens":1000000}}}},"content":[{extra}]}}}}"#
            )
        };
        let skill = r#"{"type":"tool_use","name":"Skill","input":{"skill":"spec"}}"#;
        let agent = r#"{"type":"tool_use","name":"Agent","input":{"subagent_type":"Explore"}}"#;
        let text = [
            line("m1", "2026-12-05T10:00:00Z", skill),
            line("m1", "2026-12-05T10:00:01Z", agent), // misma respuesta, otra línea: no suma tokens
            r#"{"type":"user","message":{"content":"hola"}}"#.to_string(),
            line("m2", "2026-12-05T11:30:00Z", ""),
        ]
        .join("\n");
        let path = dir.join("s.jsonl");
        fs::write(&path, text).unwrap();
        let s = summarize(&path);
        let t = &s.models["claude-opus-5-5"];
        assert_eq!(t.messages, 2);
        assert_eq!(t.input, 2_000_000);
        // 1M in ($4) + 100k out ($2) + 1M read ($0.20) + 1M write 1h ($8) = $14.20 por mensaje.
        assert!((t.cost - 28.4).abs() < 1e-6, "costo {}", t.cost);
        assert_eq!(s.skills["spec"], 1);
        assert_eq!(s.agents["Explore"], 1);
        assert_eq!(s.hours.len(), 2);
        assert_eq!(s.cwd.as_deref(), Some("/p/api"));
        assert!(!s.is_subagent);
        fs::write(dir.join("s/subagents/a.jsonl"), line("m3", "2026-12-05T12:00:00Z", "")).unwrap();
        assert!(summarize(&dir.join("s/subagents/a.jsonl")).is_subagent);
        assert_eq!(price_of("claude-sonnet-4-6"), Some((3.0, 15.0, 0.30)));
        assert_eq!(price_of("gpt-5"), None);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// `cargo test -- --ignored real_claude_stats --nocapture` (usa y actualiza el caché real).
    #[test]
    #[ignore]
    fn real_claude_stats() {
        let started = std::time::Instant::now();
        let s = compute(&dirs::home_dir().unwrap(), |d, t| {
            if d == t {
                println!("leídos {t}");
            }
        });
        println!(
            "{:?} · sesiones {} · subagentes {} · US$ {:.0} · out {} · proyectos {} · skills {} · instaladas {} · {:?}",
            s.account.plan,
            s.sessions,
            s.subagent_runs,
            s.total.cost,
            s.total.output,
            s.projects.len(),
            s.skills_used.len(),
            s.installed.len(),
            started.elapsed()
        );
        for (m, t) in &s.models {
            println!("  {m}: {} mensajes, US$ {:.0}", t.messages, t.cost);
        }
    }
}
