//! Buscar texto en todos los archivos del proyecto (⌘⇧F). Respeta .gitignore,
//! saltea binarios y archivos grandes, y corta en un tope de resultados.
use std::fs;
use std::path::Path;

use ignore::WalkBuilder;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::watch::is_noise_dir;

const MAX_MATCHES: usize = 2_000;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// Una línea minificada de 50 KB no se manda entera a la UI.
const MAX_LINE_CHARS: usize = 240;

#[derive(Debug, Serialize)]
pub struct LineMatch {
    pub line: usize,
    pub text: String,
    /// Dónde empieza la coincidencia dentro de `text`, en unidades UTF-16 (como
    /// los índices de string de JS), y cuánto mide.
    pub column: usize,
    pub length: usize,
}

#[derive(Debug, Serialize)]
pub struct FileMatches {
    pub path: String,
    pub rel: String,
    pub matches: Vec<LineMatch>,
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    pub files: Vec<FileMatches>,
    /// `true` si se cortó en MAX_MATCHES (hay más de lo que se muestra).
    pub is_truncated: bool,
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Recorta la línea alrededor de la coincidencia (bytes `start..end`) y devuelve
/// el texto con la posición en UTF-16 para que el frontend resalte bien.
fn excerpt(line: &str, start: usize, end: usize) -> (String, usize, usize) {
    let length = utf16_len(&line[start..end]);
    if line.chars().count() <= MAX_LINE_CHARS {
        return (line.trim_end().to_string(), utf16_len(&line[..start]), length);
    }
    // Arranca ~40 caracteres antes de la coincidencia, en un límite de carácter.
    let from = line[..start].char_indices().rev().nth(39).map_or(0, |(i, _)| i);
    let to = line[from..].char_indices().nth(MAX_LINE_CHARS).map_or(line.len(), |(i, _)| from + i);
    (line[from..to].to_string(), utf16_len(&line[from..start]), length)
}

fn search_file(path: &Path, needle: &Regex, budget: &mut usize) -> Vec<LineMatch> {
    let Ok(meta) = fs::metadata(path) else { return Vec::new() };
    if meta.len() > MAX_FILE_BYTES {
        return Vec::new();
    }
    let Ok(bytes) = fs::read(path) else { return Vec::new() };
    if bytes.contains(&0) {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut out = Vec::new();
    for (i, line) in text.lines().enumerate() {
        if *budget == 0 {
            break;
        }
        // Regex con el texto escapado: ignora mayúsculas también en á/Á, ñ/Ñ, etc.,
        // y devuelve posiciones en bytes de la línea original.
        if let Some(m) = needle.find(line) {
            let (text, column, length) = excerpt(line, m.start(), m.end());
            out.push(LineMatch { line: i + 1, text, column, length });
            *budget -= 1;
        }
    }
    out
}

pub fn search(root: &Path, allowed: &[std::path::PathBuf], query: &str, is_case_sensitive: bool) -> SearchResult {
    let Ok(needle) = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(!is_case_sensitive)
        .build()
    else {
        return SearchResult { files: Vec::new(), is_truncated: false };
    };
    let allowed = allowed.to_vec();
    let mut budget = MAX_MATCHES;
    let mut files = Vec::new();
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .follow_links(true)
        .filter_entry(move |e| {
            if is_noise_dir(&e.file_name().to_string_lossy()) {
                return false;
            }
            !e.path_is_symlink()
                || e.path().canonicalize().is_ok_and(|real| allowed.iter().any(|r| real.starts_with(r)))
        })
        .build();
    for entry in walker.filter_map(Result::ok) {
        if budget == 0 {
            break;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let matches = search_file(entry.path(), &needle, &mut budget);
        if matches.is_empty() {
            continue;
        }
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path());
        files.push(FileMatches {
            path: entry.path().to_string_lossy().into_owned(),
            rel: rel.to_string_lossy().into_owned(),
            matches,
        });
    }
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    SearchResult { files, is_truncated: budget == 0 }
}

#[tauri::command]
pub async fn search_text(
    roots: State<'_, Roots>,
    path: String,
    query: String,
    is_case_sensitive: bool,
) -> Result<SearchResult, String> {
    if query.trim().is_empty() {
        return Ok(SearchResult { files: Vec::new(), is_truncated: false });
    }
    let root = roots.check(&path)?;
    let allowed = roots.snapshot()?.roots;
    blocking(move || Ok(search(&root, &allowed, &query, is_case_sensitive))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_matches_case_insensitive_and_skips_binaries() {
        let dir = std::env::temp_dir().join(format!("jig-search-{}", std::process::id()));
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/a.ts"), "const x = 1;\nexport function Money() {}\n").unwrap();
        fs::write(dir.join("bin.dat"), [0u8, 109, 111, 110, 101, 121]).unwrap();
        let found = search(&dir, &[], "money", false);
        assert_eq!(found.files.len(), 1);
        assert_eq!(found.files[0].rel, "src/a.ts");
        assert_eq!(found.files[0].matches[0].line, 2);
        assert_eq!(found.files[0].matches[0].column, 16);
        assert!(search(&dir, &[], "money", true).files.is_empty());
        fs::write(dir.join("src/b.md"), "// 🚀 ÁRBOL\n").unwrap();
        let found = search(&dir, &[], "árbol", false);
        let hit = &found.files.iter().find(|f| f.rel == "src/b.md").unwrap().matches[0];
        // 🚀 ocupa 2 unidades UTF-16: "// " (3) + 2 + " " (1) = 6.
        assert_eq!((hit.column, hit.length), (6, 5));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn excerpts_long_lines_around_the_match() {
        let line = format!("{}needle{}", "ñ".repeat(500), "b".repeat(500));
        let start = "ñ".repeat(500).len();
        let (text, column, length) = excerpt(&line, start, start + 6);
        assert!(text.chars().count() <= MAX_LINE_CHARS);
        let units: Vec<u16> = text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[column..column + length]).unwrap(), "needle");
    }
}
