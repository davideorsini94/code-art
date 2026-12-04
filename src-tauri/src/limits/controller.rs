//! Controllore delle soglie: tiene l'ultima lettura dei limiti, valuta le regole salvate e ne esegue le azioni
//! (interrompere, avvisare Claude, mettere in pausa, riprendere).

use crate::limits::rules::{decide, user_override, Action, Limit};
use crate::limits::usage::{local_hm, Usage, UsageCache};
use crate::store::{Store, UsageRule};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};

/// Ogni quanto si rilegge `/usage` mentre lavora una conversazione con una regola (secondi).
pub const POLL_EVERY: i64 = 180;
/// Ogni quanto si controllano riprese e sospensioni scadute (secondi).
pub const TICK_EVERY: u64 = 30;

/// Ciò che il controllore chiede alle conversazioni (in produzione l'`Engine`).
pub trait ConvOps: Send + Sync {
    fn working(&self, sid: &str) -> bool;
    fn interrupt(&self, sid: &str) -> Result<(), String>;
    /// Messaggio di Code Art a Claude (testo che inizia con `[Code Art]`): non conta come messaggio dell'utente.
    fn send_app_message(&self, sid: &str, text: &str) -> Result<(), String>;
    /// Evento alla pagina della finestra del progetto della conversazione.
    fn emit(&self, sid: &str, event: &str, payload: Value);
}

pub struct Limits {
    store: Store,
    cache: UsageCache,
    ops: OnceLock<Arc<dyn ConvOps>>,
    fetch: Box<dyn Fn() -> Option<Usage> + Send + Sync>,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
    /// Una valutazione alla volta: le regole si leggono e si salvano senza intrecci.
    serial: Mutex<()>,
    last_poll: Mutex<i64>,
}

impl Limits {
    pub fn new(store: Store, fetch: Box<dyn Fn() -> Option<Usage> + Send + Sync>, now: Box<dyn Fn() -> i64 + Send + Sync>) -> Arc<Limits> {
        Arc::new(Limits { store, cache: UsageCache::default(), ops: OnceLock::new(), fetch, now, serial: Mutex::new(()), last_poll: Mutex::new(0) })
    }

    pub fn set_ops(&self, ops: Arc<dyn ConvOps>) {
        let _ = self.ops.set(ops);
    }

    /// Le azioni girano già in modo sincrono (chi chiama dagli eventi dell'engine lo fa su un thread proprio):
    /// niente da aspettare.
    #[cfg(test)]
    pub fn flush(&self) {}

    fn ops(&self) -> Option<&Arc<dyn ConvOps>> {
        self.ops.get()
    }

    /// Ultima lettura, riletta con `/usage` se più vecchia di `max_age` secondi.
    pub fn usage(&self, max_age: i64) -> Option<Usage> {
        let now = (self.now)();
        if self.cache.get().is_none_or(|u| now - u.at > max_age)
            && let Some(u) = (self.fetch)()
        {
            self.cache.put(u);
        }
        self.cache.get()
    }

    /// Ultima lettura nota, senza interrogare la CLI (per la pagina all'apertura di una conversazione).
    pub fn cached(&self) -> Option<Usage> {
        self.cache.get()
    }

    /// Ora del controllore (iniettata nei test).
    pub fn now(&self) -> Option<i64> {
        Some((self.now)())
    }

    pub fn rule(&self, sid: &str) -> Option<UsageRule> {
        self.store.usage_rule_get(sid).ok().flatten()
    }

    fn emit_state(&self, sid: &str) {
        if let Some(ops) = self.ops() {
            ops.emit(sid, "limits:state", json!({ "sessionId": sid, "rule": self.rule(sid), "usage": self.cache.get() }));
        }
    }

    fn notice(&self, sid: &str, text: &str) {
        if let Some(ops) = self.ops() {
            ops.emit(sid, "limits:notice", json!({ "sessionId": sid, "text": text }));
        }
    }

    /// Valuta la regola di `sid` (se c'è) ed esegue le azioni; `working` = sta lavorando (se noto a chi chiama).
    fn evaluate(&self, sid: &str, working: Option<bool>) {
        let _one = self.serial.lock().unwrap_or_else(|e| e.into_inner());
        let Some(rule) = self.rule(sid) else { return };
        let working = working.unwrap_or_else(|| self.ops().is_some_and(|o| o.working(sid)));
        let usage = self.cache.get();
        let (next, actions) = decide(&rule, usage.as_ref(), working, (self.now)());
        if next != rule {
            let _ = self.store.usage_rule_set(&next);
        }
        for a in &actions {
            self.run(sid, a, usage.as_ref());
        }
        if next != rule || !actions.is_empty() {
            self.emit_state(sid);
        }
    }

    fn run(&self, sid: &str, action: &Action, usage: Option<&Usage>) {
        let Some(ops) = self.ops() else { return };
        match action {
            Action::Warn { limit, pct, threshold, resets_at } => {
                let when = resets_at.map(|t| format!(" Si azzera alle {}.", local_hm(t))).unwrap_or_default();
                let text = format!(
                    "[Code Art] {} al {pct:.0}% (soglia {threshold}%): chiudi il lavoro in corso — completa la modifica, verifica e fermati.{when}",
                    capitalize(limit.name())
                );
                self.notice(sid, &text);
                let _ = ops.send_app_message(sid, &text);
            }
            Action::Interrupt => {
                let _ = ops.interrupt(sid);
            }
            Action::Pause { limit, until } => {
                let pct = usage.and_then(|u| reading_pct(u, *limit)).map(|p| format!(" al {p:.0}%")).unwrap_or_default();
                let auto = self.rule(sid).is_some_and(|r| r.auto_resume);
                let then = match (until, auto) {
                    (Some(t), true) => format!(" Riprende da sola alle {}.", local_hm(*t)),
                    (_, true) => " Riprende da sola quando il limite si azzera.".to_string(),
                    _ => " Scrivi per riprendere.".to_string(),
                };
                self.notice(sid, &format!("In pausa{pct} del {}.{then}", limit.name()));
            }
            Action::Resume { limit } => {
                let text = format!("[Code Art] Il {} si è azzerato: riprendi il lavoro da dove ti eri fermato.", limit.name());
                self.notice(sid, &text);
                let _ = ops.send_app_message(sid, &text);
            }
        }
    }

    /// Nuova lettura dei limiti (da `/usage` o da un `rate_limit_event`): vale per tutte le regole.
    pub fn on_usage(&self, u: Usage) {
        self.cache.put(u);
        for r in self.store.usage_rule_list().unwrap_or_default() {
            self.evaluate(&r.session_id, None);
        }
    }

    pub fn on_turn_start(&self, sid: &str) {
        self.evaluate(sid, Some(true));
    }

    pub fn on_turn_end(&self, sid: &str) {
        self.evaluate(sid, Some(false));
    }

    /// L'utente scrive (o preme «Riprendi ora»): oltre la soglia o in pausa vuol dire andare oltre.
    pub fn on_user_send(&self, sid: &str) {
        let _one = self.serial.lock().unwrap_or_else(|e| e.into_inner());
        let Some(rule) = self.rule(sid) else { return };
        let next = user_override(&rule, self.cache.get().as_ref(), (self.now)());
        if next != rule {
            let _ = self.store.usage_rule_set(&next);
            drop(_one);
            self.emit_state(sid);
        }
    }

    /// Registra la regola detta dall'utente (strumento `usage_rule_set`); restituisce la conferma per Claude.
    pub fn set_rule(&self, sid: &str, five_hour_pct: Option<u8>, weekly_pct: Option<u8>, auto_resume: bool) -> Result<String, String> {
        let valid = |p: Option<u8>| p.is_none_or(|p| (1..=100).contains(&p));
        if five_hour_pct.is_none() && weekly_pct.is_none() {
            return Err("indica almeno una soglia: five_hour_pct o weekly_pct (1–100)".into());
        }
        if !valid(five_hour_pct) || !valid(weekly_pct) {
            return Err("le soglie vanno da 1 a 100".into());
        }
        let usage = self.usage(60);
        let over: Vec<String> = [(Limit::FiveHour, five_hour_pct), (Limit::Weekly, weekly_pct)]
            .iter()
            .filter_map(|(l, t)| {
                let p = usage.as_ref().and_then(|u| reading_pct(u, *l))?;
                (p >= f64::from((*t)?)).then(|| format!("il {} è già al {p:.0}%", l.name()))
            })
            .collect();
        let rule = UsageRule { session_id: sid.to_string(), five_hour_pct, weekly_pct, auto_resume, pause_at_turn_end: !over.is_empty(), ..Default::default() };
        self.store.usage_rule_set(&rule).map_err(|e| e.to_string())?;
        self.emit_state(sid);
        let mut parts = Vec::new();
        if let Some(p) = five_hour_pct {
            parts.push(format!("{p}% del limite di 5 ore"));
        }
        if let Some(p) = weekly_pct {
            parts.push(format!("{p}% del limite settimanale"));
        }
        let mut reply = format!("Regola registrata: lavoro fino al {}.", parts.join(" e al "));
        reply.push_str(if auto_resume {
            " Quando il limite si azzera, Code Art mi dice di riprendere da solo."
        } else {
            " Quando il limite si azzera aspetto che l'utente mi dica di riprendere."
        });
        if !over.is_empty() {
            reply.push_str(&format!(" Attenzione: {}: Code Art mi mette in pausa alla fine di questo turno.", over.join(" e ")));
        }
        Ok(reply)
    }

    pub fn clear_rule(&self, sid: &str) {
        let _ = self.store.usage_rule_delete(sid);
        self.emit_state(sid);
    }

    /// Riprese e sospensioni scadute (anche dopo un riavvio dell'app), e rilettura periodica di `/usage` mentre lavora
    /// una conversazione con una regola.
    pub fn tick(&self) {
        let rules = self.store.usage_rule_list().unwrap_or_default();
        let now = (self.now)();
        // si legge mentre lavora una conversazione con regola, o se una pausa non sa quando finisce
        let busy = rules
            .iter()
            .any(|r| (r.paused_window.is_some() && r.paused_until.is_none()) || self.ops().is_some_and(|o| o.working(&r.session_id)));
        let due = {
            let mut last = self.last_poll.lock().unwrap_or_else(|e| e.into_inner());
            let due = busy && now - *last >= POLL_EVERY;
            if due {
                *last = now;
            }
            due
        };
        if due && let Some(u) = (self.fetch)() {
            return self.on_usage(u);
        }
        for r in rules {
            self.evaluate(&r.session_id, None);
        }
    }

    /// Il controllo periodico, su un thread proprio.
    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(TICK_EVERY));
            me.tick();
        });
    }
}

fn reading_pct(u: &Usage, l: Limit) -> Option<f64> {
    match l {
        Limit::FiveHour => u.five_hour.as_ref().map(|w| w.pct),
        Limit::Weekly => u.weekly.as_ref().map(|w| w.pct),
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::limits::usage::{Usage, Window};
    use crate::store::Store;
    use serde_json::Value;
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct Fake {
        working: AtomicBool,
        log: Mutex<Vec<String>>,
    }
    impl ConvOps for Fake {
        fn working(&self, _sid: &str) -> bool {
            self.working.load(Ordering::SeqCst)
        }
        fn interrupt(&self, sid: &str) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("interrupt {sid}"));
            Ok(())
        }
        fn send_app_message(&self, sid: &str, text: &str) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("send {sid}: {text}"));
            Ok(())
        }
        fn emit(&self, sid: &str, event: &str, _payload: Value) {
            self.log.lock().unwrap().push(format!("emit {sid} {event}"));
        }
    }

    struct Env {
        _dir: tempfile::TempDir,
        store: Store,
        fake: Arc<Fake>,
        clock: Arc<AtomicI64>,
        limits: Arc<Limits>,
    }

    const T0: i64 = 1_000_000;
    const RESET: i64 = T0 + 3_600;

    fn env() -> Env {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        store.insert_owned_conversation("p1", "s1", "/Users/dev/x", None, "default").unwrap();
        let fake = Arc::new(Fake::default());
        let clock = Arc::new(AtomicI64::new(T0));
        let c = clock.clone();
        let limits = Limits::new(store.clone(), Box::new(|| None), Box::new(move || c.load(Ordering::SeqCst)));
        limits.set_ops(fake.clone());
        Env { _dir: dir, store, fake, clock, limits }
    }

    fn weekly(pct: f64, at: i64) -> Usage {
        Usage { five_hour: None, weekly: Some(Window { pct, resets_at: Some(RESET), label: "all models".into() }), at }
    }

    fn log(e: &Env) -> Vec<String> {
        e.limits.flush();
        std::mem::take(&mut *e.fake.log.lock().unwrap())
    }

    #[test]
    fn a_rule_is_registered_and_confirmed_in_words() {
        let e = env();
        let reply = e.limits.set_rule("s1", None, Some(80), true).unwrap();
        assert!(reply.contains("80%") && reply.contains("settimanale") && reply.contains("riprend"), "{reply}");
        assert_eq!(e.store.usage_rule_get("s1").unwrap().unwrap().weekly_pct, Some(80));
        assert!(e.limits.set_rule("s1", None, None, false).is_err(), "almeno una soglia");
        assert!(e.limits.set_rule("s1", Some(0), None, false).is_err());
        assert!(e.limits.set_rule("s1", Some(101), None, false).is_err());
        assert!(log(&e).iter().any(|l| l == "emit s1 limits:state"));
    }

    #[test]
    fn near_the_threshold_claude_gets_one_warning_from_code_art() {
        let e = env();
        e.limits.set_rule("s1", None, Some(80), false).unwrap();
        log(&e);
        e.fake.working.store(true, Ordering::SeqCst);
        e.limits.on_usage(weekly(76.0, T0));
        e.limits.on_usage(weekly(77.0, T0 + 1));
        let sent: Vec<String> = log(&e).into_iter().filter(|l| l.starts_with("send")).collect();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert!(sent[0].contains("[Code Art]") && sent[0].contains("76%") && sent[0].contains("80%"), "{}", sent[0]);
    }

    #[test]
    fn at_the_threshold_the_turn_is_interrupted_and_the_pause_is_saved() {
        let e = env();
        e.limits.set_rule("s1", None, Some(80), false).unwrap();
        log(&e);
        e.fake.working.store(true, Ordering::SeqCst);
        e.limits.on_usage(weekly(81.0, T0));
        let l = log(&e);
        assert!(l.contains(&"interrupt s1".to_string()), "{l:?}");
        assert!(l.contains(&"emit s1 limits:state".to_string()) && l.contains(&"emit s1 limits:notice".to_string()), "{l:?}");
        let r = e.store.usage_rule_get("s1").unwrap().unwrap();
        assert_eq!((r.paused_window.as_deref(), r.paused_until), (Some("weekly"), Some(RESET)));
        // un turno che riparte da solo mentre è in pausa si interrompe
        e.limits.on_turn_start("s1");
        assert!(log(&e).contains(&"interrupt s1".to_string()));
    }

    #[test]
    fn with_auto_resume_claude_is_told_to_continue_after_the_reset_even_after_a_restart() {
        let e = env();
        e.limits.set_rule("s1", None, Some(80), true).unwrap();
        e.limits.on_usage(weekly(85.0, T0));
        log(&e);
        // l'app si riavvia: un controllore nuovo sullo stesso database
        let c = e.clock.clone();
        let again = Limits::new(e.store.clone(), Box::new(|| None), Box::new(move || c.load(Ordering::SeqCst)));
        again.set_ops(e.fake.clone());
        e.clock.store(RESET + 61, Ordering::SeqCst);
        again.tick();
        again.flush();
        let sent: Vec<String> = e.fake.log.lock().unwrap().iter().filter(|l| l.starts_with("send")).cloned().collect();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert!(sent[0].contains("riprendi"), "{}", sent[0]);
        assert_eq!(e.store.usage_rule_get("s1").unwrap().unwrap().paused_window, None);
        again.tick();
        again.flush();
        assert_eq!(e.fake.log.lock().unwrap().iter().filter(|l| l.starts_with("send")).count(), 1, "una volta sola");
    }

    #[test]
    fn writing_to_a_paused_conversation_suspends_the_rule_until_the_reset() {
        let e = env();
        e.limits.set_rule("s1", None, Some(80), false).unwrap();
        e.limits.on_usage(weekly(85.0, T0));
        log(&e);
        e.limits.on_user_send("s1");
        let r = e.store.usage_rule_get("s1").unwrap().unwrap();
        assert_eq!((r.paused_window, r.suspended_weekly_until), (None, Some(RESET)));
        e.fake.working.store(true, Ordering::SeqCst);
        e.limits.on_usage(weekly(90.0, T0 + 10));
        assert!(!log(&e).contains(&"interrupt s1".to_string()), "sospesa: niente interruzione");
    }

    #[test]
    fn a_rule_given_over_the_threshold_waits_for_the_end_of_the_turn() {
        let e = env();
        e.limits.on_usage(weekly(85.0, T0));
        e.fake.working.store(true, Ordering::SeqCst);
        let reply = e.limits.set_rule("s1", None, Some(80), false).unwrap();
        assert!(reply.contains("già"), "{reply}");
        assert!(!log(&e).contains(&"interrupt s1".to_string()));
        e.fake.working.store(false, Ordering::SeqCst);
        e.limits.on_turn_end("s1");
        log(&e);
        assert_eq!(e.store.usage_rule_get("s1").unwrap().unwrap().paused_window.as_deref(), Some("weekly"));
    }

    #[test]
    fn clearing_the_rule_ends_any_pause() {
        let e = env();
        e.limits.set_rule("s1", None, Some(80), false).unwrap();
        e.limits.on_usage(weekly(85.0, T0));
        e.limits.clear_rule("s1");
        log(&e);
        assert_eq!(e.store.usage_rule_get("s1").unwrap(), None);
        e.fake.working.store(true, Ordering::SeqCst);
        e.limits.on_turn_start("s1");
        assert!(log(&e).is_empty());
    }

    #[test]
    fn a_pause_without_a_reset_time_keeps_reading_the_limits_even_when_nothing_works() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        store.insert_owned_conversation("p1", "s1", "/Users/dev/x", None, "default").unwrap();
        let polls = Arc::new(AtomicI64::new(0));
        let p = polls.clone();
        let clock = Arc::new(AtomicI64::new(T0));
        let c = clock.clone();
        let limits = Limits::new(
            store.clone(),
            Box::new(move || {
                p.fetch_add(1, Ordering::SeqCst);
                None
            }),
            Box::new(move || c.load(Ordering::SeqCst)),
        );
        limits.set_ops(Arc::new(Fake::default()));
        let rule = UsageRule { session_id: "s1".into(), weekly_pct: Some(80), auto_resume: true, paused_window: Some("weekly".into()), ..Default::default() };
        store.usage_rule_set(&rule).unwrap();
        clock.store(T0 + POLL_EVERY, Ordering::SeqCst);
        limits.tick();
        assert_eq!(polls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn the_page_reads_the_last_known_limits_without_starting_the_cli() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        let polls = Arc::new(AtomicI64::new(0));
        let p = polls.clone();
        let limits = Limits::new(
            store,
            Box::new(move || {
                p.fetch_add(1, Ordering::SeqCst);
                None
            }),
            Box::new(|| T0),
        );
        assert!(limits.cached().is_none());
        limits.on_usage(weekly(40.0, T0));
        assert_eq!(limits.cached().map(|u| u.at), Some(T0));
        assert_eq!(polls.load(Ordering::SeqCst), 0);
    }

}
