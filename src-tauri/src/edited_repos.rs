//! Dónde trabaja Claude de verdad: los archivos que editó una conversación, leídos del JSONL
//! que guarda Claude Code. Sirve también para una terminal que no avisa por hooks (las que
//! restaura herdr). Solo se sacan rutas y horas: ni mensajes ni contenido de archivos.
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::checkpoints::{Committed, committed_since};
use crate::git::RepoChanges;
use crate::roots::{Roots, can_follow};

/// Un archivo editado y cuándo (ISO en UTC: se ordena como texto).
type Edit = (PathBuf, String);

/// Archivos que edita una línea de la conversación (vacío si no es una edición).
fn edits_in(line: &str) -> Vec<Edit> {
    // Casi todas las líneas son otra cosa (y algunas pesan MB): se descartan sin parsear.
    if !line.contains("\"tool_use\"") {
        return Vec::new();
    }
    let Ok(record) = serde_json::from_str::<Value>(line) else { return Vec::new() };
    let when = record["timestamp"].as_str().unwrap_or_default();
    let blocks = record["message"]["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    blocks
        .iter()
        .filter(|b| b["type"] == "tool_use")
        .filter_map(|b| match b["name"].as_str()? {
            "Edit" | "Write" | "MultiEdit" => b["input"]["file_path"].as_str(),
            "NotebookEdit" => b["input"]["notebook_path"].as_str(),
            _ => None,
        })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| (p, when.to_string()))
        .collect()
}

/// Suma a `seen` lo que se escribió desde la última lectura.
fn read_new(file: &Path, seen: &mut Seen) -> std::io::Result<()> {
    let mut source = File::open(file)?;
    // Más corto que la última vez = lo reescribieron: se lee de nuevo entero.
    if seen.at > source.metadata()?.len() {
        *seen = Seen::default();
    }
    source.seek(SeekFrom::Start(seen.at))?;
    let mut reader = BufReader::new(source);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        // Sin salto al final, Claude todavía la está escribiendo: queda para la próxima.
        if read == 0 || line.last() != Some(&b'\n') {
            return Ok(());
        }
        seen.at += read as u64;
        let text = String::from_utf8_lossy(&line);
        seen.files.extend(edits_in(&text));
        if let Some(start) = turn_start_in(&text) {
            seen.turn_start = Some(start);
        }
    }
}

/// Cuándo mandaron el mensaje, si esta línea es uno (tuyo o de otro agente). Los avisos de tareas
/// en segundo plano no empiezan un turno, y lo que quedó en cola entra a mitad de otro.
fn turn_start_in(line: &str) -> Option<String> {
    if !line.contains("\"origin\"") {
        return None;
    }
    let record: Value = serde_json::from_str(line).ok()?;
    let is_message = record["type"] == "user" && matches!(record["origin"]["kind"].as_str()?, "human" | "peer");
    if !is_message || record["promptSource"] == "queued" {
        return None;
    }
    record["timestamp"].as_str().map(str::to_string)
}

/// Lo ya leído de un JSONL.
#[derive(Default)]
struct Seen {
    at: u64,
    /// Archivo → última vez que se editó.
    files: HashMap<PathBuf, String>,
    turn_start: Option<String>,
}

/// El último turno de una conversación.
#[derive(Debug, Default, PartialEq, Hash)]
pub struct Turn {
    /// Cuándo empezó (ISO en UTC).
    pub start: String,
    /// Todo lo que editó la conversación: un archivo de un turno anterior se puede commitear en este.
    pub files: Vec<PathBuf>,
}

/// Lo que hicieron las conversaciones abiertas de un proyecto.
#[derive(Debug, Default, PartialEq)]
pub struct Activity {
    /// Se encontró al menos una conversación para leer.
    pub is_known: bool,
    /// Archivos editados, el último primero.
    pub files: Vec<PathBuf>,
    /// Uno por conversación.
    pub turns: Vec<Turn>,
}

/// Lo leído de cada conversación, para releer solo lo nuevo. En memoria: al reabrir Jig se
/// arma de nuevo desde los mismos JSONL.
#[derive(Default)]
pub struct Edited(Mutex<HashMap<PathBuf, Seen>>);

impl Edited {
    /// Lo que hicieron estas conversaciones y sus subagentes. `history` es `~/.claude/projects`.
    pub fn activity(&self, history: &Path, sessions: &[String]) -> Result<Activity, String> {
        let mut seen = self.0.lock().map_err(|_| "estado de ediciones corrupto")?;
        let mut last: HashMap<PathBuf, String> = HashMap::new();
        let mut turns = Vec::new();
        let mut is_known = false;
        for session in sessions {
            let (mut start, mut touched): (Option<String>, Vec<PathBuf>) = (None, Vec::new());
            for log in logs_of(history, session)? {
                is_known = true;
                let entry = seen.entry(log.clone()).or_default();
                read_new(&log, entry).map_err(|e| format!("no pude leer la conversación: {e}"))?;
                start = start.max(entry.turn_start.clone());
                touched.extend(entry.files.keys().cloned());
                for (file, when) in &entry.files {
                    if last.get(file).is_none_or(|w| w < when) {
                        last.insert(file.clone(), when.clone());
                    }
                }
            }
            // Un HashMap no tiene orden fijo: sin ordenar, la huella cambiaría sola.
            touched.sort();
            touched.dedup();
            turns.extend(start.map(|start| Turn { start, files: touched }));
        }
        let mut files: Vec<Edit> = last.into_iter().collect();
        files.sort_by(|(file_a, a), (file_b, b)| b.cmp(a).then_with(|| file_a.cmp(file_b)));
        Ok(Activity { is_known, files: files.into_iter().map(|(file, _)| file).collect(), turns })
    }
}

/// `<carpeta>/<id>.jsonl` y lo que haya en `<carpeta>/<id>/` (subagentes). La carpeta depende
/// de dónde arrancó Claude, así que se busca por id en todas.
fn logs_of(history: &Path, id: &str) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    // El id viene de otro programa y termina en una ruta: sin `/` ni `..`.
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Ok(out);
    }
    for folder in std::fs::read_dir(history).map_err(|e| format!("no pude leer las conversaciones: {e}"))?.flatten() {
        let main = folder.path().join(format!("{id}.jsonl"));
        if main.is_file() {
            out.push(main);
            crate::claude_stats::jsonl_files(&folder.path().join(id), 0, &mut out);
        }
    }
    Ok(out)
}

/// Un repo y los archivos que se editaron ahí.
type RepoFiles = (PathBuf, Vec<PathBuf>);

/// Carpeta y ruta canónicas de un archivo editado. Si su carpeta ya no existe, vale solo cuando el
/// último commit todavía lo tiene: así se ve una carpeta borrada, y un worktree borrado no termina
/// mostrando el repo que lo contenía.
fn locate(file: &Path) -> Option<(PathBuf, PathBuf)> {
    let parent = file.parent()?;
    if let Ok(dir) = parent.canonicalize() {
        let real = dir.join(file.file_name()?);
        return Some((dir, real));
    }
    let alive = parent.ancestors().find(|d| d.is_dir())?;
    let rel = file.strip_prefix(alive).ok()?;
    let dir = alive.canonicalize().ok()?;
    let version = format!("HEAD:./{}", rel.to_string_lossy());
    let found = crate::tools::git().arg("-C").arg(&dir).args(["cat-file", "-e", &version]).output().ok()?;
    let real = dir.join(rel);
    found.status.success().then_some((dir, real))
}

/// Agrupa esos archivos por repo (rutas canónicas, en el mismo orden); aparte, los que no tienen.
fn split_by_repo(files: &[PathBuf]) -> (Vec<RepoFiles>, Vec<PathBuf>) {
    let (mut repos, mut loose): (Vec<RepoFiles>, _) = (Vec::new(), Vec::new());
    for file in files {
        let Some((dir, real)) = locate(file) else { continue };
        // `.git` es carpeta o archivo (worktree).
        let Some(repo) = dir.ancestors().find(|d| d.join(".git").exists()) else {
            loose.push(real);
            continue;
        };
        match repos.iter_mut().find(|(r, _)| r == repo) {
            Some((_, files)) => files.push(real),
            None => repos.push((repo.to_path_buf(), vec![real])),
        }
    }
    (repos, loose)
}

/// Un repo fuera de la carpeta del proyecto donde Claude editó.
#[derive(Debug, Serialize)]
pub struct FollowedRepo {
    #[serde(flatten)]
    pub changes: RepoChanges,
    /// Es un repo que contiene a este proyecto o a otro de Jig (proyecto = subcarpeta): van solo
    /// los archivos que tocó esta conversación, porque el resto es de otros proyectos.
    pub is_partial: bool,
}

/// Lo que Jig muestra además de los repos del proyecto.
#[derive(Debug, Default, Serialize)]
pub struct Followed {
    /// Hay una conversación abierta para leer. Si no, no se puede asegurar que esté todo limpio.
    pub is_known: bool,
    /// El último que tocó Claude, primero.
    pub repos: Vec<FollowedRepo>,
    /// Lo commiteado en este turno, en esos repos y en los del proyecto.
    pub committed: Vec<Committed>,
    /// Editados fuera de cualquier repo: no hay diff que mostrar.
    pub without_git: Vec<String>,
    /// Repos donde editó y que no se siguen (ver `can_follow`): puede haber cambios que no se ven.
    pub skipped: Vec<String>,
    /// Cambia cuando la conversación edita otro archivo o empieza otro turno.
    pub fingerprint: String,
}

fn fingerprint(activity: &Activity) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    (activity.is_known, &activity.files, &activity.turns).hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

/// Desde cuándo cuentan los commits de `repo`: el turno más reciente de las conversaciones que
/// editaron ahí, o el más reciente de todas si ninguna lo hizo. Así una terminal quieta hace días
/// no trae commits viejos.
fn turn_in(repo: &Path, turns: &[(&str, Vec<RepoFiles>)]) -> Option<String> {
    let there = turns.iter().filter(|(_, repos)| repos.iter().any(|(r, _)| r == repo)).map(|(start, _)| *start).max();
    there.or_else(|| turns.iter().map(|(start, _)| *start).max()).map(str::to_string)
}

/// `project` como se ve en Jig; `home`, canónico. `watch` vigila lo recién aceptado: va antes de
/// leer los cambios, para que una edición en el medio no se pierda.
fn followed(
    project: &Path,
    activity: &Activity,
    roots: &Roots,
    home: &Path,
    watch: impl FnOnce() -> Result<(), String>,
) -> Result<Followed, String> {
    let real_project = project.canonicalize().map_err(|e| format!("no pude abrir el proyecto: {e}"))?;
    let (top, below) = crate::git::own_repos(project)?;
    let real_top = top.as_ref().and_then(|t| t.canonicalize().ok());
    let (edited, loose) = split_by_repo(&activity.files);
    // Este proyecto u otro es una subcarpeta de ese repo: del resto, solo lo que editó Claude.
    let is_container =
        |repo: &Path| (real_top.as_deref() == Some(repo) && repo != real_project) || roots.contains_a_project(repo);
    let is_own = |repo: &Path| {
        real_top.as_deref() == Some(repo) || below.iter().any(|b| b.canonicalize().is_ok_and(|b| b == repo))
    };
    let outside: Vec<RepoFiles> = edited
        .iter()
        .filter(|(repo, _)| is_container(repo) || !is_own(repo))
        .map(|(repo, files)| {
            let is_outside = |f: &&PathBuf| !is_container(repo) || !f.starts_with(&real_project);
            (repo.clone(), files.iter().filter(is_outside).cloned().collect::<Vec<_>>())
        })
        .filter(|(_, files)| !files.is_empty())
        .collect();
    let accepted = roots.follow(&real_project, outside.iter().map(|(r, _)| r.clone()).collect(), home)?;
    let skipped = outside.iter().filter(|(r, _)| !accepted.contains(r)).map(|(r, _)| r.to_string_lossy().into_owned()).collect();
    watch()?;

    let whole: Vec<PathBuf> = accepted.iter().filter(|r| !is_container(r)).cloned().collect();
    let mut whole_changes = crate::git::changes_of(&whole)?.into_iter();
    let mut repos = Vec::new();
    for (repo, files) in outside.iter().filter(|(r, _)| accepted.contains(r)) {
        let is_partial = is_container(repo);
        let changes = if is_partial {
            Some(crate::git::or_broken(repo, crate::git::repo_changes_in(repo, files)))
        } else {
            whole_changes.next()
        };
        repos.extend(changes.map(|changes| FollowedRepo { changes, is_partial }));
    }

    // Del proyecto se mira su repo aunque no haya ediciones: Claude pudo cambiarlo desde Bash.
    let mut candidates: Vec<PathBuf> = edited.iter().map(|(r, _)| r.clone()).filter(|r| is_own(r) || accepted.contains(r)).collect();
    if let Some(top) = real_top.as_ref().filter(|t| !candidates.contains(t)) {
        candidates.push(top.clone());
    }
    let turns: Vec<_> = activity.turns.iter().map(|t| (t.start.as_str(), split_by_repo(&t.files).0)).collect();
    let mut committed = Vec::new();
    for repo in &candidates {
        let Some(since) = turn_in(repo, &turns) else { continue };
        let is_mine = |rel: &str| {
            let file = repo.join(rel);
            !is_container(repo) || file.starts_with(&real_project) || edited.iter().any(|(_, files)| files.contains(&file))
        };
        match committed_since(repo, &since, is_mine) {
            Ok(found) => committed.extend(found),
            // Un repo roto no esconde lo demás; su error ya sale en la lista de cambios.
            Err(e) => eprintln!("[diff] commits del turno en {}: {e}", repo.display()),
        }
    }
    let without_git = loose.iter().filter(|f| can_follow(f, home)).map(|f| f.to_string_lossy().into_owned()).collect();
    Ok(Followed { is_known: activity.is_known, repos, committed, without_git, skipped, fingerprint: fingerprint(activity) })
}

/// Dónde está trabajando Claude en este proyecto, aunque sea fuera de su carpeta. Qué repos se
/// habilitan lo decide esto, a partir de la conversación: la interfaz solo dice qué proyecto.
/// `seen` es el `fingerprint` anterior: si nada cambió devuelve `None` sin correr git (se
/// pregunta cada pocos segundos).
#[tauri::command]
pub async fn git_followed(app: AppHandle, path: String, seen: Option<String>) -> Result<Option<Followed>, String> {
    let project = app.state::<Roots>().check(&path)?;
    crate::git::blocking(move || {
        let home = crate::config::home()?.canonicalize().map_err(|e| format!("no pude abrir tu carpeta personal: {e}"))?;
        let sessions = match crate::herdr::binary() {
            Some(bin) => crate::herdr::sessions(&bin, &path)?,
            None => Vec::new(),
        };
        let roots = app.state::<Roots>();
        let watch = || crate::watch::rewatch(&app.state::<crate::watch::WatchState>(), &roots);
        if sessions.is_empty() {
            // Sin conversación la huella es vacía: tampoco se repite la respuesta.
            if seen.as_deref() == Some("") {
                return Ok(None);
            }
            // Se cerró: sus repos dejan de estar habilitados y vigilados.
            let real_project = project.canonicalize().map_err(|e| format!("no pude abrir el proyecto: {e}"))?;
            roots.follow(&real_project, Vec::new(), &home)?;
            watch()?;
            return Ok(Some(Followed::default()));
        }
        let activity = app.state::<Edited>().activity(&home.join(".claude/projects"), &sessions)?;
        if seen.is_some_and(|seen| seen == fingerprint(&activity)) {
            return Ok(None);
        }
        followed(&project, &activity, &roots, &home, watch).map(Some)
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write;

    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!("jig-edited-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn record(tool: &str, key: &str, path: &str, when: &str) -> String {
        serde_json::json!({ "timestamp": when, "message": { "content": [
            { "type": "text", "text": "listo" },
            { "type": "tool_use", "name": tool, "input": { key: path } }
        ]}})
        .to_string()
    }

    fn edit(path: &str, when: &str) -> String {
        format!("{}\n", record("Edit", "file_path", path, when))
    }

    fn at(path: &str, when: &str) -> Edit {
        (PathBuf::from(path), when.to_string())
    }

    #[test]
    fn only_edits_with_an_absolute_path_count() {
        assert_eq!(edits_in(&record("Edit", "file_path", "/w/a.ts", "1")), [at("/w/a.ts", "1")]);
        assert_eq!(edits_in(&record("NotebookEdit", "notebook_path", "/w/n.ipynb", "1")), [at("/w/n.ipynb", "1")]);
        assert!(edits_in(&record("Read", "file_path", "/w/a.ts", "1")).is_empty(), "leer no es editar");
        assert!(edits_in(&record("Write", "file_path", "a.ts", "1")).is_empty(), "relativa: no se sabe a qué");
        assert!(edits_in("{\"tool_use\" roto").is_empty());
        // Un mensaje que habla de tool_use pero no lo es (el contenido puede ser un texto).
        assert!(edits_in(r#"{"message":{"content":"\"tool_use\""}}"#).is_empty());
    }

    #[test]
    fn reads_only_what_was_added_and_waits_for_the_full_line() {
        let dir = temp("lineas");
        let file = dir.join("c.jsonl");
        fs::write(&file, edit("/w/a.ts", "1")).unwrap();
        let mut seen = Seen::default();
        // Lo que sumó esta lectura (se vacía para ver solo lo nuevo de la próxima).
        let mut read = || {
            read_new(&file, &mut seen).unwrap();
            seen.files.drain().collect::<Vec<Edit>>()
        };
        assert_eq!(read(), [at("/w/a.ts", "1")]);
        assert!(read().is_empty(), "nada nuevo");

        // Claude está a mitad de una línea: no se pierde ni se lee cortada.
        let next = edit("/w/ñ.ts", "2");
        let (half, rest) = next.as_bytes().split_at(20);
        let mut out = fs::OpenOptions::new().append(true).open(&file).unwrap();
        out.write_all(half).unwrap();
        assert!(read().is_empty());
        out.write_all(rest).unwrap();
        assert_eq!(read(), [at("/w/ñ.ts", "2")]);

        // Reescrito más corto: empieza de nuevo.
        fs::write(&file, edit("/w/b.ts", "3")).unwrap();
        assert_eq!(read(), [at("/w/b.ts", "3")]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_turn_starts_with_a_message_and_not_with_a_notice() {
        let line = |kind: &str, origin: &str, source: &str| {
            serde_json::json!({ "type": kind, "timestamp": "t", "origin": { "kind": origin }, "promptSource": source }).to_string()
        };
        assert_eq!(turn_start_in(&line("user", "human", "typed")).as_deref(), Some("t"));
        assert_eq!(turn_start_in(&line("user", "peer", "system")).as_deref(), Some("t"), "otro agente");
        assert_eq!(turn_start_in(&line("user", "human", "queued")), None, "entra a mitad de un turno");
        assert_eq!(turn_start_in(&line("user", "task-notification", "system")), None);
        assert_eq!(turn_start_in(&line("attachment", "human", "typed")), None);
        assert_eq!(turn_start_in(r#"{"type":"user","timestamp":"t"}"#), None, "resultado de una herramienta");
    }

    #[test]
    fn a_conversation_includes_its_subagents_and_nobody_else() {
        let history = temp("historial");
        let folder = history.join("-x-web");
        fs::create_dir_all(folder.join("abc-1/subagents")).unwrap();
        fs::write(folder.join("abc-1.jsonl"), edit("/w/a.ts", "1") + &edit("/w/b.ts", "3")).unwrap();
        fs::write(folder.join("abc-1/subagents/agent-x.jsonl"), edit("/w/sub.ts", "2")).unwrap();
        fs::write(folder.join("otra.jsonl"), edit("/w/ajeno.ts", "9")).unwrap();
        let edited = Edited::default();
        let files = |ids: &[&str]| {
            let ids: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
            edited.activity(&history, &ids).unwrap().files
        };
        assert_eq!(files(&["abc-1"]), ["/w/b.ts", "/w/sub.ts", "/w/a.ts"].map(PathBuf::from));
        // Volver a tocar un archivo lo pone primero; lo leído antes se recuerda.
        let mut out = fs::OpenOptions::new().append(true).open(folder.join("abc-1.jsonl")).unwrap();
        out.write_all(edit("/w/a.ts", "4").as_bytes()).unwrap();
        assert_eq!(files(&["abc-1"]), ["/w/a.ts", "/w/b.ts", "/w/sub.ts"].map(PathBuf::from));
        assert!(files(&["../-x-web/otra", "", "no-existe"]).is_empty());
        fs::remove_dir_all(&history).unwrap();
    }

    #[test]
    fn files_are_grouped_by_the_closest_repo() {
        let base = temp("repos");
        let (repo, nested, loose) = (base.join("erp"), base.join("erp/.wt/rama"), base.join("notas"));
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(nested.join("src")).unwrap();
        fs::write(nested.join(".git"), "gitdir: x").unwrap();
        fs::create_dir_all(&loose).unwrap();
        let files = [
            nested.join("src/a.ts"),
            repo.join("b.ts"),
            nested.join("c.ts"),
            loose.join("d.md"),
            // Worktree borrado: no cuenta como cambio de `erp`.
            repo.join(".wt/borrada/e.ts"),
        ];
        let expected = vec![(nested.clone(), vec![files[0].clone(), files[2].clone()]), (repo, vec![files[1].clone()])];
        assert_eq!(split_by_repo(&files), (expected, vec![loose.join("d.md")]));
        fs::remove_dir_all(&base).unwrap();
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = crate::tools::git().arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// Repo con `a.txt` commiteado, en `base/<rel>`.
    fn repo_in(base: &Path, rel: &str) -> PathBuf {
        let repo = base.join(rel);
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["config", "user.name", "t"]);
        git(&repo, &["config", "user.email", "t@t"]);
        fs::write(repo.join("a.txt"), "uno\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "base"]);
        repo
    }

    fn roots_of(project: &Path, home: &Path) -> Roots {
        Roots(Mutex::new(crate::roots::build(&[project.to_path_buf()], home)))
    }

    /// Una conversación que editó `files`.
    fn in_turn(start: &str, files: Vec<PathBuf>) -> Activity {
        Activity { is_known: true, turns: vec![Turn { start: start.into(), files: files.clone() }], files }
    }

    #[test]
    fn an_idle_conversation_does_not_bring_old_commits() {
        let (a, b, untouched) = (PathBuf::from("/a"), PathBuf::from("/b"), PathBuf::from("/c"));
        let edited = |repos: &[&PathBuf]| repos.iter().map(|r| (r.to_path_buf(), Vec::new())).collect::<Vec<RepoFiles>>();
        let turns = [("2026-01-01", edited(&[&a, &b])), ("2026-01-04", edited(&[&a]))];
        assert_eq!(turn_in(&a, &turns).as_deref(), Some("2026-01-04"), "la quieta no manda");
        assert_eq!(turn_in(&b, &turns).as_deref(), Some("2026-01-01"), "solo la editó la quieta");
        assert_eq!(turn_in(&untouched, &turns).as_deref(), Some("2026-01-04"));
        assert_eq!(turn_in(&a, &[]), None);
    }

    #[test]
    fn each_conversation_keeps_its_own_turn() {
        let history = temp("turnos");
        let folder = history.join("-x-web");
        fs::create_dir_all(&folder).unwrap();
        let message = |when: &str| {
            let line = serde_json::json!({ "type": "user", "timestamp": when, "origin": { "kind": "human" }, "promptSource": "typed" });
            format!("{line}\n")
        };
        fs::write(folder.join("a.jsonl"), message("1") + &edit("/w/a.ts", "2")).unwrap();
        fs::write(folder.join("b.jsonl"), message("5") + &edit("/w/b.ts", "6")).unwrap();
        let edited = Edited::default();
        let read = |ids: &[&str]| edited.activity(&history, &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap();
        let turn = |start: &str, file: &str| Turn { start: start.into(), files: vec![file.into()] };
        assert_eq!(read(&["a", "b"]).turns, [turn("1", "/w/a.ts"), turn("5", "/w/b.ts")]);
        assert!(!read(&["sin-archivo"]).is_known, "un id sin conversación no alcanza para decir que está limpio");
        fs::remove_dir_all(&history).unwrap();
    }

    #[test]
    fn repos_it_cannot_follow_are_named_and_shared_ones_are_view_only() {
        let home = temp("limites");
        let project = repo_in(&home, "web");
        let hidden = repo_in(&home, ".config/editor");
        let mono = repo_in(&home, "mono");
        let other = mono.join("apps/otro");
        fs::create_dir_all(&other).unwrap();
        fs::write(mono.join("a.txt"), "dos\n").unwrap();
        fs::write(mono.join("ajeno.txt"), "x\n").unwrap();
        let roots = Roots(Mutex::new(crate::roots::build(&[project.clone(), other], &home)));
        let activity = in_turn("2999-01-01T00:00:00.000Z", vec![hidden.join("a.txt"), mono.join("a.txt")]);
        let found = followed(&project, &activity, &roots, &home, || Ok(())).unwrap();
        assert_eq!(found.skipped, [hidden.to_string_lossy()]);
        assert_eq!(found.repos.len(), 1);
        assert!(found.repos[0].is_partial, "su stage es también del otro proyecto");
        assert_eq!(rels(&found.repos[0].changes), ["a.txt"]);

        // Si ese repo se rompe, se dice en su fila y lo demás se sigue viendo.
        fs::write(mono.join(".git/config"), "roto [").unwrap();
        let found = followed(&project, &activity, &roots, &home, || Ok(())).unwrap();
        assert!(found.repos[0].changes.error.is_some());
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_deleted_folder_still_belongs_to_its_repo() {
        let home = temp("carpeta-borrada");
        let repo = repo_in(&home, "api");
        fs::create_dir_all(repo.join("src/v1")).unwrap();
        let gone = repo.join("src/v1/ruta.ts");
        fs::write(&gone, "x\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "ruta"]);
        fs::remove_dir_all(repo.join("src")).unwrap();
        // Lo de un worktree borrado no está en el commit: no es de este repo.
        let files = [gone.clone(), repo.join(".wt/borrada/e.ts")];
        assert_eq!(split_by_repo(&files), (vec![(repo, vec![gone])], vec![]));
        fs::remove_dir_all(&home).unwrap();
    }

    fn rels(changes: &RepoChanges) -> Vec<&str> {
        changes.files.iter().map(|f| f.rel.as_str()).collect()
    }

    #[test]
    fn worktrees_where_claude_edits_show_up_with_their_commits() {
        let home = temp("seguidos");
        let project = repo_in(&home, "web");
        let (sibling, nested) = (home.join("worktrees/uno"), project.join(".claude/worktrees/dos"));
        for (path, branch) in [(&sibling, "uno"), (&nested, "dos")] {
            git(&project, &["worktree", "add", "-q", "-b", branch, path.to_str().unwrap()]);
        }
        fs::write(sibling.join("a.txt"), "dos\n").unwrap();
        fs::write(nested.join("nuevo.txt"), "x\n").unwrap();
        git(&nested, &["add", "."]);
        git(&nested, &["commit", "-qm", "hecho"]);
        // Todo lo de este test es de este turno, salvo que se diga otra cosa.
        let activity = in_turn("2000-01-01T00:00:00.000Z", vec![nested.join("nuevo.txt"), sibling.join("a.txt"), home.join("nota.md")]);
        let roots = roots_of(&project, &home);
        let found = followed(&project, &activity, &roots, &home, || Ok(())).unwrap();
        assert!(found.is_known);
        let branches: Vec<_> = found.repos.iter().map(|r| (r.changes.branch.head.as_deref().unwrap(), rels(&r.changes))).collect();
        assert_eq!(branches, [("dos", vec![]), ("uno", vec!["a.txt"])]);
        // El worktree quedó limpio, pero lo commiteado se sigue viendo.
        let nested_commit = found.committed.iter().find(|c| Path::new(&c.root) == nested).unwrap();
        assert_eq!(nested_commit.files[0].rel, "nuevo.txt");
        assert_eq!(found.without_git, [home.join("nota.md").to_string_lossy()]);
        assert!(roots.check_followed(sibling.join("a.txt").to_str().unwrap()).is_ok());

        // Otro turno: lo commiteado antes ya no es de este.
        let later = in_turn("2999-01-01T00:00:00.000Z", activity.files);
        assert!(followed(&project, &later, &roots, &home, || Ok(())).unwrap().committed.is_empty());

        // Worktree borrado: se va de la lista, sin error.
        git(&project, &["worktree", "remove", "--force", sibling.to_str().unwrap()]);
        assert_eq!(followed(&project, &later, &roots, &home, || Ok(())).unwrap().repos.len(), 1);
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_project_inside_a_repo_shows_only_what_claude_touched_outside_it() {
        let home = temp("subcarpeta");
        let mono = repo_in(&home, "mono");
        let project = mono.join("clientes/uno");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(mono.join("app/[id]")).unwrap();
        for rel in ["clientes/uno/propio.ts", "app/[id]/page.ts", "app/ajeno.ts"] {
            fs::write(mono.join(rel), "x\n").unwrap();
        }
        let files = vec![mono.join("app/[id]/page.ts"), project.join("propio.ts")];
        let activity = in_turn("2000-01-01T00:00:00.000Z", files);
        let roots = roots_of(&project, &home);
        let found = followed(&project, &activity, &roots, &home, || Ok(())).unwrap();
        assert_eq!(found.repos.len(), 1);
        assert!(found.repos[0].is_partial);
        assert_eq!(rels(&found.repos[0].changes), ["app/[id]/page.ts"], "ni lo ajeno ni lo que ya muestra el proyecto");

        // Al commitear, tampoco aparece lo de otra conversación.
        git(&mono, &["add", "."]);
        git(&mono, &["commit", "-qm", "todo"]);
        let found = followed(&project, &activity, &roots, &home, || Ok(())).unwrap();
        let names: Vec<_> = found.committed[0].files.iter().map(|f| f.rel.as_str()).collect();
        assert!(names.contains(&"app/[id]/page.ts") && names.contains(&"clientes/uno/propio.ts"));
        assert!(!names.contains(&"app/ajeno.ts"));
        fs::remove_dir_all(&home).unwrap();
    }

    /// Con las conversaciones abiertas de verdad (solo lee, imprime cantidades):
    /// `cargo test --lib -- --ignored --nocapture open_conversations`.
    #[test]
    #[ignore]
    fn open_conversations() {
        let bin = crate::herdr::binary().expect("herdr instalado");
        let history = PathBuf::from(std::env::var("HOME").unwrap()).join(".claude/projects");
        let edited = Edited::default();
        let mut projects: Vec<String> =
            crate::herdr::keys(&bin).unwrap().iter().filter_map(|k| Some(k.rsplit_once('/')?.0.to_string())).collect();
        projects.sort();
        projects.dedup();
        for (i, project) in projects.iter().enumerate() {
            let sessions = crate::herdr::sessions(&bin, project).unwrap();
            let start = std::time::Instant::now();
            let files = edited.activity(&history, &sessions).unwrap().files;
            let first = start.elapsed();
            let start = std::time::Instant::now();
            edited.activity(&history, &sessions).unwrap();
            let again = start.elapsed();
            let (repos, loose) = split_by_repo(&files);
            let outside = repos.iter().filter(|(r, _)| r != Path::new(project)).count();
            println!(
                "proyecto {i}: {} conversaciones, {} archivos, {} repos ({outside} fuera), {} sin git, {first:?} y {again:?}",
                sessions.len(),
                files.len(),
                repos.len(),
                loose.len()
            );
        }
    }
}
