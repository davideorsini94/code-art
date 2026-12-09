//! Limiti d'uso dell'account: dal testo di `claude -p /usage` (aggiornato, senza consumo) e dagli eventi
//! `rate_limit_event` (la CLI ne manda uno per processo).

use crate::claude::protocol::RateWindow;
use serde::Serialize;
use std::sync::Mutex;

/// Un limite: percentuale usata (0–100), quando si azzera (Unix s) e come lo chiama la CLI.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub pct: f64,
    pub resets_at: Option<i64>,
    pub label: String,
}

/// Lettura dei limiti: la finestra di 5 ore e il più alto dei limiti settimanali, con l'ora della lettura.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub five_hour: Option<Window>,
    pub weekly: Option<Window>,
    pub at: i64,
}

/// Ora locale: `/usage` scrive le ore nel fuso del sistema.
pub trait Clock {
    fn local_date(&self, now: i64) -> (i32, u32, u32);
    fn to_epoch(&self, y: i32, m: u32, d: u32, h: u32, mi: u32) -> Option<i64>;
}

/// Il fuso del sistema (libc).
pub struct LocalClock;

impl Clock for LocalClock {
    fn local_date(&self, now: i64) -> (i32, u32, u32) {
        let t = now as libc::time_t;
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        // SAFETY: puntatori validi per la durata della chiamata
        unsafe { libc::localtime_r(&t, &mut tm) };
        (tm.tm_year + 1900, (tm.tm_mon + 1) as u32, tm.tm_mday as u32)
    }
    fn to_epoch(&self, y: i32, m: u32, d: u32, h: u32, mi: u32) -> Option<i64> {
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = y - 1900;
        tm.tm_mon = m as i32 - 1;
        tm.tm_mday = d as i32;
        tm.tm_hour = h as i32;
        tm.tm_min = mi as i32;
        tm.tm_isdst = -1;
        // SAFETY: `tm` valido; mktime lo normalizza
        let t = unsafe { libc::mktime(&mut tm) };
        (t != -1).then_some(t as i64)
    }
}

/// `14:05`: ora locale di un istante (per i messaggi).
pub fn local_hm(t: i64) -> String {
    let tt = t as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: puntatori validi per la durata della chiamata
    unsafe { libc::localtime_r(&tt, &mut tm) };
    format!("{:02}:{:02}", tm.tm_hour, tm.tm_min)
}

/// Giorni dal 1970-01-01 di una data del calendario civile (algoritmo di H. Hinnant); per l'orologio dei test.
#[cfg(test)]
pub fn days(y: i32, m: u32, d: u32) -> i64 {
    let y = i64::from(y) - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (i64::from(m) + 9) % 12;
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Data del calendario civile dai giorni dal 1970-01-01; per l'orologio dei test.
#[cfg(test)]
pub fn civil(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    ((yoe + era * 400 + i64::from(m <= 2)) as i32, m, d)
}

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// `8:29pm` / `8pm` / `12am` → (ora 0–23, minuti).
fn clock_time(s: &str) -> Option<(u32, u32)> {
    let s = s.trim().to_ascii_lowercase();
    let (body, pm) = if let Some(b) = s.strip_suffix("pm") { (b, true) } else { (s.strip_suffix("am")?, false) };
    let (h, mi) = match body.split_once(':') {
        Some((h, m)) => (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?),
        None => (body.parse::<u32>().ok()?, 0),
    };
    if !(1..=12).contains(&h) || mi > 59 {
        return None;
    }
    Some((h % 12 + if pm { 12 } else { 0 }, mi))
}

/// `Dec 4 at 8:29pm` o `8:29pm` (oggi, o domani se già passata); una data passata da più di un giorno è dell'anno dopo.
fn reset_time(when: &str, now: i64, clock: &dyn Clock) -> Option<i64> {
    let when = when.split(" (").next().unwrap_or(when).trim();
    let (y, m0, d0) = clock.local_date(now);
    if let Some((date, time)) = when.split_once(" at ") {
        let (mon, day) = date.trim().split_once(' ')?;
        let m = MONTHS.iter().position(|x| mon.to_ascii_lowercase().starts_with(x))? as u32 + 1;
        let d: u32 = day.trim().parse().ok()?;
        if !(1..=31).contains(&d) {
            return None;
        }
        let (h, mi) = clock_time(time)?;
        let t = clock.to_epoch(y, m, d, h, mi)?;
        return if t < now - 86_400 { clock.to_epoch(y + 1, m, d, h, mi) } else { Some(t) };
    }
    let (h, mi) = clock_time(when)?;
    let t = clock.to_epoch(y, m0, d0, h, mi)?;
    if t <= now { Some(t + 86_400) } else { Some(t) }
}

/// Una riga `…: N% used · resets <quando>` → finestra (percentuale fuori da 0–100 → nessuna).
fn usage_line(rest: &str, label: &str, now: i64, clock: &dyn Clock) -> Option<Window> {
    let (num, after) = rest.split_once("% used")?;
    let pct: f64 = num.trim().parse().ok()?;
    if !(0.0..=100.0).contains(&pct) {
        return None;
    }
    let resets_at = after.split_once("resets ").and_then(|(_, w)| reset_time(w, now, clock));
    Some(Window { pct, resets_at, label: label.to_string() })
}

/// Il testo di `/usage` → limiti. Settimanale = `Current week (all models)` (quello della barra dei limiti); senza
/// quella riga, la `Current week (...)` più alta.
pub fn parse_usage(text: &str, now: i64, clock: &dyn Clock) -> Usage {
    let mut five_hour = None;
    let mut all_models: Option<Window> = None;
    let mut weekly: Option<Window> = None;
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("Current session:") {
            five_hour = five_hour.or_else(|| usage_line(rest, "session", now, clock));
        } else if let Some(rest) = line.strip_prefix("Current week (") {
            let Some((label, rest)) = rest.split_once("):") else { continue };
            let Some(w) = usage_line(rest, label, now, clock) else { continue };
            if label.eq_ignore_ascii_case("all models") {
                all_models = all_models.or(Some(w));
            } else if weekly.as_ref().is_none_or(|x| w.pct > x.pct) {
                weekly = Some(w);
            }
        }
    }
    Usage { five_hour, weekly: all_models.or(weekly), at: now }
}

/// Dalle finestre di un `rate_limit_event`: `five_hour` e `seven_day` (tutti i modelli); senza, il più alto dei
/// `seven_day_*`.
pub fn from_rate_windows(windows: &[RateWindow], now: i64) -> Usage {
    let win = |w: &RateWindow| w.utilization.map(|u| Window { pct: u * 100.0, resets_at: w.resets_at, label: w.name.clone() });
    let five_hour = windows.iter().find(|w| w.name == "five_hour").and_then(win);
    let weekly = windows.iter().find(|w| w.name == "seven_day").and_then(win).or_else(|| {
        windows
            .iter()
            .filter(|w| w.name.starts_with("seven_day"))
            .filter_map(win)
            .fold(None::<Window>, |best, w| if best.as_ref().is_none_or(|b| w.pct > b.pct) { Some(w) } else { best })
    });
    Usage { five_hour, weekly, at: now }
}

/// Ultima lettura (la più recente vince).
#[derive(Default)]
pub struct UsageCache(Mutex<Option<Usage>>);

impl UsageCache {
    pub fn get(&self) -> Option<Usage> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    pub fn put(&self, u: Usage) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if g.as_ref().is_none_or(|x| u.at >= x.at) {
            *g = Some(u);
        }
    }
}

/// Esegue `claude -p /usage` (comando locale: nessun consumo) e ne restituisce il testo.
pub fn fetch_usage(claude: &std::path::Path, env: &std::collections::HashMap<String, String>) -> Result<String, String> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    let mut child = Command::new(claude)
        .args(["-p", "/usage", "--no-session-persistence", "--output-format", "json"])
        .current_dir(std::env::temp_dir())
        .env_clear()
        .envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("claude non avviabile: {e}"))?;
    // lettura in parallelo: un'uscita più grande del buffer della pipe bloccherebbe il processo
    let mut stdout = child.stdout.take().ok_or("nessuna uscita")?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        std::io::Read::read_to_string(&mut stdout, &mut out).map(|_| out)
    });
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("/usage non ha risposto entro 30 secondi".into());
            }
        }
    }
    let out = reader.join().map_err(|_| "lettura non riuscita".to_string())?.map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(out.trim()).map_err(|_| "risposta di /usage non leggibile".to_string())?;
    v["result"].as_str().map(String::from).ok_or_else(|| "risposta di /usage senza testo".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::protocol::RateWindow;

    /// Orologio in UTC per i test (in produzione l'ora locale di sistema).
    struct Utc;
    impl Clock for Utc {
        fn local_date(&self, now: i64) -> (i32, u32, u32) {
            civil(now.div_euclid(86_400))
        }
        fn to_epoch(&self, y: i32, m: u32, d: u32, h: u32, mi: u32) -> Option<i64> {
            Some(days(y, m, d) * 86_400 + i64::from(h) * 3600 + i64::from(mi) * 60)
        }
    }

    // 4 dicembre 2026, 12:00 UTC
    const NOW: i64 = 1_796_400_000;

    const TEXT: &str = "You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 27% used · resets Dec 4 at 8:29pm (Europe/Rome)\nCurrent week (all models): 88% used · resets Dec 5 at 2:59am (Europe/Rome)\nCurrent week (Fable): 29% used · resets Dec 5 at 2:59am (Europe/Rome)\n\nWhat's contributing to your usage?\n  85%  Start fresh when you switch tasks";

    #[test]
    fn the_real_usage_text_gives_the_session_and_the_highest_weekly_limit() {
        assert_eq!(Utc.local_date(NOW), (2026, 12, 4));
        let u = parse_usage(TEXT, NOW, &Utc);
        let five = u.five_hour.unwrap();
        assert_eq!(five.pct, 27.0);
        assert_eq!(five.resets_at, Utc.to_epoch(2026, 12, 4, 20, 29));
        let week = u.weekly.unwrap();
        assert_eq!((week.pct, week.label.as_str()), (88.0, "all models"));
        assert_eq!(week.resets_at, Utc.to_epoch(2026, 12, 5, 2, 59));
        assert_eq!(u.at, NOW);
    }

    #[test]
    fn weekly_is_the_all_models_week_even_when_a_model_week_is_higher() {
        // testo reale del 9 dic: la barra di Code Art mostra il 22%, non il 27% di Fable
        let text = "Current session: 7% used · resets Dec 9 at 2pm (Europe/Rome)\nCurrent week (all models): 22% used · resets Dec 12 at 3am (Europe/Rome)\nCurrent week (Fable): 27% used · resets Dec 12 at 3am (Europe/Rome)";
        let week = parse_usage(text, NOW, &Utc).weekly.unwrap();
        assert_eq!((week.pct, week.label.as_str()), (22.0, "all models"));
        // senza la riga «all models» (formato cambiato): la più alta che c'è
        let week = parse_usage("Current week (Fable): 27% used\nCurrent week (Opus): 12% used", NOW, &Utc).weekly.unwrap();
        assert_eq!((week.pct, week.label.as_str()), (27.0, "Fable"));
    }

    #[test]
    fn reset_times_without_a_date_or_minutes_are_today_or_tomorrow() {
        let u = parse_usage("Current session: 5% used · resets 8pm (Europe/Rome)", NOW, &Utc);
        assert_eq!(u.five_hour.unwrap().resets_at, Utc.to_epoch(2026, 12, 4, 20, 0));
        // le 9 del mattino sono già passate (sono le 12): domani
        let u = parse_usage("Current session: 5% used · resets 9:15am", NOW, &Utc);
        assert_eq!(u.five_hour.unwrap().resets_at, Utc.to_epoch(2026, 12, 5, 9, 15));
        // 12am = mezzanotte, 12pm = mezzogiorno
        let u = parse_usage("Current session: 5% used · resets Dec 5 at 12am", NOW, &Utc);
        assert_eq!(u.five_hour.unwrap().resets_at, Utc.to_epoch(2026, 12, 5, 0, 0));
    }

    #[test]
    fn a_date_already_past_belongs_to_next_year() {
        let u = parse_usage("Current week (all models): 3% used · resets Jan 2 at 1:00am", NOW, &Utc);
        assert_eq!(u.weekly.unwrap().resets_at, Utc.to_epoch(2027, 1, 2, 1, 0));
    }

    #[test]
    fn what_cannot_be_read_is_missing_never_a_panic() {
        assert!(parse_usage("", NOW, &Utc).five_hour.is_none());
        let u = parse_usage("Current session: tanto · resets presto\nCurrent week (all models): 40% used", NOW, &Utc);
        assert!(u.five_hour.is_none());
        let w = u.weekly.unwrap();
        assert_eq!((w.pct, w.resets_at), (40.0, None));
        for odd in ["Current session: 200% used", "Current week (x): -3% used", "Current session: 5% used · resets Foo 99 at 99:99pm"] {
            let u = parse_usage(odd, NOW, &Utc);
            assert!(u.five_hour.as_ref().is_none_or(|w| w.pct <= 100.0 && w.resets_at.is_none()), "{odd}");
            assert!(u.weekly.as_ref().is_none_or(|w| w.pct >= 0.0), "{odd}");
        }
    }

    #[test]
    fn rate_events_give_the_session_and_the_all_models_weekly_window() {
        let w = |name: &str, u: Option<f64>| RateWindow { name: name.into(), utilization: u, resets_at: Some(NOW + 100), status: "allowed".into() };
        let u = from_rate_windows(&[w("five_hour", Some(0.27)), w("seven_day", Some(0.40)), w("seven_day_opus", Some(0.91))], NOW);
        assert_eq!(u.five_hour.unwrap().pct, 27.0);
        let week = u.weekly.unwrap();
        assert_eq!((week.pct.round(), week.label.as_str(), week.resets_at), (40.0, "seven_day", Some(NOW + 100)));
        // solo finestre per modello: la più alta
        let week = from_rate_windows(&[w("seven_day_opus", Some(0.91)), w("seven_day_sonnet", Some(0.2))], NOW).weekly.unwrap();
        assert_eq!(week.label, "seven_day_opus");
        assert!(from_rate_windows(&[w("five_hour", None)], NOW).five_hour.is_none());
    }

    #[test]
    fn the_cache_keeps_the_newest_reading() {
        let c = UsageCache::default();
        assert!(c.get().is_none());
        c.put(Usage { five_hour: None, weekly: None, at: 10 });
        c.put(Usage { five_hour: None, weekly: None, at: 5 });
        assert_eq!(c.get().unwrap().at, 10);
    }
}
