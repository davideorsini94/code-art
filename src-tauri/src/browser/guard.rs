//! Dove possono andare le WebView del browser: pagine web, mai l'origine dell'app (che ha l'IPC) né file locali.

/// Etichette delle WebView del browser (`browser-<n>`): nessuna capability le include, quindi niente IPC.
pub const BROWSER_LABEL_PREFIX: &str = "browser-";

/// La guardia di WebKit vede anche le navigazioni degli iframe (wry non distingue il frame principale): per questo
/// passano anche `about:blank`/`about:srcdoc`, `data:` (origine opaca) e `blob:` di un'origine web. Mai l'origine
/// dell'app, nemmeno dentro un `blob:`, e nessun altro schema (`file:`, `tauri:`, `ipc:`, `asset:`, app esterne).
pub fn allow_browser_navigation(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    let web = |u: &tauri::Url| matches!(u.scheme(), "http" | "https") && !crate::projects::allow_navigation(u, dev_url);
    match url.scheme() {
        "http" | "https" => web(url),
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        "data" => true,
        "blob" => tauri::Url::parse(url.path()).is_ok_and(|inner| web(&inner)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> tauri::Url {
        tauri::Url::parse(s).unwrap()
    }

    #[test]
    fn browser_navigation_allows_web_pages() {
        for s in ["https://claude.ai/artifact/x", "http://localhost:5173/", "http://127.0.0.1:8080/x", "https://example.com:8443/", "http://localhost:3000/"] {
            assert!(allow_browser_navigation(&url(s), None), "{s}");
        }
    }

    #[test]
    fn browser_navigation_allows_what_frames_inside_pages_load() {
        // la guardia vede anche le navigazioni degli iframe: senza queste molte pagine (anche gli artifact) si rompono
        for s in ["about:blank", "about:srcdoc", "data:text/html,<b>x</b>", "blob:https://claude.ai/5f1c0d7e-1111-4111-8111-111111111111"] {
            assert!(allow_browser_navigation(&url(s), None), "{s}");
        }
    }

    #[test]
    fn browser_navigation_never_reaches_the_app_or_local_files() {
        for s in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/",
            "ipc://localhost/x",
            "asset://localhost/x",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "blob:tauri://localhost/5f1c0d7e-1111-4111-8111-111111111111",
            "blob:http://tauri.localhost/5f1c0d7e-1111-4111-8111-111111111111",
            "about:config",
            "mailto:x@example.com",
            "zoommtg://zoom.us/join",
        ] {
            assert!(!allow_browser_navigation(&url(s), None), "{s}");
        }
    }

    #[test]
    fn in_development_the_dev_server_of_the_app_is_off_limits() {
        let dev = url("http://localhost:1420/");
        assert!(!allow_browser_navigation(&url("http://localhost:1420/"), Some(&dev)));
        assert!(!allow_browser_navigation(&url("http://localhost:1420/src/main.ts"), Some(&dev)));
        assert!(!allow_browser_navigation(&url("blob:http://localhost:1420/5f1c0d7e-1111-4111-8111-111111111111"), Some(&dev)));
        assert!(allow_browser_navigation(&url("http://localhost:5173/"), Some(&dev)));
    }

    /// Glob delle capability: solo `*` come jolly (come lo usano i file del progetto).
    fn glob(pattern: &str, label: &str) -> bool {
        match pattern.split_once('*') {
            None => pattern == label,
            Some((pre, post)) => label.len() >= pre.len() + post.len() && label.starts_with(pre) && label.ends_with(post),
        }
    }

    #[test]
    fn no_capability_reaches_browser_webviews() {
        // in Tauri 2 una capability per finestra vale per tutte le WebView della finestra, anche quelle del browser
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut seen = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let name = path.display().to_string();
            assert!(v.get("windows").is_none(), "{name}: le capability vanno legate alle WebView (`webviews`), non alle finestre");
            assert!(v.get("remote").is_none(), "{name}: nessuna pagina remota ha l'IPC");
            let webviews = v["webviews"].as_array().unwrap_or_else(|| panic!("{name}: manca `webviews`"));
            for p in webviews {
                assert!(!glob(p.as_str().unwrap(), &format!("{BROWSER_LABEL_PREFIX}1")), "{name}: {p} include le WebView del browser");
            }
            seen += 1;
        }
        assert!(seen >= 2);
    }

    /// Tauri mette in ogni WebView il ponte IPC e gli script dei plugin (dialog sostituisce `confirm`/`alert`, opener
    /// intercetta i link `target=_blank`): nelle pagine del browser vanno tolti prima di caricare il sito.
    #[test]
    fn browser_pages_get_none_of_the_app_scripts() {
        let view = include_str!("view.rs");
        let open = view.split("pub fn open(").nth(1).unwrap().split("\n}\n").next().unwrap();
        let (create, rest) = open.split_once("add_child(").unwrap();
        assert!(create.contains("ABOUT_BLANK"), "la scheda nasce vuota");
        let strip = rest.find("strip_app_scripts").expect("toglie gli script dell'app");
        let navigate = rest.find(".navigate(").expect("poi carica il sito");
        assert!(strip < navigate, "prima si tolgono gli script, poi si naviga");
        let popup = view.split("fn new_window(").nth(1).unwrap();
        assert!(popup.contains("strip_app_scripts"), "anche i popup");
        let strip_fn = view.split("fn strip_app_scripts(").nth(1).unwrap();
        for call in ["removeAllUserScripts", "removeScriptMessageHandlerForName", "CONSOLE_JS"] {
            assert!(strip_fn.contains(call), "{call}");
        }
        assert!(include_str!("../lib.rs").contains("open_js_links_on_click(false)"), "niente intercettazione dei link dell'opener");
    }

    #[test]
    fn browser_labels_are_not_project_window_labels() {
        assert!(!BROWSER_LABEL_PREFIX.starts_with(crate::projects::PROJECT_PREFIX));
        assert!(!crate::projects::PROJECT_PREFIX.starts_with(BROWSER_LABEL_PREFIX));
    }
}
