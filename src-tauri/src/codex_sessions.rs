//! Conversaciones de Codex (`~/.codex/sessions/AAAA/MM/DD/rollout-<fecha>-<id>.jsonl`) para
//! retomar la de un proyecto, y qué conversación tiene abierta una terminal. Solo lectura.
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::{herdr, sessions, tools};

/// Se buscan entre las más recientes: con años de historia, leerlas todas demora el arranque.
const MAX_FILES: usize = 400;
/// La primera línea trae las instrucciones del modelo (~20 KB). Más que esto no es una conversación.
const MAX_META_BYTES: u64 = 1024 * 1024;
const TAIL_BYTES: u64 = 512 * 1024;
const MAX_PROMPT_CHARS: usize = 300;
const LSOF_TIMEOUT: Duration = Duration::from_secs(5);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5);

/// La conversación que deja un agente cuando cambiás al otro.
#[derive(Debug, Serialize, PartialEq)]
pub struct Conversation {
    pub id: String,
    /// Tu último pedido, para el resumen.
    pub last_prompt: Option<String>,
}

fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| Some(dirs::home_dir()?.join(".codex")))
}

/// Va dentro de un comando del shell: solo hexadecimales y guiones.
fn is_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// `rollout-2026-12-25T15-13-17-<id>.jsonl` → `<id>`.
fn id_of(path: &Path) -> Option<String> {
    let stem = path.file_name()?.to_str()?.strip_suffix(".jsonl")?;
    let id = stem.get(stem.len().checked_sub(36)?..)?;
    is_id(id).then(|| id.to_string())
}

/// Todas las conversaciones, la usada más recientemente primero.
fn files(codex_home: &Path) -> Vec<PathBuf> {
    let children = |dir: PathBuf| fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut found: Vec<_> = children(codex_home.join("sessions"))
        .flat_map(children)
        .flat_map(children)
        .flat_map(children)
        .filter(|p| id_of(p).is_some())
        .filter_map(|p| Some((fs::metadata(&p).ok()?.modified().ok()?, p)))
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|(_, path)| path).collect()
}

fn meta_of(path: &Path) -> Option<Value> {
    let mut line = String::new();
    BufReader::new(fs::File::open(path).ok()?.take(MAX_META_BYTES)).read_line(&mut line).ok()?;
    let mut record: Value = serde_json::from_str(&line).ok()?;
    (record["type"] == "session_meta").then(|| record["payload"].take())
}

/// Las que abriste vos. `codex exec` y los subagentes (`source` es un objeto) guardan las suyas ahí mismo.
fn is_interactive(meta: &Value) -> bool {
    meta["source"].as_str().is_some_and(|s| s != "exec" && s != "mcp")
}

/// La última conversación que tuviste en `cwd`.
fn latest(codex_home: &Path, cwd: &Path) -> Option<PathBuf> {
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    files(codex_home).into_iter().take(MAX_FILES).find(|path| {
        meta_of(path).is_some_and(|meta| {
            let is_here = meta["cwd"].as_str().map(Path::new).is_some_and(|c| c == real || c == cwd);
            is_here && is_interactive(&meta)
        })
    })
}

fn find(codex_home: &Path, id: &str) -> Option<PathBuf> {
    files(codex_home).into_iter().find(|p| id_of(p).as_deref() == Some(id))
}

/// ¿El comando de arranque es Codex?
pub fn is_codex(command: &str) -> bool {
    command.split_whitespace().next() == Some("codex")
}

/// `codex` → retoma la última conversación de la carpeta, como hace Jig con Claude.
/// `codex resume <id>` de una conversación que ya no existe → lo mismo que `codex`.
pub fn resolve_startup(command: &str, cwd: &Path) -> String {
    codex_home().map_or_else(|| command.to_string(), |home| resolve_in(&home, command, cwd))
}

fn resolve_in(codex_home: &Path, command: &str, cwd: &Path) -> String {
    let wanted = command.strip_prefix("codex resume ").filter(|id| is_id(id));
    if command != "codex" && wanted.is_none_or(|id| find(codex_home, id).is_some()) {
        return command.to_string();
    }
    match latest(codex_home, cwd).as_deref().and_then(id_of) {
        Some(id) => format!("codex resume {id}"),
        None => "codex".into(),
    }
}

/// Codex tiene abierto el archivo de su conversación mientras corre.
fn open_by(pids: &[u32]) -> Option<PathBuf> {
    // Sin `-p`, `lsof` lista los archivos de toda la Mac.
    if pids.is_empty() {
        return None;
    }
    let pids: Vec<String> = pids.iter().map(u32::to_string).collect();
    let mut lsof = Command::new("/usr/sbin/lsof");
    // Sin un locale UTF-8 escribe los acentos de la ruta como `\xc3\xb1` (ver `ports.rs`).
    lsof.args(["-Fn", "-p", &pids.join(",")]).env("LC_ALL", "en_US.UTF-8");
    // `lsof` sale con 1 aunque haya listado lo que se le pidió.
    conversation_in(&tools::run_full(lsof, None, LSOF_TIMEOUT).ok()?.stdout)
}

/// La conversación entre los archivos que lista `lsof -Fn` (cada ruta en una línea, con `n` adelante).
fn conversation_in(lsof: &str) -> Option<PathBuf> {
    let paths = lsof.lines().filter_map(|l| l.strip_prefix('n')).map(PathBuf::from);
    paths.filter(|p| id_of(p).is_some()).find(|p| meta_of(p).is_some_and(|meta| is_interactive(&meta)))
}

fn shorten(prompt: &str) -> String {
    let text = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= MAX_PROMPT_CHARS {
        return text;
    }
    format!("{}…", text.chars().take(MAX_PROMPT_CHARS).collect::<String>())
}

/// Lo último que escribiste en una conversación, de Codex o de Claude.
fn last_prompt(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let tail = sessions::read_range(&mut file, size.saturating_sub(TAIL_BYTES), TAIL_BYTES);
    // Cortada al medio, la primera línea no parsea y se saltea.
    tail.lines().rev().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find_map(|r| prompt_in(&r))
}

fn prompt_in(record: &Value) -> Option<String> {
    let item = &record["payload"]["item"];
    let content = if item["type"] == "UserMessage" {
        &item["content"]
    } else if record["type"] == "user" && record["isMeta"] != true && record["isSidechain"] != true {
        &record["message"]["content"]
    } else {
        return None;
    };
    // `<command-name>…`, `<environment_context>…`: lo escribe el programa, no vos.
    sessions::text_of(content).filter(|t| !t.trim().is_empty() && !t.trim_start().starts_with('<')).map(|t| shorten(&t))
}

fn claude_file(cwd: &Path, id: &str) -> Option<PathBuf> {
    let dirs = sessions::session_dirs(&dirs::home_dir()?, cwd);
    dirs.into_iter().map(|d| d.join(format!("{id}.jsonl"))).find(|p| p.is_file())
}

/// Conversación abierta en la terminal `key`; si no se puede saber, la última de la carpeta.
fn conversation(cwd: &Path, key: &str, is_codex: bool, use_herdr: bool) -> Option<Conversation> {
    let pane = herdr::binary().filter(|_| use_herdr).and_then(|bin| {
        let pane = herdr::find_pane(&bin, key).ok()??;
        Some((bin, pane))
    });
    if is_codex {
        let open = pane.and_then(|(bin, pane)| open_by(&herdr::foreground_pids(&bin, &pane)));
        let path = open.or_else(|| latest(&codex_home()?, cwd))?;
        return Some(Conversation { id: id_of(&path)?, last_prompt: last_prompt(&path) });
    }
    let id = pane
        .and_then(|(bin, pane)| herdr::session_in(&bin, &pane))
        .filter(|id| is_id(id))
        .or_else(|| sessions::list_sessions_up_to(&dirs::home_dir()?, cwd, 1).into_iter().next().map(|s| s.id))?;
    let last_prompt = claude_file(cwd, &id).and_then(|p| last_prompt(&p));
    Some(Conversation { id, last_prompt })
}

/// La conversación del agente que está por cerrarse. `None` = todavía no hay ninguna.
#[tauri::command]
pub async fn agent_conversation(
    roots: State<'_, Roots>,
    path: String,
    key: String,
    is_codex: bool,
    use_herdr: bool,
) -> Result<Option<Conversation>, String> {
    let cwd = roots.check(&path)?;
    blocking(move || Ok(conversation(&cwd, &key, is_codex, use_herdr))).await
}

/// ¿Sigue guardada la conversación `id`? Retomar una borrada deja la terminal en un error.
#[tauri::command]
pub async fn agent_conversation_exists(roots: State<'_, Roots>, path: String, id: String, is_codex: bool) -> Result<bool, String> {
    let cwd = roots.check(&path)?;
    blocking(move || {
        if !is_id(&id) {
            return Ok(false);
        }
        let found = if is_codex { codex_home().and_then(|home| find(&home, &id)) } else { claude_file(&cwd, &id) };
        Ok(found.is_some())
    })
    .await
}

#[tauri::command]
pub async fn codex_installed() -> Result<bool, String> {
    blocking(|| Ok(tools::tool("codex", "").is_ok())).await
}

/// Le pregunta al CLI (sale con 1 si no hay cuenta): Jig no lee credenciales.
#[tauri::command]
pub async fn codex_logged_in() -> Result<bool, String> {
    blocking(|| {
        let mut cmd = tools::tool("codex", "")?;
        cmd.args(["login", "status"]);
        Ok(tools::run_full(cmd, None, LOGIN_TIMEOUT)?.ok)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "01a2ae68-3ef5-7040-b4df-000000000001";
    const NEW: &str = "01a2ae68-3ef5-7040-b4df-000000000002";
    const EXEC: &str = "01a2ae68-3ef5-7040-b4df-000000000003";
    const OTHER: &str = "01a2ae68-3ef5-7040-b4df-000000000004";
    const GONE: &str = "01a2ae68-3ef5-7040-b4df-00000000dead";

    /// Una carpeta de Codex con cuatro conversaciones, de la más vieja a la más nueva.
    fn fixture(name: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("jig-codex-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let day = home.join("sessions/2026/12/25");
        fs::create_dir_all(&day).unwrap();
        let start = std::time::SystemTime::now() - Duration::from_secs(100);
        for (i, (id, cwd, source)) in
            [(OLD, "/x/a", "\"cli\""), (NEW, "/x/a", "\"cli\""), (EXEC, "/x/a", "\"exec\""), (OTHER, "/x/b", "{\"subagent\":{}}")]
                .iter()
                .enumerate()
        {
            let path = day.join(format!("rollout-2026-12-25T10-00-0{i}-{id}.jsonl"));
            let meta = format!(r#"{{"type":"session_meta","payload":{{"id":"{id}","cwd":"{cwd}","source":{source}}}}}"#);
            fs::write(&path, meta + "\n").unwrap();
            let file = fs::File::options().write(true).open(&path).unwrap();
            file.set_modified(start + Duration::from_secs(i as u64)).unwrap();
        }
        home
    }

    #[test]
    fn resumes_the_last_conversation_you_had_in_that_folder() {
        let home = fixture("resume");
        assert_eq!(resolve_in(&home, "codex", Path::new("/x/a")), format!("codex resume {NEW}"), "ni la de exec ni la vieja");
        assert_eq!(resolve_in(&home, "codex", Path::new("/x/b")), "codex", "la de un subagente no es tuya");
        assert_eq!(resolve_in(&home, "codex", Path::new("/x/c")), "codex");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn keeps_the_chosen_conversation_unless_it_is_gone() {
        let home = fixture("chosen");
        let chosen = format!("codex resume {OLD}");
        assert_eq!(resolve_in(&home, &chosen, Path::new("/x/a")), chosen, "la elegida, aunque no sea la última");
        assert_eq!(resolve_in(&home, &format!("codex resume {GONE}"), Path::new("/x/c")), "codex");
        assert_eq!(resolve_in(&home, "codex --search", Path::new("/x/a")), "codex --search");
        let _ = fs::remove_dir_all(home);
    }

    /// Con dos en la misma carpeta vale la que el proceso tiene abierta, no la última.
    #[test]
    fn the_open_conversation_wins_over_the_latest() {
        let home = fixture("open");
        let day = home.join("sessions/2026/12/25");
        let path_of = |i: usize, id: &str| day.join(format!("rollout-2026-12-25T10-00-0{i}-{id}.jsonl"));
        // Este proceso hace de Codex: tiene abiertas la vieja y una de `exec`.
        let _open = [path_of(2, EXEC), path_of(0, OLD)].map(|p| fs::File::open(p).unwrap());
        let found = open_by(&[std::process::id()]);
        assert_eq!(found.as_deref().and_then(id_of).as_deref(), Some(OLD));
        assert_eq!(open_by(&[]), None);
        assert_eq!(conversation_in("p1\nn/dev/null\nn/x/rollout-otro.jsonl\n"), None);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn only_a_codex_command_is_codex() {
        assert!(is_codex("codex") && is_codex("codex resume x"));
        assert!(!is_codex("claude") && !is_codex("codexter") && !is_codex(""));
        assert!(!is_id("$(rm -rf ~)") && !is_id("../../../../../../../../../etc/passwd") && is_id(OLD));
    }

    #[test]
    fn last_prompt_is_what_you_wrote_in_either_format() {
        let file = std::env::temp_dir().join(format!("jig-prompt-{}.jsonl", std::process::id()));
        let read = |lines: &[&str]| {
            fs::write(&file, lines.join("\n")).unwrap();
            last_prompt(&file)
        };
        assert_eq!(
            read(&[
                r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"arreglá\n el login"}]}}}"#,
                r#"{"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"<environment_context>"}]}}"#,
                r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"text","text":"listo"}]}}}"#,
            ]),
            Some("arreglá el login".into())
        );
        assert_eq!(
            read(&[
                r#"{"type":"user","message":{"content":"probá los tests"}}"#,
                r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#,
                r#"{"type":"user","isMeta":true,"message":{"content":"interno"}}"#,
                r#"{"type":"user","message":{"content":"<command-name>/clear</command-name>"}}"#,
            ]),
            Some("probá los tests".into())
        );
        let long = format!(r#"{{"type":"user","message":{{"content":"{}"}}}}"#, "a".repeat(900));
        assert_eq!(read(&[&long]).unwrap().chars().count(), MAX_PROMPT_CHARS + 1);
        let _ = fs::remove_file(file);
    }
}
