//! Elenco dei modelli della CLI (quello di `/model`) senza aprire una conversazione: un `claude -p` che riceve solo
//! `initialize` ed esce alla chiusura dello stdin. Nessun messaggio al modello, quindi nessun consumo.
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

pub const MODELS_TIMEOUT: Duration = Duration::from_secs(20);

const REQUEST_ID: &str = "codeart-models";

/// Impostazioni dell'utente valide (possono limitare i modelli), ma niente hook, server MCP, strumenti o sessione salvata.
const MODELS_ARGS: &[&str] = &[
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--tools",
    "",
    "--settings",
    r#"{"disableAllHooks":true}"#,
];

/// `models` della risposta riuscita alla nostra richiesta; `None` se manca o è vuoto.
fn models_of(stdout: &str) -> Option<serde_json::Value> {
    stdout.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()).find_map(|mut v| {
        let r = &mut v["response"];
        let ours = r["request_id"] == REQUEST_ID && r["subtype"] == "success";
        let models = r["response"]["models"].take();
        (ours && models.as_array().is_some_and(|m| !m.is_empty())).then_some(models)
    })
}

/// Chiede i modelli alla CLI, dalla cartella `cwd`.
pub fn fetch_models(claude: &Path, env: &HashMap<String, String>, cwd: &Path, timeout: Duration) -> Option<serde_json::Value> {
    let mut cmd = Command::new(claude);
    cmd.args(MODELS_ARGS).current_dir(cwd).env_clear().envs(env);
    let req = serde_json::json!({"type": "control_request", "request_id": REQUEST_ID, "request": {"subtype": "initialize", "hooks": null}});
    models_of(&super::locate::run_capture(cmd, timeout, Some(format!("{req}\n").into_bytes()))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const OK: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"codeart-models","response":{"commands":[],"models":[{"value":"opus","displayName":"Opus 5.6"}]}}}"#;

    #[test]
    fn the_models_come_from_our_successful_response_only() {
        let out = format!("rumore\n{{\"type\":\"system\",\"subtype\":\"init\"}}\n{OK}\n");
        assert_eq!(models_of(&out).unwrap()[0]["displayName"], "Opus 5.6");
        assert!(models_of(&OK.replace("codeart-models", "altra")).is_none());
        assert!(models_of(&OK.replace("success", "error")).is_none());
        assert!(models_of(r#"{"type":"control_response","response":{"subtype":"success","request_id":"codeart-models","response":{"models":[]}}}"#).is_none());
        assert!(models_of("").is_none());
    }

    #[test]
    fn the_cli_receives_only_initialize_and_its_list_is_returned() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("claude");
        std::fs::write(&p, format!("#!/bin/sh\ncat > \"$OUT/stdin\"\nprintf '%s\\n' \"$@\" > \"$OUT/args\"\necho '{OK}'\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env = [("PATH".to_string(), "/usr/bin:/bin".to_string()), ("OUT".to_string(), d.path().to_string_lossy().into_owned())].into();

        let models = fetch_models(&p, &env, d.path(), Duration::from_secs(5)).unwrap();
        assert_eq!(models[0]["value"], "opus");
        let stdin = std::fs::read_to_string(d.path().join("stdin")).unwrap();
        assert_eq!(stdin.lines().count(), 1);
        assert!(stdin.contains("\"initialize\""), "{stdin}");
        let args = std::fs::read_to_string(d.path().join("args")).unwrap();
        for a in ["--no-session-persistence", "--strict-mcp-config", r#"{"disableAllHooks":true}"#] {
            assert!(args.lines().any(|l| l == a), "{a} in {args}");
        }
    }
}
