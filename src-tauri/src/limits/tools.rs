//! Strumenti `usage_*` del server MCP `codeart` e l'host che li affianca a quelli del browser.

use crate::browser::host::{BrowserHost, ToolContent, ToolCtx};
use crate::limits::controller::Limits;
use crate::limits::usage::{local_hm, Window};
use serde_json::Value;
use std::sync::Arc;

/// Tutti gli strumenti del server `codeart`: `browser_*` al browser interno, `usage_*` alle soglie dei limiti.
pub struct AppTools {
    pub browser: Arc<dyn BrowserHost>,
    pub limits: Arc<Limits>,
}

fn pct_arg(args: &Value, key: &str) -> Result<Option<u8>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().filter(|n| (1..=100).contains(n)).map(|n| Some(n as u8)).ok_or_else(|| format!("«{key}» va da 1 a 100")),
    }
}

fn window_line(name: &str, w: &Option<Window>) -> String {
    match w {
        Some(w) => {
            let label = if w.label.is_empty() || w.label == "session" { String::new() } else { format!(" ({})", w.label) };
            let reset = w.resets_at.map(|t| format!(", si azzera alle {}", local_hm(t))).unwrap_or_default();
            format!("{name}{label}: {:.0}%{reset}", w.pct)
        }
        None => format!("{name}: non disponibile"),
    }
}

impl AppTools {
    fn usage_limits(&self, ctx: &ToolCtx, now: i64) -> String {
        let mut lines = Vec::new();
        match self.limits.usage(60) {
            Some(u) => {
                lines.push(window_line("Limite di 5 ore", &u.five_hour));
                lines.push(window_line("Limite settimanale", &u.weekly));
                let age = (now - u.at).max(0);
                lines.push(if age < 60 { "Dato aggiornato adesso.".into() } else { format!("Dato di {} min fa.", age / 60) });
            }
            None => lines.push("Dati sui limiti non disponibili al momento.".into()),
        }
        lines.push(match self.limits.rule(&ctx.session_id) {
            None => "Questa conversazione non ha nessuna regola (usa usage_rule_set se l'utente indica fin dove lavorare).".into(),
            Some(r) => {
                let mut parts = Vec::new();
                if let Some(p) = r.five_hour_pct {
                    parts.push(format!("{p}% del limite di 5 ore"));
                }
                if let Some(p) = r.weekly_pct {
                    parts.push(format!("{p}% del limite settimanale"));
                }
                let resume = if r.auto_resume { "riprende da sola quando il limite si azzera" } else { "aspetta che l'utente dica di riprendere" };
                let state = if let Some(w) = &r.paused_window {
                    let until = r.paused_until.map(|t| format!(" fino alle {}", local_hm(t))).unwrap_or_default();
                    format!("in pausa per il limite {}{until}", if w == "weekly" { "settimanale" } else { "di 5 ore" })
                } else if r.suspended_five_until.is_some() || r.suspended_weekly_until.is_some() {
                    "sospesa dall'utente fino all'azzeramento".into()
                } else {
                    "attiva".into()
                };
                format!("Regola di questa conversazione: lavorare fino al {}; {resume}. Stato: {state}.", parts.join(" e al "))
            }
        });
        lines.join("\n")
    }
}

impl BrowserHost for AppTools {
    fn call(&self, ctx: &ToolCtx, tool: &str, args: &Value) -> Result<Vec<ToolContent>, String> {
        let text = |t: String| Ok(vec![ToolContent::Text(t)]);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        match tool {
            "usage_limits" => text(self.usage_limits(ctx, self.limits.now().unwrap_or(now))),
            "usage_rule_set" => {
                let five = pct_arg(args, "five_hour_pct")?;
                let weekly = pct_arg(args, "weekly_pct")?;
                let auto = args.get("auto_resume").and_then(Value::as_bool).unwrap_or(false);
                text(self.limits.set_rule(&ctx.session_id, five, weekly, auto)?)
            }
            "usage_rule_clear" => {
                self.limits.clear_rule(&ctx.session_id);
                text("Regola tolta: questa conversazione non ha più limiti d'uso da rispettare.".into())
            }
            _ => self.browser.call(ctx, tool, args),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::host::{BrowserHost, ToolContent, ToolCtx};
    use crate::limits::controller::Limits;
    use crate::limits::usage::{Usage, Window};
    use crate::store::Store;
    use serde_json::{json, Value};
    use std::sync::Arc;

    struct NoPages;
    impl BrowserHost for NoPages {
        fn call(&self, _c: &ToolCtx, tool: &str, _a: &Value) -> Result<Vec<ToolContent>, String> {
            Ok(vec![ToolContent::Text(format!("browser {tool}"))])
        }
    }

    const NOW: i64 = 1_000_000;

    fn tools() -> (tempfile::TempDir, AppTools, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        store.insert_owned_conversation("p1", "s1", "/Users/dev/x", None, "default").unwrap();
        let reading = Usage {
            five_hour: Some(Window { pct: 27.0, resets_at: Some(NOW + 3_000), label: "session".into() }),
            weekly: Some(Window { pct: 88.0, resets_at: Some(NOW + 50_000), label: "all models".into() }),
            at: NOW - 120,
        };
        let limits = Limits::new(store.clone(), Box::new(move || Some(reading.clone())), Box::new(|| NOW));
        (dir, AppTools { browser: Arc::new(NoPages), limits }, store)
    }

    fn ctx() -> ToolCtx {
        ToolCtx { project_id: "p1".into(), session_id: "s1".into() }
    }

    fn text(r: Vec<ToolContent>) -> String {
        r.into_iter().map(|c| if let ToolContent::Text(t) = c { t } else { String::new() }).collect()
    }

    #[test]
    fn browser_tools_still_go_to_the_browser() {
        let (_d, t, _) = tools();
        assert_eq!(text(t.call(&ctx(), "browser_tabs", &json!({})).unwrap()), "browser browser_tabs");
    }

    #[test]
    fn usage_limits_reports_percentages_resets_age_and_the_rule() {
        let (_d, t, _) = tools();
        let out = text(t.call(&ctx(), "usage_limits", &json!({})).unwrap());
        for want in ["27%", "88%", "all models", "si azzera", "2 min fa", "nessuna regola"] {
            assert!(out.contains(want), "{want} in {out}");
        }
        t.call(&ctx(), "usage_rule_set", &json!({"weekly_pct": 95, "auto_resume": true})).unwrap();
        let out = text(t.call(&ctx(), "usage_limits", &json!({})).unwrap());
        assert!(out.contains("95%") && out.contains("riprende da sola"), "{out}");
    }

    #[test]
    fn usage_rule_set_needs_a_threshold_and_clear_removes_it() {
        let (_d, t, store) = tools();
        assert!(t.call(&ctx(), "usage_rule_set", &json!({"auto_resume": false})).unwrap_err().contains("almeno una soglia"));
        assert!(t.call(&ctx(), "usage_rule_set", &json!({"weekly_pct": "ottanta"})).is_err());
        let ok = text(t.call(&ctx(), "usage_rule_set", &json!({"five_hour_pct": 60, "auto_resume": false})).unwrap());
        assert!(ok.contains("60%"), "{ok}");
        assert!(store.usage_rule_get("s1").unwrap().is_some());
        t.call(&ctx(), "usage_rule_clear", &json!({})).unwrap();
        assert!(store.usage_rule_get("s1").unwrap().is_none());
    }
}
