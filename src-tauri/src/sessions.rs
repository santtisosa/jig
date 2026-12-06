//! Conversaciones de Claude Code de un proyecto (`~/.claude/projects/<cwd>/*.jsonl`)
//! para elegir cuál retomar. Solo lectura: título, fecha y cantidad de mensajes.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;

/// Se muestran las más recientes; las viejas se retoman con `claude --resume` a mano.
const MAX_SESSIONS: usize = 30;
const MAX_TITLE_CHARS: usize = 120;
/// Se leen solo el principio (primer prompt) y el final (último título) de cada
/// transcript: pueden pesar cientos de MB.
const HEAD_BYTES: u64 = 256 * 1024;
const TAIL_BYTES: u64 = 512 * 1024;

#[derive(Debug, Serialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    /// Última modificación, en ms desde epoch.
    pub updated_ms: u64,
    /// Cantidad de mensajes; `None` en transcripts grandes (no se cuentan enteros).
    pub messages: Option<usize>,
}

/// Misma codificación que usa Claude Code para la carpeta de un cwd.
pub fn encode_cwd(cwd: &Path) -> String {
    cwd.to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn text_of(content: &Value) -> Option<String> {
    match content {
        Value::String(s) => Some(s.clone()),
        Value::Array(parts) => parts
            .iter()
            .find_map(|p| (p["type"] == "text").then(|| p["text"].as_str().map(str::to_string)).flatten()),
        _ => None,
    }
}

fn read_range(file: &mut fs::File, start: u64, len: u64) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let mut buf = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_ok() {
        let _ = file.take(len).read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn summarize(path: &Path) -> Option<Session> {
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let updated_ms = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    let size = meta.len();
    let is_small = size <= HEAD_BYTES + TAIL_BYTES;
    let head = read_range(&mut file, 0, if is_small { size } else { HEAD_BYTES });
    let tail = if is_small { String::new() } else { read_range(&mut file, size - TAIL_BYTES, TAIL_BYTES) };

    let mut custom: Option<String> = None;
    let mut ai: Option<String> = None;
    let mut first_prompt: Option<String> = None;
    let mut messages = 0;
    // En el tail la primera línea puede estar cortada: se saltea si no parsea.
    for line in head.lines().chain(tail.lines()) {
        if line.contains("\"type\":\"user\"") || line.contains("\"type\":\"assistant\"") {
            messages += 1;
        }
        let is_title = line.contains("\"type\":\"custom-title\"") || line.contains("\"type\":\"ai-title\"");
        let wants_prompt = first_prompt.is_none() && line.contains("\"type\":\"user\"");
        if !is_title && !wants_prompt {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(line) else { continue };
        // El nombre que puso el usuario gana siempre sobre el generado.
        if let Some(t) = record["customTitle"].as_str() {
            custom = Some(t.to_string());
        } else if let Some(t) = record["aiTitle"].as_str() {
            ai = Some(t.to_string());
        } else if wants_prompt && record["isMeta"] != Value::Bool(true) {
            first_prompt = text_of(&record["message"]["content"]).filter(|t| !t.starts_with('<'));
        }
    }
    if messages == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let title = custom.or(ai).or(first_prompt).unwrap_or_else(|| "Conversación sin título".into());
    Some(Session {
        id,
        title: title.chars().take(MAX_TITLE_CHARS).collect(),
        updated_ms,
        messages: is_small.then_some(messages),
    })
}

fn session_dirs(home: &Path, cwd: &Path) -> Vec<PathBuf> {
    let base = home.join(".claude/projects");
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let mut dirs = vec![base.join(encode_cwd(&real))];
    if real != cwd {
        dirs.push(base.join(encode_cwd(cwd)));
    }
    dirs
}

pub fn list_sessions(home: &Path, cwd: &Path) -> Vec<Session> {
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = session_dirs(home, cwd)
        .iter()
        .filter_map(|d| fs::read_dir(d).ok())
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| Some((e.path(), e.metadata().ok()?.modified().ok()?)))
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    files.iter().take(MAX_SESSIONS).filter_map(|(p, _)| summarize(p)).collect()
}

#[tauri::command]
pub async fn claude_sessions(roots: State<'_, Roots>, path: String) -> Result<Vec<Session>, String> {
    let cwd = roots.check(&path)?;
    blocking(move || Ok(list_sessions(&dirs::home_dir().ok_or("sin home")?, &cwd))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summarizes_title_prompt_and_count() {
        let dir = std::env::temp_dir().join(format!("jig-sess-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("abc-123.jsonl");
        fs::write(
            &file,
            [
                r#"{"type":"user","isMeta":true,"message":{"content":"<command>meta</command>"}}"#,
                r#"{"type":"user","message":{"content":[{"type":"text","text":"arreglá el login"}]}}"#,
                r#"{"type":"assistant","message":{"content":"listo"}}"#,
                r#"{"type":"custom-title","customTitle":"Mi nombre"}"#,
                r#"{"type":"ai-title","aiTitle":"Login roto"}"#,
            ]
            .join("\n"),
        )
        .unwrap();
        let s = summarize(&file).unwrap();
        assert_eq!((s.id.as_str(), s.title.as_str(), s.messages), ("abc-123", "Mi nombre", Some(3)));
        fs::remove_dir_all(&dir).unwrap();
    }
}
