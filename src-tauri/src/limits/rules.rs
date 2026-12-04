//! Decisioni sulle regole dei limiti d'uso: funzione pura, il controllore esegue le azioni.

use crate::limits::usage::{Usage, Window};
use crate::store::UsageRule;

/// Margine dopo l'azzeramento prima di riprendere (secondi).
pub const RESUME_DELAY: i64 = 60;
/// Punti percentuali prima della soglia in cui Claude riceve l'avviso.
pub const WARN_MARGIN: f64 = 5.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Limit {
    FiveHour,
    Weekly,
}

impl Limit {
    pub fn key(self) -> &'static str {
        match self {
            Limit::FiveHour => "five_hour",
            Limit::Weekly => "weekly",
        }
    }
    pub fn from_key(k: &str) -> Option<Limit> {
        match k {
            "five_hour" => Some(Limit::FiveHour),
            "weekly" => Some(Limit::Weekly),
            _ => None,
        }
    }
    /// Come lo si dice all'utente e a Claude.
    pub fn name(self) -> &'static str {
        match self {
            Limit::FiveHour => "limite di 5 ore",
            Limit::Weekly => "limite settimanale",
        }
    }
    fn threshold(self, r: &UsageRule) -> Option<u8> {
        match self {
            Limit::FiveHour => r.five_hour_pct,
            Limit::Weekly => r.weekly_pct,
        }
    }
    fn suspended(self, r: &mut UsageRule) -> &mut Option<i64> {
        match self {
            Limit::FiveHour => &mut r.suspended_five_until,
            Limit::Weekly => &mut r.suspended_weekly_until,
        }
    }
    fn warned(self, r: &mut UsageRule) -> &mut Option<i64> {
        match self {
            Limit::FiveHour => &mut r.warned_five_reset,
            Limit::Weekly => &mut r.warned_weekly_reset,
        }
    }
    fn reading(self, u: &Usage) -> Option<&Window> {
        match self {
            Limit::FiveHour => u.five_hour.as_ref(),
            Limit::Weekly => u.weekly.as_ref(),
        }
    }
}

const LIMITS: [Limit; 2] = [Limit::FiveHour, Limit::Weekly];

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Avviso a Claude: vicino alla soglia, chiudi il lavoro.
    Warn { limit: Limit, pct: f64, threshold: u8, resets_at: Option<i64> },
    /// Interrompere il turno in corso.
    Interrupt,
    /// La conversazione entra in pausa fino all'azzeramento del limite.
    Pause { limit: Limit, until: Option<i64> },
    /// Ripresa automatica: dire a Claude di continuare.
    Resume { limit: Limit },
}

/// Una lettura vale solo se la sua finestra non è già finita (dopo l'azzeramento un dato vecchio non conta).
fn fresh(w: &Window, now: i64) -> bool {
    w.resets_at.is_none_or(|t| t > now)
}

/// Cosa fare per la regola `rule` con l'ultima lettura dei limiti; `working` = la conversazione sta lavorando.
/// Restituisce la regola aggiornata (da salvare) e le azioni da eseguire, in ordine.
pub fn decide(rule: &UsageRule, usage: Option<&Usage>, working: bool, now: i64) -> (UsageRule, Vec<Action>) {
    let mut r = rule.clone();
    // le sospensioni decise dall'utente finiscono quando il loro limite si azzera
    for l in LIMITS {
        if l.suspended(&mut r).is_some_and(|t| now >= t) {
            *l.suspended(&mut r) = None;
        }
    }
    if let Some(window) = r.paused_window.clone() {
        let limit = Limit::from_key(&window).unwrap_or(Limit::Weekly);
        // pausa senza ora di azzeramento (non letta): la prende da una lettura successiva, o vede che il limite si
        // è azzerato (la lettura che ha fatto scattare la pausa era sopra soglia, la cache tiene la più recente)
        if r.paused_until.is_none()
            && let Some(threshold) = limit.threshold(&r)
            && let Some(w) = usage.and_then(|u| limit.reading(u)).filter(|w| fresh(w, now))
        {
            if w.pct < f64::from(threshold) {
                if r.auto_resume {
                    r.paused_window = None;
                    return (r, vec![Action::Resume { limit }]);
                }
                // resta in pausa finché l'utente non scrive, ma ora si sa che la finestra è finita
                r.paused_until = Some(now);
            } else {
                r.paused_until = w.resets_at;
            }
        }
        if r.paused_until.is_some_and(|t| now >= t + RESUME_DELAY) && r.auto_resume {
            r.paused_window = None;
            r.paused_until = None;
            return (r, vec![Action::Resume { limit }]);
        }
        // in pausa: un turno partito da solo (messaggi già in coda nella CLI) si interrompe
        return (r, if working { vec![Action::Interrupt] } else { vec![] });
    }
    let Some(u) = usage else { return (r, vec![]) };
    let mut over: Option<(Limit, Option<i64>)> = None;
    let mut actions = Vec::new();
    for l in LIMITS {
        let Some(threshold) = l.threshold(&r) else { continue };
        if l.suspended(&mut r).is_some() {
            continue;
        }
        let Some(w) = l.reading(u).filter(|w| fresh(w, now)) else { continue };
        if w.pct >= f64::from(threshold) {
            // pausa fino all'azzeramento più lontano fra i limiti superati
            if over.is_none_or(|(_, t)| w.resets_at.unwrap_or(i64::MAX) > t.unwrap_or(i64::MAX)) {
                over = Some((l, w.resets_at));
            }
        } else if working && w.pct >= f64::from(threshold) - WARN_MARGIN && *l.warned(&mut r) != w.resets_at.or(Some(0)) {
            *l.warned(&mut r) = w.resets_at.or(Some(0));
            actions.push(Action::Warn { limit: l, pct: w.pct, threshold, resets_at: w.resets_at });
        }
    }
    let Some((limit, until)) = over else {
        r.pause_at_turn_end = false;
        return (r, actions);
    };
    if r.pause_at_turn_end && working {
        // regola appena data, già oltre la soglia: si aspetta la fine di questo turno
        return (r, actions);
    }
    r.pause_at_turn_end = false;
    r.paused_window = Some(limit.key().to_string());
    r.paused_until = until;
    if working {
        actions.push(Action::Interrupt);
    }
    actions.push(Action::Pause { limit, until });
    (r, actions)
}

/// L'utente scrive alla conversazione: se è in pausa o oltre una soglia, vuole andare oltre. La pausa finisce e la
/// regola si sospende per quei limiti fino al loro azzeramento.
pub fn user_override(rule: &UsageRule, usage: Option<&Usage>, now: i64) -> UsageRule {
    let mut r = rule.clone();
    let paused = r.paused_window.as_deref().and_then(Limit::from_key);
    for l in LIMITS {
        let Some(threshold) = l.threshold(&r) else { continue };
        let reading = usage.and_then(|u| l.reading(u)).filter(|w| fresh(w, now));
        let until = match reading {
            // oltre la soglia adesso: sospesa fino all'azzeramento di questa finestra
            Some(w) if w.pct >= f64::from(threshold) => Some(w.resets_at.unwrap_or(now + 5 * 3600)),
            // in pausa per questo limite e la finestra non è ancora finita
            _ if paused == Some(l) => match r.paused_until {
                Some(t) if t > now => Some(t),
                Some(_) => None,
                None if reading.is_none() => Some(now + 5 * 3600),
                None => None,
            },
            _ => None,
        };
        if until.is_some() {
            *l.suspended(&mut r) = until;
        }
    }
    r.paused_window = None;
    r.paused_until = None;
    r.pause_at_turn_end = false;
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::limits::usage::{Usage, Window};
    use crate::store::UsageRule;

    const NOW: i64 = 1_000_000;
    const RESET: i64 = NOW + 3_600;

    fn usage(five: Option<f64>, week: Option<f64>) -> Usage {
        let w = |pct: f64| Window { pct, resets_at: Some(RESET), label: "x".into() };
        Usage { five_hour: five.map(w), weekly: week.map(w), at: NOW }
    }

    fn rule() -> UsageRule {
        UsageRule { session_id: "s1".into(), weekly_pct: Some(80), ..Default::default() }
    }

    #[test]
    fn far_from_the_threshold_nothing_happens() {
        let (r, a) = decide(&rule(), Some(&usage(Some(99.0), Some(50.0))), true, NOW);
        assert!(a.is_empty());
        assert_eq!(r, rule()); // il limite di 5 ore non ha soglia: si ignora
    }

    #[test]
    fn five_points_before_the_threshold_a_working_conversation_is_warned_once_per_window() {
        let (r, a) = decide(&rule(), Some(&usage(None, Some(76.0))), true, NOW);
        assert_eq!(a, [Action::Warn { limit: Limit::Weekly, pct: 76.0, threshold: 80, resets_at: Some(RESET) }]);
        assert_eq!(r.warned_weekly_reset, Some(RESET));
        let (_, again) = decide(&r, Some(&usage(None, Some(78.0))), true, NOW);
        assert!(again.is_empty(), "una volta per finestra");
        // ferma: niente avviso (non c'è un turno da chiudere)
        let (_, idle) = decide(&rule(), Some(&usage(None, Some(76.0))), false, NOW);
        assert!(idle.is_empty());
    }

    #[test]
    fn at_the_threshold_a_working_conversation_is_interrupted_and_paused_until_the_reset() {
        let (r, a) = decide(&rule(), Some(&usage(None, Some(80.0))), true, NOW);
        assert_eq!(a, [Action::Interrupt, Action::Pause { limit: Limit::Weekly, until: Some(RESET) }]);
        assert_eq!((r.paused_window.as_deref(), r.paused_until), (Some("weekly"), Some(RESET)));
    }

    #[test]
    fn an_idle_conversation_over_the_threshold_is_paused_without_interrupting() {
        let (_, a) = decide(&rule(), Some(&usage(None, Some(85.0))), false, NOW);
        assert_eq!(a, [Action::Pause { limit: Limit::Weekly, until: Some(RESET) }]);
    }

    #[test]
    fn a_rule_given_over_the_threshold_pauses_at_the_end_of_the_turn() {
        let given = UsageRule { pause_at_turn_end: true, ..rule() };
        let (r, a) = decide(&given, Some(&usage(None, Some(85.0))), true, NOW);
        assert!(a.is_empty(), "il turno che ha confermato la regola non si interrompe");
        let (r, a) = decide(&r, Some(&usage(None, Some(85.0))), false, NOW);
        assert_eq!(a, [Action::Pause { limit: Limit::Weekly, until: Some(RESET) }]);
        assert!(!r.pause_at_turn_end);
    }

    #[test]
    fn while_paused_a_turn_that_starts_by_itself_is_interrupted() {
        let paused = UsageRule { paused_window: Some("weekly".into()), paused_until: Some(RESET), ..rule() };
        assert_eq!(decide(&paused, None, true, NOW).1, [Action::Interrupt]);
        assert!(decide(&paused, None, false, NOW).1.is_empty());
    }

    #[test]
    fn at_the_reset_it_resumes_only_if_told_to() {
        let paused = UsageRule { paused_window: Some("weekly".into()), paused_until: Some(RESET), ..rule() };
        let later = RESET + RESUME_DELAY;
        assert!(decide(&paused, None, false, RESET).1.is_empty(), "un minuto di margine");
        let (r, a) = decide(&paused, None, false, later);
        assert!(a.is_empty(), "senza «riprendi da solo» resta in pausa");
        assert_eq!(r, paused);
        let auto = UsageRule { auto_resume: true, ..paused };
        let (r, a) = decide(&auto, None, false, later);
        assert_eq!(a, [Action::Resume { limit: Limit::Weekly }]);
        assert_eq!((r.paused_window, r.paused_until), (None, None));
    }

    #[test]
    fn after_a_reset_an_old_reading_still_over_the_threshold_does_not_pause_again() {
        // la lettura è di prima dell'azzeramento: la sua finestra è già finita
        let resumed = UsageRule { auto_resume: true, ..rule() };
        let stale = Usage { weekly: Some(Window { pct: 95.0, resets_at: Some(NOW - 10), label: "x".into() }), five_hour: None, at: NOW - 500 };
        assert!(decide(&resumed, Some(&stale), true, NOW).1.is_empty());
        // un dato nuovo, della finestra seguente, sopra soglia: di nuovo pausa
        let (_, a) = decide(&resumed, Some(&usage(None, Some(81.0))), true, NOW);
        assert_eq!(a, [Action::Interrupt, Action::Pause { limit: Limit::Weekly, until: Some(RESET) }]);
    }

    #[test]
    fn when_the_user_goes_beyond_the_rule_is_suspended_until_that_limit_resets() {
        let paused = UsageRule { paused_window: Some("weekly".into()), paused_until: Some(RESET), ..rule() };
        let r = user_override(&paused, Some(&usage(None, Some(85.0))), NOW);
        assert_eq!((r.paused_window.as_deref(), r.suspended_weekly_until), (None, Some(RESET)));
        assert!(decide(&r, Some(&usage(None, Some(90.0))), true, NOW).1.is_empty(), "sospesa");
        // all'azzeramento la sospensione finisce e la regola torna attiva
        let (r, _) = decide(&r, None, false, RESET + 1);
        assert_eq!(r.suspended_weekly_until, None);
        // sotto soglia e non in pausa: scrivere non sospende nulla
        assert_eq!(user_override(&rule(), Some(&usage(None, Some(10.0))), NOW), rule());
    }

    #[test]
    fn both_limits_over_the_threshold_pause_until_the_later_reset() {
        let both = UsageRule { five_hour_pct: Some(50), weekly_pct: Some(80), ..rule() };
        let u = Usage {
            five_hour: Some(Window { pct: 60.0, resets_at: Some(NOW + 100), label: "s".into() }),
            weekly: Some(Window { pct: 90.0, resets_at: Some(NOW + 9_000), label: "w".into() }),
            at: NOW,
        };
        let (_, a) = decide(&both, Some(&u), false, NOW);
        assert_eq!(a, [Action::Pause { limit: Limit::Weekly, until: Some(NOW + 9_000) }]);
    }

    #[test]
    fn without_a_percentage_nothing_is_decided() {
        assert!(decide(&rule(), Some(&usage(None, None)), true, NOW).1.is_empty());
        assert!(decide(&rule(), None, true, NOW).1.is_empty());
    }

    #[test]
    fn a_user_message_after_the_paused_window_reset_does_not_suspend_the_next_window() {
        // in pausa fino a RESET, senza ripresa automatica; l'utente scrive dopo l'azzeramento, con in cache una
        // lettura della finestra nuova (3%): la regola resta attiva per la finestra nuova
        let r = UsageRule { paused_window: Some("weekly".into()), paused_until: Some(RESET), ..rule() };
        let next = Usage { five_hour: None, weekly: Some(Window { pct: 3.0, resets_at: Some(RESET + 7 * 86_400), label: "x".into() }), at: RESET + 50 };
        let out = user_override(&r, Some(&next), RESET + 100);
        assert_eq!(out.suspended_weekly_until, None);
        assert_eq!(out.paused_window, None);
    }

    #[test]
    fn a_user_message_while_still_paused_suspends_until_the_pause_ends() {
        let r = UsageRule { paused_window: Some("weekly".into()), paused_until: Some(RESET), ..rule() };
        let out = user_override(&r, None, NOW);
        assert_eq!(out.suspended_weekly_until, Some(RESET));
        assert_eq!(out.paused_window, None);
    }

    #[test]
    fn a_pause_without_a_reset_time_takes_it_from_a_later_reading() {
        let r = UsageRule { paused_window: Some("weekly".into()), paused_until: None, auto_resume: true, ..rule() };
        let (out, actions) = decide(&r, Some(&usage(None, Some(85.0))), false, NOW);
        assert_eq!(out.paused_until, Some(RESET));
        assert!(actions.is_empty(), "{actions:?}");
    }

    #[test]
    fn a_pause_without_a_reset_time_resumes_when_a_reading_shows_the_limit_has_reset() {
        let r = UsageRule { paused_window: Some("weekly".into()), paused_until: None, auto_resume: true, ..rule() };
        let (out, actions) = decide(&r, Some(&usage(None, Some(2.0))), false, NOW);
        assert_eq!(actions, vec![Action::Resume { limit: Limit::Weekly }]);
        assert_eq!(out.paused_window, None);
        // senza «riprendi da solo» resta in pausa finché l'utente non scrive
        let (out, actions) = decide(&UsageRule { auto_resume: false, ..r }, Some(&usage(None, Some(2.0))), false, NOW);
        assert!(actions.is_empty());
        assert_eq!(out.paused_window.as_deref(), Some("weekly"));
        assert_eq!(out.paused_until, Some(NOW), "finestra finita: niente più letture per questa pausa");
        assert_eq!(user_override(&out, Some(&usage(None, Some(2.0))), NOW + 10).suspended_weekly_until, None);
    }

}
