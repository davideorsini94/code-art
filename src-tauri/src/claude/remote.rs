//! Remote Control di una conversazione (richiesta `remote_control` della CLI, docs/claude-protocol.md §8.1), come
//! macchina a stati pura per processo: il core sa quale richiesta è sua, cosa dice la CLI e quando il processo
//! finisce; la pagina mostra soltanto lo stato che riceve (`conv:remote`).
use serde::Serialize;
use serde_json::Value;

/// Stato mandato alla pagina. `state`: `connecting`, `connected`, `disconnected`, `disconnecting` oppure `off`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub state: String,
    pub url: Option<String>,
    /// Perché è spento o perché lo spegnimento non è riuscito (testo per l'utente).
    pub error: Option<String>,
}

impl RemoteStatus {
    pub fn off(error: Option<String>) -> Self {
        RemoteStatus { state: "off".into(), url: None, error }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Remote {
    state: String,
    url: Option<String>,
    /// Richiesta in attesa di risposta: id e se accendeva.
    pending: Option<(String, bool)>,
    /// Stato prima dello spegnimento, da rimettere se la CLI lo rifiuta.
    before: Option<String>,
}

impl Remote {
    pub fn status(&self) -> RemoteStatus {
        RemoteStatus { state: self.state.clone(), url: self.url.clone(), error: None }
    }
}

pub enum Input<'a> {
    /// Richiesta appena scritta alla CLI.
    Request { id: String, enabled: bool },
    /// Risposta della CLI a una richiesta dell'host (qualsiasi: conta solo quella in attesa).
    Response { id: &'a str, ok: bool, payload: &'a Value },
    /// `system/bridge_state`.
    Bridge(&'a str),
    /// Il processo è finito: Remote Control finisce con lui.
    Exit,
}

pub const ENDED: &str = "La conversazione si è chiusa: Remote Control è spento. Scrivi di nuovo /remote-control per riaccenderlo.";

/// Serve una richiesta alla CLI? Accendere se è spento; spegnere se è acceso e non si sta già spegnendo.
pub fn wants_request(cur: &Option<Remote>, enabled: bool) -> bool {
    match cur {
        None => enabled,
        Some(r) => !enabled && r.state != "disconnecting",
    }
}

/// Il link della sessione, solo se è una pagina https di claude.ai.
fn claude_url(v: &Value) -> Option<String> {
    let u = v.get("session_url")?.as_str()?;
    let rest = u.strip_prefix("https://claude.ai/")?;
    (!rest.contains(char::is_whitespace) && u.len() <= 2048).then(|| u.to_string())
}

fn bridge_view(s: &str) -> &'static str {
    match s {
        "connected" => "connected",
        "disconnected" | "failed" | "closed" | "error" | "stopped" => "disconnected",
        _ => "connecting",
    }
}

fn error_text(payload: &Value) -> String {
    match payload.get("error") {
        Some(Value::String(s)) if !s.trim().is_empty() => s.chars().take(500).collect(),
        _ => "la CLI ha rifiutato la richiesta".into(),
    }
}

/// Applica un ingresso; restituisce lo stato da mandare alla pagina se è cambiato.
pub fn step(cur: &mut Option<Remote>, input: Input) -> Option<RemoteStatus> {
    match input {
        Input::Request { id, enabled: true } => {
            *cur = Some(Remote { state: "connecting".into(), url: None, pending: Some((id, true)), before: None });
            cur.as_ref().map(Remote::status)
        }
        Input::Request { id, enabled: false } => {
            let r = cur.as_mut()?;
            r.before = Some(std::mem::replace(&mut r.state, "disconnecting".into()));
            r.pending = Some((id, false));
            Some(r.status())
        }
        Input::Response { id, ok, payload } => {
            let r = cur.as_mut()?;
            let (_, enabling) = r.pending.take_if(|(p, _)| p == id)?;
            match (enabling, ok) {
                (true, true) => {
                    r.url = claude_url(payload);
                    Some(r.status())
                }
                (true, false) => {
                    *cur = None;
                    Some(RemoteStatus::off(Some(error_text(payload))))
                }
                (false, true) => {
                    *cur = None;
                    Some(RemoteStatus::off(None))
                }
                (false, false) => {
                    r.state = r.before.take().unwrap_or_else(|| "connected".into());
                    let mut s = r.status();
                    s.error = Some(error_text(payload));
                    Some(s)
                }
            }
        }
        Input::Bridge(state) => {
            let view = bridge_view(state);
            match cur {
                // la CLI dice che è acceso: vale quello, anche se qui risultava spento
                None if view != "disconnected" => {
                    *cur = Some(Remote { state: view.into(), url: None, pending: None, before: None });
                    cur.as_ref().map(Remote::status)
                }
                None => None,
                Some(r) if r.state == "disconnecting" || r.state == view => None,
                Some(r) => {
                    r.state = view.into();
                    Some(r.status())
                }
            }
        }
        Input::Exit => cur.take().map(|_| RemoteStatus::off(Some(ENDED.into()))),
    }
}

#[cfg(test)]
mod tests;
