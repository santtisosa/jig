//! Cloud Run vía `gcloud` (tu sesión): los servicios salen de los
//! `cloudbuild*.yaml` del proyecto (sustituciones `_SERVICE_NAME`/`_SERVICIO` y
//! `_DEPLOY_REGION`/`_REGION`). Solo se consulta cuando lo pedís: gcloud es lento.
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::git::blocking;
use crate::roots::Roots;
use crate::tasks::project_dirs;
use crate::tools::{run, tail_chars, tool};

const GCLOUD_HINT: &str = "Instalá Google Cloud SDK (`brew install --cask google-cloud-sdk`) y `gcloud auth login`.";
const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_LOG_CHARS: usize = 120_000;

const SERVICE_KEYS: [&str; 3] = ["_SERVICE_NAME", "_SERVICIO", "_SERVICE"];
const REGION_KEYS: [&str; 2] = ["_DEPLOY_REGION", "_REGION"];
const PROJECT_KEYS: [&str; 3] = ["_AR_PROJECT_ID", "_PROJECT_ID", "_PROYECTO"];

#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct DeployTarget {
    /// De dónde salió (ej. `backend/cloudbuild-staging.yaml`).
    pub source: String,
    pub service: String,
    pub region: String,
    /// `None`: el del trigger de Cloud Build (hay que elegirlo en Jig).
    pub project: Option<String>,
}

/// Nombres de servicio, región y proyecto de GCP: minúsculas, números y guiones.
/// Empieza con letra (nunca con `-`: sería un flag para gcloud).
fn is_gcp_name(value: &str) -> bool {
    value.len() <= 63
        && value.starts_with(|c: char| c.is_ascii_lowercase())
        && !value.ends_with('-')
        && value.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Sustituciones `KEY: valor` del bloque `substitutions:` (sin un parser YAML entero).
fn substitutions(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut inside = false;
    for line in text.lines() {
        if line.starts_with("substitutions:") {
            inside = true;
            continue;
        }
        if inside && !line.is_empty() && !line.starts_with([' ', '\t', '#']) {
            inside = false;
        }
        if !inside {
            continue;
        }
        if let Some((key, value)) = line.trim().split_once(':') {
            let value = value.split(" #").next().unwrap_or("").trim().trim_matches(['\'', '"']);
            out.push((key.trim().to_string(), value.to_string()));
        }
    }
    out
}

fn pick(subs: &[(String, String)], keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| subs.iter().find(|(key, _)| key == k))
        .map(|(_, v)| v.clone())
        .filter(|v| is_gcp_name(v))
}

fn target_of(text: &str, source: String) -> Option<DeployTarget> {
    let subs = substitutions(text);
    Some(DeployTarget {
        source,
        service: pick(&subs, &SERVICE_KEYS)?,
        region: pick(&subs, &REGION_KEYS)?,
        project: pick(&subs, &PROJECT_KEYS),
    })
}

pub fn detect(root: &Path) -> Vec<DeployTarget> {
    let mut out: Vec<DeployTarget> = Vec::new();
    for (name, dir) in project_dirs(root) {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut files: Vec<String> = entries
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|f| f.starts_with("cloudbuild") && (f.ends_with(".yaml") || f.ends_with(".yml")))
            .collect();
        // El cloudbuild.yaml principal primero: si una variante (admin, staging) apunta
        // al mismo servicio, la fuente que se muestra es la principal.
        files.sort_by_key(|f| (!f.starts_with("cloudbuild.y"), f.clone()));
        for file in files {
            let source = if name.is_empty() { file.clone() } else { format!("{name}/{file}") };
            let Some(target) = fs::read_to_string(dir.join(&file)).ok().and_then(|t| target_of(&t, source)) else {
                continue;
            };
            let is_dup = out.iter().any(|t| t.service == target.service && t.region == target.region && t.project == target.project);
            if !is_dup {
                out.push(target);
            }
        }
    }
    out
}

#[tauri::command]
pub async fn cloudrun_targets(roots: State<'_, Roots>, path: String) -> Result<Vec<DeployTarget>, String> {
    let root = roots.check(&path)?;
    blocking(move || Ok(detect(&root))).await
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ServiceStatus {
    pub url: Option<String>,
    pub is_ready: bool,
    /// Mensaje de la condición Ready si no está lista (ej. el error del último deploy).
    pub message: Option<String>,
    pub revision: Option<String>,
    /// La revisión más nueva no es la que sirve: el último deploy falló o sigue.
    pub is_rolling_out: bool,
    pub updated_at: Option<String>,
}

fn parse_status(v: &Value) -> ServiceStatus {
    let conditions = v["status"]["conditions"].as_array().cloned().unwrap_or_default();
    let ready = conditions.iter().find(|c| c["type"] == "Ready");
    let ready_rev = v["status"]["latestReadyRevisionName"].as_str();
    let created_rev = v["status"]["latestCreatedRevisionName"].as_str();
    ServiceStatus {
        url: v["status"]["url"].as_str().map(str::to_string),
        is_ready: ready.is_some_and(|c| c["status"] == "True"),
        message: ready.and_then(|c| c["message"].as_str()).map(str::to_string),
        revision: ready_rev.map(str::to_string),
        is_rolling_out: ready_rev.is_some() && created_rev.is_some() && ready_rev != created_rev,
        updated_at: ready.and_then(|c| c["lastTransitionTime"].as_str()).map(str::to_string),
    }
}

fn gcloud_args(args: &[&str], service: &str, region: &str, project: &str) -> Result<std::process::Command, String> {
    if ![service, region, project].iter().all(|v| is_gcp_name(v)) {
        return Err("nombre de servicio, región o proyecto inválido".into());
    }
    let mut cmd = tool("gcloud", GCLOUD_HINT)?;
    cmd.args(args).args([service, "--region", region, "--project", project, "--quiet"]);
    Ok(cmd)
}

/// Errores de gcloud en criollo (el más común: la cuenta activa no tiene permiso).
fn explain(error: String, project: &str) -> String {
    if error.contains("PERMISSION_DENIED") || error.contains("does not have permission") {
        format!("Tu cuenta de gcloud no tiene permiso en {project}. Elegí otro proyecto o cambiá de cuenta (`gcloud config configurations activate …`).")
    } else if error.contains("could not be found") || error.contains("NOT_FOUND") {
        format!("No existe ese servicio en {project}.")
    } else if error.contains("gcloud auth login") || error.contains("Reauthentication") {
        "La sesión de gcloud venció: corré `gcloud auth login` en una terminal.".into()
    } else {
        error
    }
}

#[tauri::command]
pub async fn cloudrun_status(service: String, region: String, project: String) -> Result<ServiceStatus, String> {
    blocking(move || {
        let mut cmd = gcloud_args(&["run", "services", "describe"], &service, &region, &project)?;
        cmd.arg("--format=json");
        let raw = run(cmd, None, TIMEOUT).map_err(|e| explain(e, &project))?;
        let v: Value = serde_json::from_str(&raw).map_err(|e| format!("respuesta rara de gcloud: {e}"))?;
        Ok(parse_status(&v))
    })
    .await
}

#[tauri::command]
pub async fn cloudrun_logs(service: String, region: String, project: String) -> Result<String, String> {
    blocking(move || {
        let mut cmd = gcloud_args(&["run", "services", "logs", "read"], &service, &region, &project)?;
        cmd.args(["--limit", "300", "--freshness", "1d"]);
        let logs = run(cmd, None, TIMEOUT).map_err(|e| explain(e, &project))?;
        if logs.trim().is_empty() {
            return Ok("Sin logs en el último día.".into());
        }
        Ok(tail_chars(&logs, MAX_LOG_CHARS))
    })
    .await
}

/// Proyectos de GCP de tu cuenta, para elegir dónde buscar el servicio.
#[tauri::command]
pub async fn gcloud_projects() -> Result<Vec<String>, String> {
    blocking(|| {
        let mut cmd = tool("gcloud", GCLOUD_HINT)?;
        cmd.args(["projects", "list", "--format=value(projectId)", "--quiet"]);
        let raw = run(cmd, None, TIMEOUT).map_err(|e| explain(e, "tu cuenta"))?;
        Ok(raw.lines().map(str::trim).filter(|l| is_gcp_name(l)).map(str::to_string).collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_targets_from_cloudbuild() {
        let text = "steps:\n  - name: x\nsubstitutions:\n  _AR_PROJECT_ID: tixbeat-prod\n  _SERVICE_NAME: tixbeat-backend # el servicio\n  _DEPLOY_REGION: us-east1\n  _IMAGE: ${_REGION}-x\noptions:\n  logging: CLOUD_LOGGING_ONLY\n";
        let t = target_of(text, "cloudbuild.yaml".into()).unwrap();
        assert_eq!((t.service.as_str(), t.region.as_str(), t.project.as_deref()), ("tixbeat-backend", "us-east1", Some("tixbeat-prod")));
        let es = "substitutions:\n  _REGION: southamerica-east1\n  _SERVICIO: cirene\n  _PROYECTO: ${PROJECT_ID}\n";
        let t = target_of(es, "x".into()).unwrap();
        assert_eq!((t.service.as_str(), t.project), ("cirene", None));
        assert!(target_of("substitutions:\n  _REGION: us-east1\n", "x".into()).is_none());
        assert!(!is_gcp_name("a;rm"));
        assert!(!is_gcp_name("--help"));
        assert!(!is_gcp_name(""));
    }

    #[test]
    fn parses_service_status() {
        let v: Value = serde_json::from_str(r#"{"status":{"url":"https://c.run.app",
            "conditions":[{"type":"Ready","status":"False","message":"Revision failed","lastTransitionTime":"2026-12-01T00:00:00Z"}],
            "latestReadyRevisionName":"c-00015","latestCreatedRevisionName":"c-00016"}}"#).unwrap();
        let s = parse_status(&v);
        assert!(!s.is_ready && s.is_rolling_out);
        assert_eq!(s.message.as_deref(), Some("Revision failed"));
    }
}
