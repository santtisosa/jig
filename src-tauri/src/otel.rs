//! Telemetría de Claude Code sin salir de la Mac: un receptor OTLP/HTTP (JSON)
//! en 127.0.0.1 que junta los eventos de las sesiones lanzadas desde Jig y los
//! resume: costo por skill, agente y MCP, y cuánto tardan las herramientas.
//! Solo eventos (logs), sin métricas; vive en memoria mientras Jig esté abierto.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

/// Un pedido de OTLP con un lote grande de eventos ronda los cientos de KB.
const MAX_BODY: usize = 8 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);

static PORT: OnceLock<u16> = OnceLock::new();
static AGG: OnceLock<Mutex<Aggregate>> = OnceLock::new();

fn agg() -> &'static Mutex<Aggregate> {
    AGG.get_or_init(|| Mutex::new(Aggregate::default()))
}

#[derive(Default, Debug, Clone, Serialize, PartialEq)]
pub struct CostRow {
    pub name: String,
    pub cost_usd: f64,
    pub requests: u32,
}

#[derive(Default, Debug, Clone, Serialize, PartialEq)]
pub struct ToolRow {
    pub name: String,
    pub count: u32,
    pub failures: u32,
    pub total_ms: f64,
    pub max_ms: f64,
}

#[derive(Default, Debug)]
struct Aggregate {
    by_skill: HashMap<String, CostRow>,
    by_agent: HashMap<String, CostRow>,
    by_mcp: HashMap<String, CostRow>,
    by_model: HashMap<String, CostRow>,
    tools: HashMap<String, ToolRow>,
    events: u32,
    since_ms: u64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Summary {
    pub port: Option<u16>,
    pub events: u32,
    pub since_ms: u64,
    pub by_skill: Vec<CostRow>,
    pub by_agent: Vec<CostRow>,
    pub by_mcp: Vec<CostRow>,
    pub by_model: Vec<CostRow>,
    pub tools: Vec<ToolRow>,
}

/// Valor de un atributo OTLP (`{"stringValue": ...}`, `intValue` como string o número, `doubleValue`).
fn attr_value(v: &Value) -> Value {
    if let Some(s) = v["stringValue"].as_str() {
        return Value::String(s.into());
    }
    if let Some(n) = v["intValue"].as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v["intValue"].as_i64()) {
        return Value::from(n);
    }
    if let Some(n) = v["doubleValue"].as_f64() {
        return Value::from(n);
    }
    if let Some(b) = v["boolValue"].as_bool() {
        return Value::Bool(b);
    }
    Value::Null
}

/// Eventos de un cuerpo OTLP JSON de logs: (nombre, atributos).
pub fn parse_logs(body: &str) -> Vec<(String, HashMap<String, Value>)> {
    let Ok(v) = serde_json::from_str::<Value>(body) else { return Vec::new() };
    let mut out = Vec::new();
    for rl in v["resourceLogs"].as_array().into_iter().flatten() {
        for sl in rl["scopeLogs"].as_array().into_iter().flatten() {
            for rec in sl["logRecords"].as_array().into_iter().flatten() {
                let attrs: HashMap<String, Value> = rec["attributes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|a| Some((a["key"].as_str()?.to_string(), attr_value(&a["value"]))))
                    .collect();
                let name = attrs
                    .get("event.name")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| rec["body"]["stringValue"].as_str().map(|s| s.trim_start_matches("claude_code.").to_string()))
                    .unwrap_or_default();
                out.push((name, attrs));
            }
        }
    }
    out
}

fn num(attrs: &HashMap<String, Value>, key: &str) -> f64 {
    match attrs.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn text<'a>(attrs: &'a HashMap<String, Value>, key: &str) -> Option<&'a str> {
    attrs.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn add_cost(map: &mut HashMap<String, CostRow>, name: &str, cost: f64) {
    let row = map.entry(name.to_string()).or_insert_with(|| CostRow { name: name.to_string(), ..CostRow::default() });
    row.cost_usd += cost;
    row.requests += 1;
}

fn apply(agg: &mut Aggregate, name: &str, attrs: &HashMap<String, Value>) {
    agg.events += 1;
    match name {
        "api_request" => {
            let cost = num(attrs, "cost_usd");
            if let Some(m) = text(attrs, "model") {
                add_cost(&mut agg.by_model, m, cost);
            }
            if let Some(s) = text(attrs, "skill.name") {
                add_cost(&mut agg.by_skill, s, cost);
            }
            // Sin agente explícito, query_source dice si fue el hilo principal o un subagente.
            if let Some(a) = text(attrs, "agent.name").or_else(|| text(attrs, "query_source")) {
                add_cost(&mut agg.by_agent, a, cost);
            }
            if let Some(m) = text(attrs, "mcp_server.name") {
                add_cost(&mut agg.by_mcp, m, cost);
            }
        }
        "tool_result" => {
            let tool = text(attrs, "tool_name").unwrap_or("?");
            let ms = num(attrs, "duration_ms");
            let row = agg.tools.entry(tool.to_string()).or_insert_with(|| ToolRow { name: tool.to_string(), ..ToolRow::default() });
            row.count += 1;
            row.total_ms += ms;
            row.max_ms = row.max_ms.max(ms);
            if text(attrs, "success") == Some("false") {
                row.failures += 1;
            }
        }
        _ => {}
    }
}

/// Lee un pedido HTTP/1.1 simple: devuelve (ruta, cuerpo).
fn read_request(stream: &mut TcpStream) -> Option<(String, String)> {
    stream.set_read_timeout(Some(READ_TIMEOUT)).ok()?;
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let path = line.split_whitespace().nth(1)?.to_string();
    let mut length = 0usize;
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).ok()?;
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((k, v)) = header.split_once(':')
            && k.eq_ignore_ascii_case("content-length")
        {
            length = v.trim().parse().ok()?;
        }
    }
    if length > MAX_BODY {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some((path, String::from_utf8_lossy(&body).into_owned()))
}

fn handle(mut stream: TcpStream) {
    let ok = match read_request(&mut stream) {
        Some((path, body)) if path.starts_with("/v1/logs") => {
            if let Ok(mut a) = agg().lock() {
                for (name, attrs) in parse_logs(&body) {
                    apply(&mut a, &name, &attrs);
                }
            }
            true
        }
        // Métricas o trazas (si alguien las manda): se aceptan y se descartan.
        Some(_) => true,
        None => false,
    };
    let status = if ok { "200 OK" } else { "400 Bad Request" };
    let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
}

/// Arranca el receptor en un puerto libre de 127.0.0.1 (solo esta Mac). Una vez por proceso.
pub fn start(now_ms: u64) {
    if PORT.get().is_some() {
        return;
    }
    let listener = match TcpListener::bind(("127.0.0.1", 0)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[otel] sin receptor: {e}");
            return;
        }
    };
    let Ok(addr) = listener.local_addr() else { return };
    if let Ok(mut a) = agg().lock() {
        a.since_ms = now_ms;
    }
    let _ = PORT.set(addr.port());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || handle(stream));
        }
    });
}

/// Variables que hacen que un claude mande sus eventos a Jig.
pub fn claude_env() -> Option<Vec<(&'static str, String)>> {
    let port = PORT.get()?;
    Some(vec![
        ("CLAUDE_CODE_ENABLE_TELEMETRY", "1".into()),
        ("OTEL_LOGS_EXPORTER", "otlp".into()),
        ("OTEL_METRICS_EXPORTER", "none".into()),
        ("OTEL_EXPORTER_OTLP_LOGS_PROTOCOL", "http/json".into()),
        ("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", format!("http://127.0.0.1:{port}/v1/logs")),
        ("OTEL_LOG_TOOL_DETAILS", "1".into()),
    ])
}

/// Prefijo para `claude …`: activa la telemetría hacia Jig, salvo que ya tengas
/// un colector OTLP configurado en tu shell (ahí no se toca nada).
pub fn claude_env_prefix() -> Option<String> {
    let vars: Vec<String> = claude_env()?.into_iter().map(|(k, v)| format!("{k}={v}")).collect();
    Some(format!(
        "env $([ -z \"$OTEL_EXPORTER_OTLP_ENDPOINT$OTEL_EXPORTER_OTLP_LOGS_ENDPOINT\" ] && echo {}) ",
        vars.join(" ")
    ))
}

fn sorted_costs(map: &HashMap<String, CostRow>) -> Vec<CostRow> {
    let mut rows: Vec<CostRow> = map.values().cloned().collect();
    rows.sort_by(|a, b| b.cost_usd.total_cmp(&a.cost_usd));
    rows
}

#[tauri::command]
pub fn otel_summary() -> Result<Summary, String> {
    let a = agg().lock().map_err(|e| e.to_string())?;
    let mut tools: Vec<ToolRow> = a.tools.values().cloned().collect();
    tools.sort_by(|x, y| y.total_ms.total_cmp(&x.total_ms));
    Ok(Summary {
        port: PORT.get().copied(),
        events: a.events,
        since_ms: a.since_ms,
        by_skill: sorted_costs(&a.by_skill),
        by_agent: sorted_costs(&a.by_agent),
        by_mcp: sorted_costs(&a.by_mcp),
        by_model: sorted_costs(&a.by_model),
        tools,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = r#"{"resourceLogs":[{"scopeLogs":[{"logRecords":[
      {"body":{"stringValue":"claude_code.api_request"},"attributes":[
        {"key":"event.name","value":{"stringValue":"api_request"}},
        {"key":"model","value":{"stringValue":"claude-opus-5-5"}},
        {"key":"cost_usd","value":{"doubleValue":0.25}},
        {"key":"skill.name","value":{"stringValue":"spec"}},
        {"key":"query_source","value":{"stringValue":"repl_main_thread"}}]},
      {"attributes":[
        {"key":"event.name","value":{"stringValue":"tool_result"}},
        {"key":"tool_name","value":{"stringValue":"Bash"}},
        {"key":"success","value":{"stringValue":"false"}},
        {"key":"duration_ms","value":{"intValue":"1500"}}]}
    ]}]}]}"#;

    #[test]
    fn aggregates_cost_and_tool_time() {
        let mut a = Aggregate::default();
        for (name, attrs) in parse_logs(BODY) {
            apply(&mut a, &name, &attrs);
        }
        assert_eq!(a.events, 2);
        assert!((a.by_skill["spec"].cost_usd - 0.25).abs() < 1e-9);
        assert_eq!(a.by_agent["repl_main_thread"].requests, 1);
        assert_eq!(a.tools["Bash"].failures, 1);
        assert!((a.tools["Bash"].max_ms - 1500.0).abs() < 1e-9);
        assert!(parse_logs("no es json").is_empty());
    }

    #[test]
    #[ignore = "corre claude de verdad (gasta poco, haiku)"]
    fn real_claude_exports_here() {
        start(0);
        let port = *PORT.get().unwrap();
        let out = std::process::Command::new("claude")
            .args(["-p", "Respondé solo: ok", "--model", "haiku", "--max-turns", "1", "--setting-sources", "project,local"])
            .env("CLAUDE_CODE_ENABLE_TELEMETRY", "1")
            .env("OTEL_LOGS_EXPORTER", "otlp")
            .env("OTEL_METRICS_EXPORTER", "none")
            .env("OTEL_EXPORTER_OTLP_LOGS_PROTOCOL", "http/json")
            .env("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", format!("http://127.0.0.1:{port}/v1/logs"))
            .env("OTEL_LOG_TOOL_DETAILS", "1")
            .env("OTEL_LOGS_EXPORT_INTERVAL", "1000")
            .output()
            .unwrap();
        println!("claude: {}", String::from_utf8_lossy(&out.stdout).trim());
        std::thread::sleep(Duration::from_secs(3));
        let summary = otel_summary().unwrap();
        println!("{summary:#?}");
        assert!(summary.events > 0, "llegaron eventos");
    }

    #[test]
    #[ignore = "corre claude de verdad por zsh -l -i, como una pestaña de Jig"]
    fn real_prefix_through_login_shell() {
        start(0);
        let prefix = claude_env_prefix().unwrap();
        let command = format!(
            "{prefix}claude -p 'Corré con Bash: env | grep -c OTEL_ y respondé solo el número' --model haiku --max-turns 3 --setting-sources project,local --allowedTools 'Bash(env*)'"
        );
        let out = std::process::Command::new("/bin/zsh").args(["-l", "-i", "-c", &command]).output().unwrap();
        println!("claude: {}", String::from_utf8_lossy(&out.stdout).trim());
        std::thread::sleep(Duration::from_secs(6));
        let summary = otel_summary().unwrap();
        println!("eventos: {}", summary.events);
        assert!(summary.events > 0, "el prefijo hace llegar eventos");
    }

    #[test]
    fn serves_otlp_over_http() {
        start(0);
        let port = *PORT.get().unwrap();
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "POST /v1/logs HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{BODY}", BODY.len()).unwrap();
        let mut resp = String::new();
        s.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 200"), "{resp}");
        assert!(otel_summary().unwrap().events >= 2);
        assert!(claude_env_prefix().unwrap().contains(&format!("127.0.0.1:{port}/v1/logs")));
    }
}
