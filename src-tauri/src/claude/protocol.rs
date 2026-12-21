//! Parser delle righe stdout di `claude` (stream-json) in eventi tipizzati. Nessun I/O.
//! Formato di riferimento: docs/claude-protocol.md.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AskType {
    Permission,
    Question,
    Plan,
}

/// Opzione di una domanda di `AskUserQuestion`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskOption {
    pub label: String,
    pub description: String,
}

/// Una domanda di `AskUserQuestion` (l'input ne può contenere più d'una).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskQuestion {
    pub question: String,
    pub header: String,
    pub options: Vec<AskOption>,
    pub multi_select: bool,
}

/// Etichetta degli eventi `Unknown` che riportano un errore della CLI o dell'API (resi come avviso d'errore).
pub const ERROR_LABEL: &str = "Errore di Claude";
/// Tetto del testo di un errore riportato.
const ERROR_TEXT_CAP: usize = 4096;
/// `message.model` dei messaggi prodotti dalla CLI stessa (non dal modello): "Not logged in", errori dell'API…
const SYNTHETIC_MODEL: &str = "<synthetic>";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ClaudeEvent {
    Init {
        session_id: String,
        model: String,
        slash_commands: Vec<String>,
        tools: Vec<String>,
        permission_mode: String,
    },
    /// `id` = `<api message id>:<indice blocco>` per i delta in streaming; per il testo di un subagent
    /// (righe `assistant` complete) `id` = id del messaggio.
    TextDelta { id: String, text: String },
    /// Il testo può essere vuoto (la CLI 2.1.319 non lo espone): serve come indicatore "sta pensando".
    Thinking { id: String, text: String },
    ToolStart { id: String, name: String, input: Value, parent_id: Option<String> },
    ToolEnd { id: String, ok: bool, result: String },
    /// Richiesta `can_use_tool`: `tool_name` e `input` servono al motore per rispondere.
    /// Per `AskUserQuestion`: `questions` ha tutte le domande; `prompt`/`options` ripetono la prima.
    Ask {
        request_id: String,
        ask_type: AskType,
        prompt: String,
        options: Vec<String>,
        questions: Vec<AskQuestion>,
        tool_name: String,
        input: Value,
    },
    /// La CLI ha annullato una richiesta pendente.
    AskCancelled { request_id: String },
    /// Variazione di un todo ricavata dal risultato di `TaskCreate` / `TaskUpdate` (nessuna riga della CLI
    /// contiene la lista intera: chi consuma la ricostruisce dai delta).
    /// Create: `text` e `status:"pending"`. Update: `status` da `statusChange.to`, `text` assente.
    TodoDelta { id: String, text: Option<String>, status: Option<String> },
    /// `context_used_pct` (0–100) calcolato dall'ultima iterazione API, `None` se la riga non basta.
    TurnEnd { context_used_pct: Option<f32>, is_error: bool },
    /// Risposta della CLI a una `control_request` dell'host.
    ControlResponse { request_id: String, ok: bool, payload: Value },
    /// Limiti d'uso dell'account (`rate_limit_event`): valgono per tutto l'account, non solo per la conversazione.
    RateLimit { windows: Vec<RateWindow> },
    /// La CLI ha preso in carico un messaggio dell'utente (`--replay-user-messages`): all'inizio di un turno o, se
    /// arriva mentre Claude lavora, infilato nel turno in corso. I messaggi si prendono in ordine di invio.
    UserEcho { text: String },
    /// Stato di Remote Control della conversazione (`system/bridge_state`): `ready`, `connected`, `reconnecting`,
    /// `disconnected`… come lo scrive la CLI (chi consuma tratta un valore sconosciuto come «in collegamento»).
    Bridge { state: String },
    /// La CLI ha cambiato da sé la modalità dei permessi (`system/status` con `permissionMode`, es. uscendo dal piano).
    PermissionMode { mode: String },
    /// Un agente in esecuzione (righe `system/task_*`): avvio, avanzamento, fine. Ogni riga porta solo una parte dei
    /// campi: chi consuma fonde quelli presenti (`None` = invariato). `status` vale `running` all'avvio, poi quello
    /// finale (`completed`, `failed`, `killed`…); l'avanzamento non lo cambia. `at` è il `written_at` della riga (ISO).
    Task {
        id: String,
        tool_use_id: Option<String>,
        description: Option<String>,
        agent_type: Option<String>,
        activity: Option<String>,
        last_tool: Option<String>,
        tokens: Option<u64>,
        tool_uses: Option<u64>,
        duration_ms: Option<u64>,
        status: Option<String>,
        background: Option<bool>,
        at: Option<String>,
    },
    /// Messaggio JSON-RPC della CLI per un server MCP «sdk» servito dall'host (`control_request/mcp_message`):
    /// lo gestisce l'engine (`browser::mcp`), non arriva alla pagina.
    McpRequest { request_id: String, server: String, message: Value },
    /// Qualunque riga non gestita (o JSON non valido). `label` = `type` o `type/subtype`.
    Unknown { label: String, json: String },
}

/// Una finestra di utilizzo: `name` come la scrive la CLI (`five_hour`, `seven_day`, `seven_day_opus`…),
/// `utilization` 0–1 (assente se la CLI non la dà), `resets_at` in secondi Unix, `status` (`allowed`,
/// `allowed_warning`, `rejected`…).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateWindow {
    pub name: String,
    pub utilization: Option<f64>,
    pub resets_at: Option<i64>,
    pub status: String,
}

/// Le finestre di `rate_limit_info.unifiedWindows` (prima le 5 ore, poi la settimana, poi le altre per nome); una CLI
/// che non le dà ha solo la finestra che limita ora (`rateLimitType`), senza percentuale.
fn parse_rate_limit(v: &Value) -> Vec<ClaudeEvent> {
    let Some(info) = v.get("rate_limit_info") else { return vec![] };
    let window = |name: &str, w: &Value| RateWindow {
        name: name.to_string(),
        utilization: w.get("utilization").and_then(Value::as_f64).filter(|u| u.is_finite()),
        resets_at: w.get("resetsAt").and_then(Value::as_i64),
        status: s(w, "status"),
    };
    let mut windows: Vec<RateWindow> = match info.get("unifiedWindows").and_then(Value::as_object) {
        Some(map) => map.iter().map(|(k, w)| window(k, w)).collect(),
        None => match info.get("rateLimitType").and_then(Value::as_str) {
            Some(t) => vec![window(t, info)],
            None => vec![],
        },
    };
    let rank = |n: &str| match n {
        "five_hour" => 0,
        "seven_day" => 1,
        _ => 2,
    };
    windows.sort_by(|a, b| rank(&a.name).cmp(&rank(&b.name)).then_with(|| a.name.cmp(&b.name)));
    if windows.is_empty() {
        return vec![];
    }
    vec![ClaudeEvent::RateLimit { windows }]
}

/// Interpreta una riga stdout. Non fallisce e non va in panico: una riga vuota dà `[]`,
/// una riga non riconosciuta o non valida dà `Unknown`.
pub fn parse_line(line: &str) -> Vec<ClaudeEvent> {
    let line = line.trim();
    if line.is_empty() {
        return vec![];
    }
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![unknown("invalid-json", line)];
    };
    match v.get("type").and_then(Value::as_str).unwrap_or("") {
        "system" => parse_system(&v, line),
        "stream_event" => parse_stream_event(&v),
        "assistant" => parse_assistant(&v),
        "user" => parse_user(&v, line),
        "result" => parse_result(&v),
        "control_request" => parse_control_request(&v, line),
        "control_cancel_request" => vec![ClaudeEvent::AskCancelled { request_id: s(&v, "request_id") }],
        "control_response" => vec![parse_control_response(&v)],
        // limiti d'uso: non un messaggio della conversazione, li mostra la riga in fondo
        "rate_limit_event" => parse_rate_limit(&v),
        _ => vec![unknown(&label(&v), line)],
    }
}

fn unknown(label: &str, json: &str) -> ClaudeEvent {
    ClaudeEvent::Unknown { label: label.to_string(), json: json.to_string() }
}

fn label(v: &Value) -> String {
    let t = v.get("type").and_then(Value::as_str).unwrap_or("unknown");
    match v.get("subtype").and_then(Value::as_str) {
        Some(sub) => format!("{t}/{sub}"),
        None => t.to_string(),
    }
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn str_list(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

fn parent_id(v: &Value) -> Option<String> {
    v.get("parent_tool_use_id").and_then(Value::as_str).map(String::from)
}

/// Etichetta della riga mostrata dopo una compattazione del contesto (dal vivo e nella storia letta da file).
pub const COMPACT_LABEL: &str = "Contesto compattato";

/// Delle righe `system` contano `init`, la compattazione e gli agenti (`task_*`, per il pannello degli agenti in
/// esecuzione): le altre (stato della richiesta, token di thinking, hook, riepiloghi…) sono avanzamento interno della
/// CLI, e ogni versione ne aggiunge di nuove. Mostrarle riempirebbe la chat di righe tecniche: l'attività in corso la
/// ricava l'interfaccia dagli eventi veri (thinking, strumenti, testo).
fn parse_system(v: &Value, line: &str) -> Vec<ClaudeEvent> {
    let sub = v.get("subtype").and_then(Value::as_str);
    if sub == Some("compact_boundary") {
        return vec![unknown(COMPACT_LABEL, line)];
    }
    if let Some(task) = sub.and_then(|sub| parse_task(v, sub)) {
        return vec![task];
    }
    if sub == Some("bridge_state") {
        return v.get("state").and_then(Value::as_str).filter(|x| !x.is_empty())
            .map(|x| vec![ClaudeEvent::Bridge { state: x.to_string() }]).unwrap_or_default();
    }
    if sub == Some("status") {
        return v.get("permissionMode").and_then(Value::as_str).filter(|m| !m.is_empty())
            .map(|m| vec![ClaudeEvent::PermissionMode { mode: m.to_string() }]).unwrap_or_default();
    }
    if sub != Some("init") {
        return vec![];
    }
    vec![ClaudeEvent::Init {
        session_id: s(v, "session_id"),
        model: s(v, "model"),
        slash_commands: str_list(v, "slash_commands"),
        tools: str_list(v, "tools"),
        permission_mode: s(v, "permissionMode"),
    }]
}

/// `task_started` / `task_progress` / `task_updated` / `task_notification` → `Task`; le altre `task_*` (es. il
/// riepilogo `task_summary`, senza `task_id`) no.
fn parse_task(v: &Value, sub: &str) -> Option<ClaudeEvent> {
    let id = v.get("task_id").and_then(Value::as_str).filter(|x| !x.is_empty())?.to_string();
    let opt = |o: &Value, k: &str| o.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()).map(String::from);
    let usage = v.get("usage");
    let num = |k: &str| usage.and_then(|u| u.get(k)).and_then(Value::as_u64);
    let status = match sub {
        "task_started" => Some("running".to_string()),
        "task_progress" => None,
        "task_updated" => v.get("patch").and_then(|p| opt(p, "status")),
        "task_notification" => opt(v, "status"),
        _ => return None,
    };
    let (description, activity) = match sub {
        // nell'avanzamento `description` è il passo in corso (es. "Running Print contents of uno.txt")
        "task_progress" => (None, opt(v, "description")),
        "task_updated" => (None, None),
        _ => (opt(v, "description"), None),
    };
    Some(ClaudeEvent::Task {
        id,
        tool_use_id: opt(v, "tool_use_id"),
        description,
        agent_type: opt(v, "subagent_type").or_else(|| opt(v, "task_type")),
        activity,
        last_tool: opt(v, "last_tool_name"),
        tokens: num("total_tokens"),
        tool_uses: num("tool_uses"),
        duration_ms: num("duration_ms"),
        status,
        background: v.get("is_backgrounded").and_then(Value::as_bool),
        at: opt(v, "written_at"),
    })
}

/// Solo i delta di testo e thinking; gli altri eventi SSE (start/stop, input parziale degli strumenti,
/// firme) sono rumore già coperto dalle righe `assistant`, quindi non producono nulla.
fn parse_stream_event(v: &Value) -> Vec<ClaudeEvent> {
    let Some(ev) = v.get("event") else { return vec![] };
    if ev.get("type").and_then(Value::as_str) != Some("content_block_delta") {
        return vec![];
    }
    let id = format!("{}:{}", s(v, "api_message_id"), ev.get("index").and_then(Value::as_u64).unwrap_or(0));
    let Some(delta) = ev.get("delta") else { return vec![] };
    match delta.get("type").and_then(Value::as_str) {
        Some("text_delta") => vec![ClaudeEvent::TextDelta { id, text: s(delta, "text") }],
        Some("thinking_delta") => vec![ClaudeEvent::Thinking { id, text: s(delta, "thinking") }],
        _ => vec![],
    }
}

/// Una riga `assistant` porta un solo blocco. I tool_use danno `ToolStart`. Il testo dei blocchi
/// principali è già arrivato dai delta (`--include-partial-messages`) e non si riemette; quello di un
/// subagent no (nessun delta), quindi lo si emette qui. Lo stesso per i messaggi sintetici della CLI
/// (`model: "<synthetic>"`: "Not logged in · Please run /login", errori dell'API), che non hanno mai delta:
/// senza, durante un turno dal vivo non si vedrebbero.
fn parse_assistant(v: &Value) -> Vec<ClaudeEvent> {
    let Some(msg) = v.get("message") else { return vec![] };
    let parent = parent_id(v);
    let synthetic = msg.get("model").and_then(Value::as_str) == Some(SYNTHETIC_MODEL);
    let Some(blocks) = msg.get("content").and_then(Value::as_array) else { return vec![] };
    let mut out = vec![];
    for b in blocks {
        match b.get("type").and_then(Value::as_str) {
            Some("tool_use") => out.push(ClaudeEvent::ToolStart {
                id: s(b, "id"),
                name: s(b, "name"),
                input: b.get("input").cloned().unwrap_or(Value::Null),
                parent_id: parent.clone(),
            }),
            Some("text") if parent.is_some() => {
                out.push(ClaudeEvent::TextDelta { id: s(msg, "id"), text: s(b, "text") })
            }
            Some("text") if synthetic => {
                let id = [s(msg, "id"), s(v, "uuid")].into_iter().find(|x| !x.is_empty()).unwrap_or_default();
                out.push(ClaudeEvent::TextDelta { id: format!("synthetic:{id}"), text: s(b, "text") })
            }
            _ => {}
        }
    }
    out
}

fn tool_result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(t)) => t.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn parse_user(v: &Value, line: &str) -> Vec<ClaudeEvent> {
    if v.get("isReplay").and_then(Value::as_bool) == Some(true) && !has_tool_results(v) {
        return vec![ClaudeEvent::UserEcho { text: replay_text(v.pointer("/message/content")) }];
    }
    let blocks = v.pointer("/message/content").and_then(Value::as_array);
    let mut out: Vec<ClaudeEvent> = blocks
        .into_iter()
        .flatten()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
        .map(|b| ClaudeEvent::ToolEnd {
            id: s(b, "tool_use_id"),
            ok: !b.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            result: tool_result_text(b.get("content")),
        })
        .collect();
    if out.is_empty() {
        // Replay di messaggi utente, output di comandi locali, marker di interruzione.
        return vec![unknown("user", line)];
    }
    if let Some(d) = todo_delta(v.get("tool_use_result")) {
        out.push(d);
    }
    out
}

fn has_tool_results(v: &Value) -> bool {
    v.pointer("/message/content").and_then(Value::as_array).is_some_and(|a| a.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")))
}

/// Testo di un messaggio utente: stringa, o i blocchi `text` uniti (le immagini non contano).
fn replay_text(c: Option<&Value>) -> String {
    match c {
        Some(Value::String(t)) => t.clone(),
        Some(Value::Array(a)) => a.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("text")).map(|b| s(b, "text")).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// `TaskCreate` → `task:{id,subject}`; `TaskUpdate` → `taskId` + `statusChange.to`. Un risultato
/// in errore è una stringa e non produce nulla.
fn todo_delta(r: Option<&Value>) -> Option<ClaudeEvent> {
    let r = r?;
    if let Some(task) = r.get("task") {
        let id = task.get("id").and_then(Value::as_str)?;
        let text = task.get("subject").and_then(Value::as_str)?;
        let status = task.get("status").and_then(Value::as_str).unwrap_or("pending");
        return Some(ClaudeEvent::TodoDelta {
            id: id.to_string(),
            text: Some(text.to_string()),
            status: Some(status.to_string()),
        });
    }
    let id = r.get("taskId").and_then(Value::as_str)?;
    let status = r.pointer("/statusChange/to").and_then(Value::as_str)?;
    Some(ClaudeEvent::TodoDelta { id: id.to_string(), text: None, status: Some(status.to_string()) })
}

/// Contesto usato (§9): ultima iterazione = input + cache read + cache creation + output;
/// finestra = `contextWindow` di `modelUsage`, solo se non ambigua (tutti i modelli concordano).
fn context_pct(v: &Value) -> Option<f32> {
    let it = v.pointer("/usage/iterations")?.as_array()?.last()?;
    let n = |k: &str| it.get(k).and_then(Value::as_u64).unwrap_or(0);
    let used = n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
    let mut windows = v
        .get("modelUsage")?
        .as_object()?
        .values()
        .filter_map(|m| m.get("contextWindow").and_then(Value::as_u64));
    let w = windows.next()?;
    if w == 0 || windows.any(|x| x != w) {
        return None;
    }
    Some((used as f64 / w as f64 * 100.0) as f32)
}

/// Fine turno. Con `is_error` e un testo in `result` (errore dell'API, accesso scaduto…) prima un avviso
/// `Unknown { label: ERROR_LABEL }` con quel testo (al massimo 4 KB): altrimenti l'errore non si vedrebbe.
fn parse_result(v: &Value) -> Vec<ClaudeEvent> {
    let is_error = v.get("is_error").and_then(Value::as_bool).unwrap_or(false);
    let mut out = vec![];
    if let Some(text) = v.get("result").and_then(Value::as_str).filter(|t| is_error && !t.trim().is_empty()) {
        let mut end = text.len().min(ERROR_TEXT_CAP);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        out.push(unknown(ERROR_LABEL, &text[..end]));
    }
    out.push(ClaudeEvent::TurnEnd { context_used_pct: context_pct(v), is_error });
    out
}

fn ask_questions(input: &Value) -> Vec<AskQuestion> {
    input
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|q| AskQuestion {
            question: s(q, "question"),
            header: s(q, "header"),
            options: q
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|o| AskOption { label: s(o, "label"), description: s(o, "description") })
                .collect(),
            multi_select: q.get("multiSelect").and_then(Value::as_bool).unwrap_or(false),
        })
        .collect()
}

fn parse_control_request(v: &Value, line: &str) -> Vec<ClaudeEvent> {
    let req = v.get("request").unwrap_or(&Value::Null);
    if req.get("subtype").and_then(Value::as_str) == Some("mcp_message") {
        let message = req.get("message").cloned().unwrap_or(Value::Null);
        return vec![ClaudeEvent::McpRequest { request_id: s(v, "request_id"), server: s(req, "server_name"), message }];
    }
    if req.get("subtype").and_then(Value::as_str) != Some("can_use_tool") {
        let sub = req.get("subtype").and_then(Value::as_str).unwrap_or("?");
        return vec![unknown(&format!("control_request/{sub}"), line)];
    }
    let tool_name = s(req, "tool_name");
    let input = req.get("input").cloned().unwrap_or(Value::Null);
    let (ask_type, prompt, options, questions) = match tool_name.as_str() {
        "AskUserQuestion" => {
            let questions = ask_questions(&input);
            let first = questions.first();
            let prompt = first.map(|q| q.question.clone()).unwrap_or_default();
            let options = first.map(|q| q.options.iter().map(|o| o.label.clone()).collect()).unwrap_or_default();
            (AskType::Question, prompt, options, questions)
        }
        "ExitPlanMode" => (AskType::Plan, s(&input, "plan"), vec![], vec![]),
        _ => (AskType::Permission, permission_summary(&tool_name, &input, req), vec![], vec![]),
    };
    vec![ClaudeEvent::Ask { request_id: s(v, "request_id"), ask_type, prompt, options, questions, tool_name, input }]
}

fn permission_summary(tool: &str, input: &Value, req: &Value) -> String {
    let arg = ["command", "file_path", "path", "url", "pattern", "query"]
        .iter()
        .find_map(|k| input.get(*k).and_then(Value::as_str))
        .map(String::from)
        .unwrap_or_else(|| s(req, "description"));
    if arg.is_empty() { tool.to_string() } else { format!("{tool}: {arg}") }
}

fn parse_control_response(v: &Value) -> ClaudeEvent {
    let r = v.get("response").unwrap_or(&Value::Null);
    let ok = r.get("subtype").and_then(Value::as_str) == Some("success");
    let payload = if ok {
        r.get("response").cloned().unwrap_or(Value::Null)
    } else {
        json!({ "error": r.get("error").cloned().unwrap_or(Value::Null) })
    };
    ClaudeEvent::ControlResponse { request_id: s(r, "request_id"), ok, payload }
}

#[cfg(test)]
mod tests {

    #[test]
    fn bridge_state_lines_become_bridge_events() {
        let l = r#"{"type":"system","subtype":"bridge_state","state":"connected","bridge_epoch":1,"session_id":"s"}"#;
        assert_eq!(parse_line(l), vec![ClaudeEvent::Bridge { state: "connected".into() }]);
        let l = r#"{"type":"system","subtype":"bridge_state","state":"ready"}"#;
        assert_eq!(parse_line(l), vec![ClaudeEvent::Bridge { state: "ready".into() }]);
        // senza stato: niente
        assert!(parse_line(r#"{"type":"system","subtype":"bridge_state"}"#).is_empty());
        let json = serde_json::to_value(ClaudeEvent::Bridge { state: "connected".into() }).unwrap();
        assert_eq!(json, serde_json::json!({"kind": "bridge", "state": "connected"}));
    }

    use super::*;

    fn fixture(name: &str) -> Vec<ClaudeEvent> {
        let path = format!("{}/tests/fixtures/stream/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(path).unwrap().lines().flat_map(parse_line).collect()
    }

    fn kinds(evs: &[ClaudeEvent]) -> Vec<&'static str> {
        evs.iter().map(kind_of).collect()
    }

    fn kind_of(e: &ClaudeEvent) -> &'static str {
        match e {
            ClaudeEvent::Init { .. } => "init",
            ClaudeEvent::TextDelta { .. } => "textDelta",
            ClaudeEvent::Thinking { .. } => "thinking",
            ClaudeEvent::ToolStart { .. } => "toolStart",
            ClaudeEvent::ToolEnd { .. } => "toolEnd",
            ClaudeEvent::Ask { .. } => "ask",
            ClaudeEvent::AskCancelled { .. } => "askCancelled",
            ClaudeEvent::TodoDelta { .. } => "todoDelta",
            ClaudeEvent::TurnEnd { .. } => "turnEnd",
            ClaudeEvent::ControlResponse { .. } => "controlResponse",
            ClaudeEvent::RateLimit { .. } => "rateLimit",
            ClaudeEvent::Bridge { .. } => "bridge",
            ClaudeEvent::Task { .. } => "task",
            ClaudeEvent::PermissionMode { .. } => "permissionMode",
            ClaudeEvent::UserEcho { .. } => "userEcho",
            ClaudeEvent::McpRequest { .. } => "mcpRequest",
            ClaudeEvent::Unknown { .. } => "unknown",
        }
    }

    fn asks(evs: &[ClaudeEvent]) -> Vec<&ClaudeEvent> {
        evs.iter().filter(|e| matches!(e, ClaudeEvent::Ask { .. })).collect()
    }

    #[test]
    fn simple_turn_is_init_deltas_turnend() {
        let evs = fixture("simple-turn");
        let k: Vec<_> = kinds(&evs).into_iter().filter(|k| !matches!(*k, "unknown" | "rateLimit")).collect();
        assert_eq!(k, ["init", "textDelta", "turnEnd"]);
        let ClaudeEvent::Init { session_id, model, slash_commands, tools, permission_mode } =
            evs.iter().find(|e| matches!(e, ClaudeEvent::Init { .. })).expect("init")
        else {
            unreachable!()
        };
        assert!(!session_id.is_empty() && model.starts_with("claude-"));
        assert!(!slash_commands.is_empty() && !tools.is_empty());
        assert_eq!(permission_mode, "default");
        let text: String = evs
            .iter()
            .filter_map(|e| if let ClaudeEvent::TextDelta { text, .. } = e { Some(text.as_str()) } else { None })
            .collect();
        assert!(!text.is_empty());
        let ClaudeEvent::TurnEnd { context_used_pct, is_error } = evs.last().unwrap() else { panic!() };
        assert!(!is_error);
        let pct = context_used_pct.expect("simple-turn has iterations and a single model");
        assert!((pct - 3.29).abs() < 0.05, "pct = {pct}"); // (2+27860+5067+4) / 1_000_000
    }

    #[test]
    fn mcp_message_requests_become_mcp_requests() {
        let l = r#"{"type":"control_request","request_id":"m1","request":{"subtype":"mcp_message","server_name":"codeart","message":{"method":"tools/list","jsonrpc":"2.0","id":1}}}"#;
        assert_eq!(
            parse_line(l),
            [ClaudeEvent::McpRequest { request_id: "m1".into(), server: "codeart".into(), message: json!({"method":"tools/list","jsonrpc":"2.0","id":1}) }]
        );
    }

    #[test]
    fn permission_request_fixture_has_permission_ask() {
        let evs = fixture("permission-request");
        let a = asks(&evs);
        assert_eq!(a.len(), 3);
        let ClaudeEvent::Ask { ask_type, prompt, options, tool_name, input, request_id, .. } = a[0] else { panic!() };
        assert_eq!(*ask_type, AskType::Permission);
        assert_eq!(tool_name, "Write");
        assert!(prompt.starts_with("Write: ") && prompt.ends_with("note.txt"), "{prompt}");
        assert!(options.is_empty() && !request_id.is_empty());
        assert!(input.get("file_path").is_some());
        let ClaudeEvent::Ask { prompt, .. } = a[1] else { panic!() };
        assert!(prompt.starts_with("Bash: touch"), "{prompt}");
        // il risultato negato è un tool_result in errore
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::ToolEnd { ok: false, .. })));
        assert_eq!(kinds(&evs).iter().filter(|k| **k == "turnEnd").count(), 3);
    }

    #[test]
    fn question_fixture_has_options_from_first_question() {
        let evs = fixture("ask-user-question");
        let a = asks(&evs);
        assert_eq!(a.len(), 1);
        let ClaudeEvent::Ask { ask_type, prompt, options, tool_name, .. } = a[0] else { panic!() };
        assert_eq!(*ask_type, AskType::Question);
        assert_eq!(tool_name, "AskUserQuestion");
        assert_eq!(prompt, "Which color do you prefer?");
        assert_eq!(options, &["Red", "Blue"]);
    }

    #[test]
    fn question_ask_carries_every_question() {
        // riga scritta a mano (sintetica): due domande, la seconda a scelta multipla
        let l = r#"{"type":"control_request","request_id":"q1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[
            {"question":"Quale database?","header":"DB","options":[{"label":"Postgres","description":"relazionale"},{"label":"SQLite","description":"file"}],"multiSelect":false},
            {"question":"Quali test?","header":"Test","options":[{"label":"Unità","description":""},{"label":"Integrazione","description":""}],"multiSelect":true}]}}}"#
            .replace('\n', "");
        let evs = parse_line(&l);
        let ClaudeEvent::Ask { prompt, options, questions, .. } = &evs[0] else { panic!("{evs:?}") };
        assert_eq!(prompt, "Quale database?");
        assert_eq!(options, &["Postgres", "SQLite"]);
        assert_eq!(questions.len(), 2);
        assert_eq!(questions[1].question, "Quali test?");
        assert_eq!(questions[1].header, "Test");
        assert!(questions[1].multi_select && !questions[0].multi_select);
        assert_eq!(questions[0].options[0], AskOption { label: "Postgres".into(), description: "relazionale".into() });
        let v = serde_json::to_value(&evs[0]).unwrap();
        assert_eq!(v["questions"][1]["multiSelect"], true);
    }

    #[test]
    fn api_errors_and_logged_out_state_are_visible_in_a_live_turn() {
        // righe scritte a mano (sintetiche): messaggio della CLI senza delta, poi un result in errore
        let l = r#"{"type":"assistant","message":{"id":"m-syn","model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"Not logged in · Please run /login"}]},"parent_tool_use_id":null,"uuid":"u1"}"#;
        assert_eq!(parse_line(l), [ClaudeEvent::TextDelta { id: "synthetic:m-syn".into(), text: "Not logged in · Please run /login".into() }]);
        // un messaggio normale del modello resta senza riemissione (il testo arriva dai delta)
        let normal = l.replace("<synthetic>", "claude-haiku-5-5");
        assert!(parse_line(&normal).is_empty());
        let r = r#"{"type":"result","subtype":"success","is_error":true,"result":"API Error: 529 overloaded"}"#;
        assert_eq!(
            parse_line(r),
            [
                ClaudeEvent::Unknown { label: ERROR_LABEL.into(), json: "API Error: 529 overloaded".into() },
                ClaudeEvent::TurnEnd { context_used_pct: None, is_error: true },
            ]
        );
        // testo lungo: tagliato a 4 KB su un confine di carattere
        let long = format!(r#"{{"type":"result","is_error":true,"result":"{}è{}"}}"#, "a".repeat(4095), "b".repeat(10));
        let ClaudeEvent::Unknown { json, .. } = &parse_line(&long)[0] else { panic!() };
        assert_eq!(json, &"a".repeat(4095));
        // senza errore o senza testo: solo la fine del turno
        assert_eq!(parse_line(r#"{"type":"result","is_error":false,"result":"hello"}"#).len(), 1);
        assert_eq!(parse_line(r#"{"type":"result","is_error":true}"#).len(), 1);
    }

    #[test]
    fn plan_fixture_has_plan_ask_with_plan_text() {
        let evs = fixture("plan-mode");
        let plan = evs
            .iter()
            .find_map(|e| match e {
                ClaudeEvent::Ask { ask_type: AskType::Plan, prompt, tool_name, .. } => Some((prompt, tool_name)),
                _ => None,
            })
            .expect("plan ask");
        assert_eq!(plan.1, "ExitPlanMode");
        assert!(plan.0.starts_with("# Plan"), "{}", plan.0);
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::Thinking { .. })));
    }

    #[test]
    fn subagent_tools_carry_parent_id() {
        let evs = fixture("subagent");
        let starts: Vec<_> = evs
            .iter()
            .filter_map(|e| match e {
                ClaudeEvent::ToolStart { name, parent_id, id, .. } => Some((name.as_str(), parent_id.clone(), id.clone())),
                _ => None,
            })
            .collect();
        let agent = starts.iter().find(|s| s.0 == "Agent").expect("Agent tool");
        assert_eq!(agent.1, None);
        let child = starts.iter().find(|s| s.0 == "Read").expect("child tool");
        assert_eq!(child.1.as_deref(), Some(agent.2.as_str()));
        // il testo del subagent arriva dalla riga completa (nessun delta)
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::TextDelta { text, .. } if text == "color = blue")));
        // due result: il secondo non è stato richiesto dall'host
        assert_eq!(kinds(&evs).iter().filter(|k| **k == "turnEnd").count(), 2);
    }

    #[test]
    fn todo_fixture_yields_deltas() {
        let evs = fixture("todo-update");
        let d: Vec<_> = evs
            .iter()
            .filter_map(|e| match e {
                ClaudeEvent::TodoDelta { id, text, status } => Some((id.as_str(), text.as_deref(), status.as_deref())),
                _ => None,
            })
            .collect();
        assert_eq!(
            d,
            [
                ("1", Some("Write intro"), Some("pending")),
                ("2", Some("Write outro"), Some("pending")),
                ("1", None, Some("in_progress")),
                ("1", None, Some("completed")),
            ]
        );
    }

    #[test]
    fn tool_use_edit_fixture_pairs_start_and_end() {
        let evs = fixture("tool-use-edit");
        let names: Vec<_> = evs
            .iter()
            .filter_map(|e| if let ClaudeEvent::ToolStart { name, .. } = e { Some(name.as_str()) } else { None })
            .collect();
        assert_eq!(names, ["Read", "Edit"]);
        let ends = evs.iter().filter(|e| matches!(e, ClaudeEvent::ToolEnd { ok: true, .. })).count();
        assert_eq!(ends, 2);
    }

    #[test]
    fn interrupt_fixture_ends_with_error_turn() {
        let evs = fixture("interrupt");
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::TurnEnd { is_error: true, .. })));
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::ControlResponse { ok: true, .. })));
    }

    #[test]
    fn control_fixture_has_cancel_and_error_response() {
        let evs = fixture("control-misc");
        let cancel = evs.iter().find_map(|e| match e {
            ClaudeEvent::AskCancelled { request_id } => Some(request_id.as_str()),
            _ => None,
        });
        assert_eq!(cancel, Some("8cb99aec-2f6c-4455-8e23-32e3cdc26490"));
        let err = evs
            .iter()
            .find_map(|e| match e {
                ClaudeEvent::ControlResponse { request_id, ok: false, payload } => Some((request_id, payload)),
                _ => None,
            })
            .expect("error response");
        assert_eq!(err.0, "host_req_3");
        assert!(err.1["error"].as_str().unwrap().contains("no_such_thing"));
    }

    #[test]
    fn slash_command_fixture_has_no_ambiguous_context() {
        // /compact produce un result con num_turns 0 e modelUsage vuoto: nessuna percentuale.
        let evs = fixture("slash-command");
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::TurnEnd { context_used_pct: None, .. })));
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::Unknown { label, .. } if label == COMPACT_LABEL)));
    }

    #[test]
    fn model_switch_fixture_parses_responses_and_two_inits() {
        let evs = fixture("model-switch");
        let models: Vec<_> = evs
            .iter()
            .filter_map(|e| if let ClaudeEvent::Init { model, permission_mode, .. } = e { Some((model.as_str(), permission_mode.as_str())) } else { None })
            .collect();
        assert_eq!(models.len(), 2);
        assert_ne!(models[0].0, models[1].0);
        assert_eq!(models[1].1, "acceptEdits");
        assert_eq!(evs.iter().filter(|e| matches!(e, ClaudeEvent::ControlResponse { .. })).count(), 2);
    }

    #[test]
    fn image_input_fixture_parses() {
        let evs = fixture("image-input");
        assert_eq!(kinds(&evs).iter().filter(|k| **k == "turnEnd").count(), 1);
    }

    #[test]
    fn unknown_fixture_keeps_future_line_as_unknown() {
        let evs = fixture("unknown");
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::Unknown { label, .. } if label == "future-thing")));
        assert!(evs.iter().any(|e| matches!(e, ClaudeEvent::TurnEnd { .. })));
    }

    #[test]
    fn garbage_line_is_unknown_not_panic() {
        let evs = parse_line("{not json");
        assert_eq!(evs, [ClaudeEvent::Unknown { label: "invalid-json".into(), json: "{not json".into() }]);
        let evs = parse_line(r#"{"type":"future-thing"}"#);
        assert_eq!(evs, [ClaudeEvent::Unknown { label: "future-thing".into(), json: r#"{"type":"future-thing"}"#.into() }]);
        // JSON valido ma di forma inattesa
        for l in ["42", "null", "[]", r#"{"type":"assistant"}"#, r#"{"type":"user","message":5}"#, r#"{"type":"control_request"}"#, r#"{"type":"result"}"#] {
            let _ = parse_line(l);
        }
        assert!(parse_line("").is_empty() && parse_line("  \n").is_empty());
    }

    #[test]
    fn internal_progress_lines_produce_nothing() {
        for l in [
            r#"{"type":"system","subtype":"una_novita_futura"}"#,
            r#"{"type":"system","subtype":"task_summary","detail":"Leggere due.txt"}"#,
            r#"{"type":"system","subtype":"task_progress","description":"senza id"}"#,
            r#"{"type":"system","subtype":"status","status":"requesting"}"#,
            r#"{"type":"system","subtype":"thinking_tokens","estimated_tokens":50,"estimated_tokens_delta":50}"#,
            r#"{"type":"system","subtype":"hook_started","hook_id":"h","hook_name":"SessionStart:startup"}"#,
            r#"{"type":"system","subtype":"hook_response","hook_id":"h","output":"x"}"#,
            r#"{"type":"system","subtype":"post_turn_summary","status_category":"completed"}"#,
        ] {
            assert!(parse_line(l).is_empty(), "{l}");
        }
        // il cambio di modalità deciso dalla CLI arriva come evento (il motore lo salva)
        assert_eq!(parse_line(r#"{"type":"system","subtype":"status","status":null,"permissionMode":"acceptEdits"}"#), [ClaudeEvent::PermissionMode { mode: "acceptEdits".into() }]);
        // la compattazione resta visibile, con un'etichetta leggibile
        let evs = parse_line(r#"{"type":"system","subtype":"compact_boundary"}"#);
        assert!(matches!(&evs[0], ClaudeEvent::Unknown { label, .. } if label == COMPACT_LABEL));
    }

    #[test]
    fn replayed_user_messages_are_echoes() {
        let l = r#"{"type":"user","message":{"role":"user","content":"Messaggio due"},"parent_tool_use_id":null,"uuid":"u","timestamp":"t","isReplay":true}"#;
        assert_eq!(parse_line(l), [ClaudeEvent::UserEcho { text: "Messaggio due".into() }]);
        let img = r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"guarda"},{"type":"image","source":{}}]},"isReplay":true}"#;
        assert_eq!(parse_line(img), [ClaudeEvent::UserEcho { text: "guarda".into() }]);
        // un risultato di strumento non è mai un'eco, anche se marcato come replay
        let tr = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"a","content":"x"}]},"isReplay":true}"#;
        assert!(matches!(parse_line(tr).as_slice(), [ClaudeEvent::ToolEnd { .. }]));
    }

    #[test]
    fn task_lines_give_the_running_agents() {
        let task = |l: &str| match parse_line(l).as_slice() {
            [ev @ ClaudeEvent::Task { .. }] => ev.clone(),
            evs => panic!("{evs:?}"),
        };
        let started = task(r#"{"type":"system","subtype":"task_started","task_id":"a1","tool_use_id":"toolu_1","description":"Leggere uno.txt","subagent_type":"general-purpose","is_backgrounded":false,"spawn_depth":1,"task_type":"local_agent","prompt":"…","written_at":"2026-12-01T10:09:18.592Z"}"#);
        assert_eq!(started, ClaudeEvent::Task {
            id: "a1".into(), tool_use_id: Some("toolu_1".into()), description: Some("Leggere uno.txt".into()),
            agent_type: Some("general-purpose".into()), activity: None, last_tool: None, tokens: None, tool_uses: None,
            duration_ms: None, status: Some("running".into()), background: Some(false), at: Some("2026-12-01T10:09:18.592Z".into()),
        });
        let progress = task(r#"{"type":"system","subtype":"task_progress","task_id":"a1","tool_use_id":"toolu_1","description":"Running Print contents of uno.txt","subagent_type":"general-purpose","usage":{"total_tokens":39796,"tool_uses":2,"duration_ms":4537},"last_tool_name":"Bash"}"#);
        let ClaudeEvent::Task { description, activity, last_tool, tokens, tool_uses, duration_ms, status, .. } = progress else { unreachable!() };
        assert_eq!((description, activity.as_deref(), last_tool.as_deref()), (None, Some("Running Print contents of uno.txt"), Some("Bash")));
        assert_eq!((tokens, tool_uses, duration_ms, status), (Some(39796), Some(2), Some(4537), None));
        let ClaudeEvent::Task { status, .. } = task(r#"{"type":"system","subtype":"task_updated","task_id":"a1","patch":{"status":"completed","end_time":1}}"#) else { unreachable!() };
        assert_eq!(status.as_deref(), Some("completed"));
        let ClaudeEvent::Task { status, description, .. } = task(r#"{"type":"system","subtype":"task_notification","task_id":"a1","description":"Leggere uno.txt","status":"failed","summary":"x"}"#) else { unreachable!() };
        assert_eq!((status.as_deref(), description.as_deref()), (Some("failed"), Some("Leggere uno.txt")));
        // un agente non locale (es. una shell in background) prende il tipo del task
        let ClaudeEvent::Task { agent_type, .. } = task(r#"{"type":"system","subtype":"task_started","task_id":"b","task_type":"local_bash","description":"npm run dev"}"#) else { unreachable!() };
        assert_eq!(agent_type.as_deref(), Some("local_bash"));
    }

    #[test]
    fn rate_limit_event_gives_the_windows_in_order() {
        let l = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796064600,"rateLimitType":"five_hour",
            "unifiedWindows":{"seven_day_opus":{"utilization":0.5,"resetsAt":3,"status":"allowed"},"seven_day":{"utilization":0.02,"resetsAt":1796436000,"status":"allowed"},
            "five_hour":{"utilization":0.06,"resetsAt":1796064600,"status":"allowed_warning"}}}}"#;
        let evs = parse_line(l);
        let [ClaudeEvent::RateLimit { windows }] = evs.as_slice() else { panic!("{evs:?}") };
        let names: Vec<_> = windows.iter().map(|w| w.name.as_str()).collect();
        assert_eq!(names, ["five_hour", "seven_day", "seven_day_opus"]);
        assert_eq!(windows[0], RateWindow { name: "five_hour".into(), utilization: Some(0.06), resets_at: Some(1796064600), status: "allowed_warning".into() });
        let v = serde_json::to_value(&parse_line(l)[0]).unwrap();
        assert_eq!(v["kind"], "rateLimit");
        assert_eq!(v["windows"][1]["resetsAt"], 1796436000);
        // CLI senza finestre unificate: solo quella che limita, senza percentuale
        let old = parse_line(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":5,"rateLimitType":"seven_day"}}"#);
        assert_eq!(old, [ClaudeEvent::RateLimit { windows: vec![RateWindow { name: "seven_day".into(), utilization: None, resets_at: Some(5), status: "rejected".into() }] }]);
        assert!(parse_line(r#"{"type":"rate_limit_event","rate_limit_info":{}}"#).is_empty());
        assert!(parse_line(r#"{"type":"rate_limit_event"}"#).is_empty());
    }

    #[test]
    fn unhandled_lines_keep_type_and_subtype_label() {
        let evs = parse_line(r#"{"type":"future_thing","subtype":"x"}"#);
        assert!(matches!(&evs[0], ClaudeEvent::Unknown { label, .. } if label == "future_thing/x"));
        let evs = parse_line(r#"{"type":"user","message":{"role":"user","content":"<local-command-stdout>x</local-command-stdout>"}}"#);
        assert!(matches!(&evs[0], ClaudeEvent::Unknown { label, .. } if label == "user"));
    }

    #[test]
    fn tool_result_blocks_array_are_joined_and_errors_flagged() {
        let l = r#"{"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}]},
            {"type":"tool_result","tool_use_id":"t2","is_error":true,"content":"boom"}]},"tool_use_result":"Error: boom"}"#
            .replace('\n', "");
        let evs = parse_line(&l);
        assert_eq!(
            evs,
            [
                ClaudeEvent::ToolEnd { id: "t1".into(), ok: true, result: "a\nb".into() },
                ClaudeEvent::ToolEnd { id: "t2".into(), ok: false, result: "boom".into() },
            ]
        );
    }

    #[test]
    fn one_assistant_line_can_yield_several_events() {
        let l = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"a","name":"Read","input":{}},{"type":"tool_use","id":"b","name":"Bash","input":{"command":"ls"}}]},"parent_tool_use_id":null}"#;
        assert_eq!(kinds(&parse_line(l)), ["toolStart", "toolStart"]);
    }

    #[test]
    fn context_pct_is_none_when_models_disagree_on_window() {
        let l = r#"{"type":"result","is_error":false,"usage":{"iterations":[{"input_tokens":100,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}]},"modelUsage":{"a":{"contextWindow":1000},"b":{"contextWindow":2000}}}"#;
        assert_eq!(parse_line(l), [ClaudeEvent::TurnEnd { context_used_pct: None, is_error: false }]);
        let l = l.replace("2000", "1000");
        assert_eq!(parse_line(&l), [ClaudeEvent::TurnEnd { context_used_pct: Some(10.0), is_error: false }]);
    }

    #[test]
    fn serialized_kind_strings_match_the_typescript_mirror() {
        let all = vec![
            ClaudeEvent::Init { session_id: "s".into(), model: "m".into(), slash_commands: vec![], tools: vec![], permission_mode: "default".into() },
            ClaudeEvent::TextDelta { id: "i".into(), text: "t".into() },
            ClaudeEvent::Thinking { id: "i".into(), text: "t".into() },
            ClaudeEvent::ToolStart { id: "i".into(), name: "n".into(), input: json!({}), parent_id: None },
            ClaudeEvent::ToolEnd { id: "i".into(), ok: true, result: "r".into() },
            ClaudeEvent::Ask { request_id: "r".into(), ask_type: AskType::Plan, prompt: "p".into(), options: vec![], questions: vec![], tool_name: "t".into(), input: json!({}) },
            ClaudeEvent::AskCancelled { request_id: "r".into() },
            ClaudeEvent::TodoDelta { id: "1".into(), text: None, status: Some("pending".into()) },
            ClaudeEvent::TurnEnd { context_used_pct: Some(1.0), is_error: false },
            ClaudeEvent::ControlResponse { request_id: "r".into(), ok: true, payload: json!(null) },
            ClaudeEvent::Unknown { label: "l".into(), json: "{}".into() },
        ];
        let got: Vec<String> = all.iter().map(|e| serde_json::to_value(e).unwrap()["kind"].as_str().unwrap().to_string()).collect();
        assert_eq!(
            got,
            ["init", "textDelta", "thinking", "toolStart", "toolEnd", "ask", "askCancelled", "todoDelta", "turnEnd", "controlResponse", "unknown"]
        );
        // campi in camelCase
        let v = serde_json::to_value(&all[0]).unwrap();
        assert!(v.get("sessionId").is_some() && v.get("permissionMode").is_some() && v.get("slashCommands").is_some());
        let v = serde_json::to_value(&all[5]).unwrap();
        assert_eq!(v["askType"], "plan");
        assert!(v.get("requestId").is_some() && v.get("toolName").is_some());
        assert!(serde_json::to_value(&all[3]).unwrap().get("parentId").is_some());
        assert!(serde_json::to_value(&all[8]).unwrap().get("contextUsedPct").is_some());
    }
}
