//! Gli strumenti di Claude (`mcp__codeart__browser_*`) sulle schede browser della finestra del progetto.
//! Le regole (quale scheda, quando portarla davanti, attese) stanno qui; le operazioni sulle WebView passano da
//! `Native` (in produzione `TauriNative`, nei test un finto).

use super::host::{BrowserHost, ToolContent, ToolCtx};
use super::registry::{Registry, TabInfo};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Oltre questa lunghezza un risultato di testo si taglia (con l'avviso).
pub const MAX_TEXT: usize = 30_000;
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);
/// Indietro/avanti in una pagina che cambia da sola (SPA) non ricarica nulla: si aspetta meno.
const HISTORY_TIMEOUT: Duration = Duration::from_secs(4);
/// Dopo aver portato davanti la scheda, il tempo per la pagina dell'app di mostrarla (prima dello screenshot).
const SHOW_DELAY: Duration = Duration::from_millis(350);
const WINDOW_CLOSED: &str = "la finestra del progetto è chiusa: aprila in Code Art per usare il browser";
const NO_TAB: &str = "nessuna scheda browser aperta: usa browser_open";

/// Screenshot della parte visibile, già nei pixel CSS della pagina (le coordinate di `browser_click {x, y}`).
pub struct Shot {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Operazioni sulle WebView del browser.
pub trait Native: Send + Sync + 'static {
    fn window_open(&self, window: &str) -> bool;
    /// Nuova scheda con `url` nella finestra (la registra e la annuncia alla pagina dell'app).
    fn open(&self, window: &str, url: &str) -> Result<TabInfo, String>;
    /// `back`, `forward`, `reload` o un URL http(s).
    fn navigate(&self, id: &str, target: &str) -> Result<(), String>;
    /// Porta davanti la scheda nell'editor della finestra.
    fn front(&self, window: &str, id: &str);
    /// `__codeart.<op>(args)` di `js/agent.js` nel mondo isolato; il risultato come testo.
    fn agent(&self, id: &str, op: &str, args: &Value) -> Result<String, String>;
    /// JavaScript nel mondo della pagina; il valore dell'ultima espressione come testo.
    fn page_eval(&self, id: &str, code: &str) -> Result<String, String>;
    /// Messaggi raccolti da `js/console.js`, come JSON `[{level, text}]`.
    fn console(&self, id: &str) -> Result<String, String>;
    /// JPEG della parte visibile, a scala 1 (un pixel = un pixel CSS).
    fn screenshot(&self, id: &str) -> Result<Shot, String>;
}

pub struct Agent<N: Native> {
    native: N,
    registry: Arc<Registry>,
    load_timeout: Duration,
}

/// Taglia un testo troppo lungo (al confine di un carattere) e lo dice.
pub fn cap(mut s: String) -> String {
    if s.len() <= MAX_TEXT {
        return s;
    }
    let total = s.chars().count();
    let mut end = MAX_TEXT;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
    s.push_str(&format!("\n… (tagliato: {} di {total} caratteri)", s.chars().count()));
    s
}

fn http_url(raw: &str) -> Result<String, String> {
    let u = tauri::Url::parse(raw.trim()).map_err(|_| format!("indirizzo non valido: {raw} (serve un URL http(s) completo)"))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(format!("indirizzo non ammesso: {raw} (solo http e https)"));
    }
    Ok(u.to_string())
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).ok_or_else(|| format!("manca «{key}»"))
}

impl<N: Native> Agent<N> {
    pub fn new(native: N, registry: Arc<Registry>) -> Agent<N> {
        Agent { native, registry, load_timeout: LOAD_TIMEOUT }
    }

    #[cfg(test)]
    pub fn with_load_timeout(mut self, t: Duration) -> Agent<N> {
        self.load_timeout = t;
        self
    }

    fn info(&self, window: &str, id: &str) -> Option<TabInfo> {
        self.registry.tabs(window).into_iter().find(|t| t.id == id)
    }

    /// Scheda su cui agire: quella indicata (della finestra), altrimenti l'ultima usata dalla conversazione, altrimenti
    /// quella in vista.
    fn pick(&self, window: &str, ctx: &ToolCtx, args: &Value) -> Result<String, String> {
        if let Some(id) = args.get("tab").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return match self.registry.owner(id) {
                Some(w) if w == window => Ok(id.to_string()),
                Some(_) => Err(format!("{id} non è una scheda di questo progetto")),
                None => Err(format!("scheda {id} inesistente: vedi browser_tabs")),
            };
        }
        self.registry
            .last_used_by(&ctx.session_id)
            .filter(|id| self.registry.owner(id).as_deref() == Some(window))
            .or_else(|| self.registry.active(window))
            .ok_or_else(|| NO_TAB.to_string())
    }

    /// Aspetta che la pagina finisca di caricare: `Ok(false)` se il tempo è scaduto, `Err` se il caricamento non è
    /// riuscito (server spento, indirizzo inesistente…).
    fn wait_load(&self, id: &str, timeout: Duration) -> Result<bool, String> {
        let deadline = Instant::now() + timeout;
        loop {
            match self.registry.update(id, |_| {}) {
                Some((_, t)) if !t.loading => return t.error.map_or(Ok(true), Err),
                None => return Ok(true), // chiusa nel frattempo
                _ => {}
            }
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn page_line(&self, window: &str, id: &str, loaded: bool) -> String {
        let t = self.info(window, id);
        let (url, title) = t.map(|t| (t.url, t.title)).unwrap_or_default();
        let mut s = format!("{id}: {url}{}", if title.is_empty() { String::new() } else { format!(" — {title}") });
        if !loaded {
            s.push_str("\n(la pagina non ha finito di caricare: puoi già leggerla o riprovare)");
        }
        s
    }

    fn tabs_text(&self, window: &str) -> String {
        let tabs = self.registry.tabs(window);
        if tabs.is_empty() {
            return NO_TAB.into();
        }
        tabs.iter()
            .map(|t| {
                let mut s = format!("{}: {}", t.id, t.url);
                if !t.title.is_empty() {
                    s.push_str(&format!(" — {}", t.title));
                }
                if t.active {
                    s.push_str(" (attiva)");
                }
                if t.loading {
                    s.push_str(" (in caricamento)");
                }
                s
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn run(&self, ctx: &ToolCtx, tool: &str, args: &Value) -> Result<Vec<ToolContent>, String> {
        let window = crate::projects::window_label(&ctx.project_id);
        if !self.native.window_open(&window) {
            return Err(WINDOW_CLOSED.into());
        }
        let text = |s: String| Ok(vec![ToolContent::Text(cap(s))]);
        match tool {
            "browser_tabs" => return text(self.tabs_text(&window)),
            "browser_open" => {
                let url = http_url(str_arg(args, "url")?)?;
                let info = self.native.open(&window, &url)?;
                self.registry.set_last_used(&ctx.session_id, &info.id);
                self.native.front(&window, &info.id);
                let loaded = self.wait_load(&info.id, self.load_timeout)?;
                return text(format!("aperta {}", self.page_line(&window, &info.id, loaded)));
            }
            _ => {}
        }
        let id = self.pick(&window, ctx, args)?;
        self.registry.set_last_used(&ctx.session_id, &id);
        // gli argomenti per lo script nella pagina: quelli dello strumento, senza `tab`
        let mut page_args = args.clone();
        if let Some(o) = page_args.as_object_mut() {
            o.remove("tab");
        }
        let front = || self.native.front(&window, &id);
        match tool {
            "browser_navigate" => {
                let target = str_arg(args, "url")?.trim();
                let info = self.info(&window, &id).ok_or(NO_TAB)?;
                let (target, timeout) = match target {
                    "back" if !info.can_back => return Err("non c'è una pagina precedente".into()),
                    "forward" if !info.can_forward => return Err("non c'è una pagina successiva".into()),
                    "back" | "forward" => (target.to_string(), HISTORY_TIMEOUT.min(self.load_timeout)),
                    "reload" => (target.to_string(), self.load_timeout),
                    url => (http_url(url)?, self.load_timeout),
                };
                front();
                self.registry.update(&id, |t| {
                    t.loading = true;
                    t.error = None;
                });
                self.native.navigate(&id, &target)?;
                let loaded = self.wait_load(&id, timeout)?;
                text(self.page_line(&window, &id, loaded))
            }
            "browser_read_page" => text(self.native.agent(&id, "readPage", &page_args)?),
            "browser_find" => text(self.native.agent(&id, "find", &json!(str_arg(args, "query")?))?),
            "browser_get_text" => text(self.native.agent(&id, "getText", &json!({}))?),
            "browser_click" | "browser_type" | "browser_key" | "browser_scroll" => {
                let op = &tool["browser_".len()..];
                front();
                text(self.native.agent(&id, op, &page_args)?)
            }
            "browser_screenshot" => {
                front();
                std::thread::sleep(SHOW_DELAY);
                let shot = self.native.screenshot(&id)?;
                Ok(vec![
                    ToolContent::Text(format!(
                        "Parte visibile della pagina, {}×{} px: le coordinate dell'immagine sono quelle di browser_click {{x, y}}.",
                        shot.width, shot.height
                    )),
                    ToolContent::Jpeg(shot.jpeg),
                ])
            }
            "browser_console" => {
                let raw = self.native.console(&id)?;
                let items: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
                if items.is_empty() {
                    return text("nessun messaggio nella console dall'ultimo caricamento".into());
                }
                text(
                    items
                        .iter()
                        .map(|m| format!("[{}] {}", m["level"].as_str().unwrap_or("log"), m["text"].as_str().unwrap_or("")))
                        .collect::<Vec<_>>()
                        .join("\n"),
                )
            }
            "browser_eval" => text(self.native.page_eval(&id, str_arg(args, "code")?)?),
            other => Err(format!("strumento sconosciuto: {other}")),
        }
    }
}

/// Le WebView vere (`view`).
pub struct TauriNative {
    pub app: tauri::AppHandle,
    pub registry: Arc<Registry>,
}

impl Native for TauriNative {
    fn window_open(&self, window: &str) -> bool {
        use tauri::Manager;
        self.app.get_window(window).is_some()
    }
    fn open(&self, window: &str, url: &str) -> Result<TabInfo, String> {
        let u = tauri::Url::parse(url).map_err(|_| format!("indirizzo non valido: {url}"))?;
        let info = super::view::open(&self.app, &self.registry, window, &u)?;
        super::view::emit(&self.app, window, "browser:opened", info.clone());
        Ok(info)
    }
    fn navigate(&self, id: &str, target: &str) -> Result<(), String> {
        super::view::go(&self.app, &self.registry, id, target)
    }
    fn front(&self, window: &str, id: &str) {
        super::view::emit(&self.app, window, "browser:front", json!({ "id": id }));
    }
    fn agent(&self, id: &str, op: &str, args: &Value) -> Result<String, String> {
        super::view::eval_agent(&self.app, id, op, args)
    }
    fn page_eval(&self, id: &str, code: &str) -> Result<String, String> {
        super::view::eval_page(&self.app, id, code)
    }
    fn console(&self, id: &str) -> Result<String, String> {
        super::view::eval_page(&self.app, id, "JSON.stringify(typeof window.__codeartConsole === 'function' ? window.__codeartConsole() : [])")
    }
    fn screenshot(&self, id: &str) -> Result<Shot, String> {
        let (jpeg, width, height) = super::view::screenshot_css(&self.app, id)?;
        Ok(Shot { jpeg, width, height })
    }
}

impl<N: Native> BrowserHost for Agent<N> {
    fn call(&self, ctx: &ToolCtx, tool: &str, args: &Value) -> Result<Vec<ToolContent>, String> {
        self.run(ctx, tool, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::host::{BrowserHost, ToolContent, ToolCtx};
    use crate::browser::registry::Registry;
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// WebView finte: registrano le operazioni; `open` crea la scheda nel registro (come la vera).
    #[derive(Default)]
    struct Fake {
        registry: Arc<Registry>,
        closed: bool,
        log: Mutex<Vec<String>>,
        /// la pagina non finisce mai di caricare
        never_loads: bool,
        /// il sito non risponde (WebKit smette di caricare senza aver aperto nulla)
        fails: bool,
    }

    impl Native for Fake {
        fn window_open(&self, _window: &str) -> bool {
            !self.closed
        }
        fn open(&self, window: &str, url: &str) -> Result<crate::browser::registry::TabInfo, String> {
            self.log.lock().unwrap().push(format!("open {url}"));
            let info = self.registry.create(window, url);
            let fails = self.fails;
            if !self.never_loads {
                self.registry.update(&info.id, |t| {
                    t.loading = false;
                    if fails {
                        t.error = Some(format!("impossibile aprire {url}: il sito non risponde"));
                    }
                });
            }
            Ok(info)
        }
        fn navigate(&self, id: &str, target: &str) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("navigate {id} {target}"));
            if !self.never_loads {
                self.registry.update(id, |t| t.loading = false);
            }
            Ok(())
        }
        fn front(&self, _window: &str, id: &str) {
            self.log.lock().unwrap().push(format!("front {id}"));
        }
        fn agent(&self, id: &str, op: &str, args: &Value) -> Result<String, String> {
            self.log.lock().unwrap().push(format!("agent {id} {op} {args}"));
            Ok(format!("{op} fatto"))
        }
        fn page_eval(&self, id: &str, code: &str) -> Result<String, String> {
            self.log.lock().unwrap().push(format!("eval {id} {code}"));
            Ok("42".into())
        }
        fn console(&self, _id: &str) -> Result<String, String> {
            Ok(r#"[{"level":"error","text":"boom"},{"level":"log","text":"ciao"}]"#.into())
        }
        fn screenshot(&self, id: &str) -> Result<Shot, String> {
            self.log.lock().unwrap().push(format!("screenshot {id}"));
            Ok(Shot { jpeg: vec![0xff, 0xd8], width: 800, height: 600 })
        }
    }

    const WIN: &str = "proj-p1";

    fn agent(fake: Fake) -> (Agent<Fake>, Arc<Registry>) {
        let registry = fake.registry.clone();
        (Agent::new(fake, registry.clone()).with_load_timeout(Duration::from_millis(200)), registry)
    }

    fn ctx(session: &str) -> ToolCtx {
        ToolCtx { project_id: "p1".into(), session_id: session.into() }
    }

    fn text(parts: &[ToolContent]) -> String {
        parts.iter().filter_map(|p| if let ToolContent::Text(t) = p { Some(t.as_str()) } else { None }).collect::<Vec<_>>().join("\n")
    }

    fn log(a: &Agent<Fake>) -> Vec<String> {
        std::mem::take(&mut *a.native.log.lock().unwrap())
    }

    #[test]
    fn with_the_project_window_closed_every_tool_says_so() {
        let (a, _) = agent(Fake { closed: true, ..Default::default() });
        let err = a.call(&ctx("s1"), "browser_tabs", &json!({})).unwrap_err();
        assert!(err.contains("la finestra del progetto è chiusa"), "{err}");
    }

    #[test]
    fn open_creates_a_tab_brings_it_forward_and_waits_for_the_page() {
        let (a, reg) = agent(Fake::default());
        let out = text(&a.call(&ctx("s1"), "browser_open", &json!({"url": "https://example.com/"})).unwrap());
        assert!(out.contains("browser-1") && out.contains("https://example.com/"), "{out}");
        assert_eq!(log(&a), ["open https://example.com/", "front browser-1"]);
        assert_eq!(reg.last_used_by("s1").as_deref(), Some("browser-1"));
    }

    #[test]
    fn open_refuses_what_is_not_a_web_page() {
        let (a, _) = agent(Fake::default());
        for url in ["file:///etc/passwd", "javascript:alert(1)", "non un indirizzo"] {
            assert!(a.call(&ctx("s1"), "browser_open", &json!({ "url": url })).is_err(), "{url}");
        }
        assert!(log(&a).is_empty());
    }

    #[test]
    fn a_page_that_cannot_load_is_an_error_not_a_slow_page() {
        let (a, _) = agent(Fake { fails: true, ..Default::default() });
        let err = a.call(&ctx("s1"), "browser_open", &json!({"url": "http://localhost:5173/"})).unwrap_err();
        assert!(err.contains("il sito non risponde"), "{err}");
    }

    #[test]
    fn a_page_that_never_finishes_loading_returns_with_a_warning_not_an_error() {
        let (a, _) = agent(Fake { never_loads: true, ..Default::default() });
        let out = text(&a.call(&ctx("s1"), "browser_open", &json!({"url": "https://lenta.example/"})).unwrap());
        assert!(out.contains("non ha finito di caricare"), "{out}");
    }

    #[test]
    fn without_a_tab_the_tools_use_the_last_one_of_the_conversation_then_the_active_one() {
        let (a, reg) = agent(Fake::default());
        assert!(a.call(&ctx("s1"), "browser_get_text", &json!({})).unwrap_err().contains("browser_open"));
        let mine = reg.create(WIN, "https://a.example/");
        let active = reg.create(WIN, "https://b.example/");
        reg.activate(WIN, Some(&active.id)).unwrap();
        a.call(&ctx("s1"), "browser_get_text", &json!({})).unwrap();
        assert_eq!(log(&a), [format!("agent {} getText {{}}", active.id)]);
        reg.set_last_used("s2", &mine.id);
        a.call(&ctx("s2"), "browser_get_text", &json!({})).unwrap();
        assert_eq!(log(&a), [format!("agent {} getText {{}}", mine.id)]);
        // la scheda indicata vince
        a.call(&ctx("s2"), "browser_get_text", &json!({"tab": active.id})).unwrap();
        assert_eq!(log(&a), [format!("agent {} getText {{}}", active.id)]);
    }

    #[test]
    fn a_tab_of_another_project_window_is_not_reachable() {
        let (a, reg) = agent(Fake::default());
        let other = reg.create("proj-p2", "https://x.example/");
        let err = a.call(&ctx("s1"), "browser_get_text", &json!({"tab": other.id})).unwrap_err();
        assert!(err.contains("non è una scheda di questo progetto"), "{err}");
        assert!(log(&a).is_empty());
    }

    #[test]
    fn acting_brings_the_tab_forward_reading_does_not() {
        let (a, reg) = agent(Fake::default());
        let t = reg.create(WIN, "https://a.example/");
        reg.update(&t.id, |x| x.loading = false);
        reg.activate(WIN, Some(&t.id)).unwrap();
        for (tool, args) in [
            ("browser_read_page", json!({})),
            ("browser_find", json!({"query": "invia"})),
            ("browser_get_text", json!({})),
            ("browser_console", json!({})),
            ("browser_eval", json!({"code": "1+1"})),
            ("browser_tabs", json!({})),
        ] {
            a.call(&ctx("s1"), tool, &args).unwrap();
            assert!(!log(&a).iter().any(|l| l.starts_with("front")), "{tool}");
        }
        for (tool, args) in [
            ("browser_navigate", json!({"url": "https://b.example/"})),
            ("browser_click", json!({"ref": "ref_1"})),
            ("browser_type", json!({"text": "ciao"})),
            ("browser_key", json!({"keys": "Enter"})),
            ("browser_scroll", json!({"direction": "down"})),
            ("browser_screenshot", json!({})),
        ] {
            a.call(&ctx("s1"), tool, &args).unwrap();
            assert!(log(&a).contains(&format!("front {}", t.id)), "{tool}");
        }
    }

    #[test]
    fn page_tools_pass_their_arguments_to_the_script_in_the_page() {
        let (a, reg) = agent(Fake::default());
        let t = reg.create(WIN, "https://a.example/");
        reg.activate(WIN, Some(&t.id)).unwrap();
        a.call(&ctx("s1"), "browser_read_page", &json!({"interactive": true})).unwrap();
        a.call(&ctx("s1"), "browser_click", &json!({"x": 10, "y": 20})).unwrap();
        a.call(&ctx("s1"), "browser_find", &json!({"query": "invia", "tab": t.id})).unwrap();
        let agent_calls: Vec<String> = log(&a).into_iter().filter(|l| l.starts_with("agent")).collect();
        assert_eq!(
            agent_calls,
            [
                format!("agent {} readPage {{\"interactive\":true}}", t.id),
                format!("agent {} click {{\"x\":10,\"y\":20}}", t.id),
                format!("agent {} find \"invia\"", t.id),
            ]
        );
    }

    #[test]
    fn navigate_back_needs_a_previous_page() {
        let (a, reg) = agent(Fake::default());
        let t = reg.create(WIN, "https://a.example/");
        reg.activate(WIN, Some(&t.id)).unwrap();
        assert!(a.call(&ctx("s1"), "browser_navigate", &json!({"url": "back"})).unwrap_err().contains("pagina precedente"));
        reg.update(&t.id, |x| x.can_back = true);
        a.call(&ctx("s1"), "browser_navigate", &json!({"url": "back"})).unwrap();
        assert!(log(&a).contains(&format!("navigate {} back", t.id)));
        assert!(a.call(&ctx("s1"), "browser_navigate", &json!({"url": "file:///etc/passwd"})).is_err());
    }

    #[test]
    fn screenshot_console_and_tabs_have_readable_results() {
        let (a, reg) = agent(Fake::default());
        let t = reg.create(WIN, "https://a.example/");
        reg.update(&t.id, |x| {
            x.title = "A".into();
            x.loading = false;
        });
        reg.activate(WIN, Some(&t.id)).unwrap();
        let shot = a.call(&ctx("s1"), "browser_screenshot", &json!({})).unwrap();
        assert_eq!(shot[1], ToolContent::Jpeg(vec![0xff, 0xd8]));
        // l'immagine è nei pixel CSS della pagina: le sue coordinate valgono per browser_click {x, y}
        assert!(text(&shot).contains("800×600") && text(&shot).contains("browser_click"), "{}", text(&shot));
        let console = text(&a.call(&ctx("s1"), "browser_console", &json!({})).unwrap());
        assert_eq!(console, "[error] boom\n[log] ciao");
        let tabs = text(&a.call(&ctx("s1"), "browser_tabs", &json!({})).unwrap());
        assert!(tabs.contains(&t.id) && tabs.contains("https://a.example/") && tabs.contains("A") && tabs.contains("attiva"), "{tabs}");
    }

    #[test]
    fn long_results_are_cut_and_say_so() {
        assert_eq!(cap("corto".into()), "corto");
        let long = cap("x".repeat(MAX_TEXT + 10));
        assert!(long.len() < MAX_TEXT + 200 && long.ends_with("caratteri)"), "{}", &long[long.len() - 60..]);
    }
}
