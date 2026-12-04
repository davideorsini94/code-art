//! Le WebView del browser: WebView figlie (WKWebView) della finestra di progetto, senza capability né IPC.
//! Ogni funzione che crea o aspetta una WebView va chiamata fuori dal thread principale (comandi `async`,
//! thread propri): `add_child` e `with_webview` passano dal thread principale e ne aspettano la risposta.

use super::guard::{allow_browser_navigation, BROWSER_LABEL_PREFIX};
use super::registry::{Registry, TabInfo};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, WebviewWindowBuilder};

/// Script degli strumenti di Claude (mondo isolato) e della console (mondo della pagina).
pub const AGENT_JS: &str = include_str!("js/agent.js");
const CONSOLE_JS: &str = include_str!("js/console.js");

/// Quanto aspettare il thread principale per una risposta della WKWebView (istantanea, cronologia).
const NATIVE_TIMEOUT: Duration = Duration::from_secs(10);

/// User agent di Safari della versione installata: con quello Google accetta il login nella WKWebView
/// (prova del 2026-12-04, vedi il design).
pub static SAFARI_UA: LazyLock<String> = LazyLock::new(|| {
    let version = std::process::Command::new("/usr/bin/defaults")
        .args(["read", "/Applications/Safari.app/Contents/Info.plist", "CFBundleShortVersionString"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .unwrap_or_else(|| "18.0".into());
    format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15")
});

fn dev_url(app: &AppHandle) -> Option<Url> {
    if cfg!(debug_assertions) { app.config().build.dev_url.clone() } else { None }
}

/// Manda un evento `browser:*` alla pagina della finestra di progetto `window`.
pub fn emit(app: &AppHandle, window: &str, name: &str, payload: impl serde::Serialize + Clone) {
    if let Some(pid) = crate::projects::project_id_of_label(window) {
        crate::projects::emit_to_project(app, pid, name, payload);
    }
}

pub fn webview(app: &AppHandle, id: &str) -> Result<Webview, String> {
    app.get_webview(id).ok_or_else(|| format!("scheda {id} non più aperta"))
}

/// Apre `url` in una nuova WebView figlia della finestra `window`, nascosta finché la pagina dell'app non le dà un
/// posto (`set_bounds` + `set_visible`). Restituisce la scheda appena registrata.
pub fn open(app: &AppHandle, registry: &Arc<Registry>, window: &str, url: &Url) -> Result<TabInfo, String> {
    if !allow_browser_navigation(url, dev_url(app).as_ref()) || !matches!(url.scheme(), "http" | "https") {
        return Err(format!("indirizzo non ammesso: {url}"));
    }
    let win = app.get_window(window).ok_or("la finestra del progetto è chiusa")?;
    let info = registry.create(window, url.as_str());
    let builder = configure(app, registry, window, WebviewBuilder::new(&info.id, WebviewUrl::External(url.clone())));
    let wv = match win.add_child(builder, LogicalPosition::new(-10_000.0, -10_000.0), LogicalSize::new(800.0, 600.0)) {
        Ok(wv) => wv,
        Err(e) => {
            let _ = registry.close(window, &info.id);
            return Err(format!("impossibile aprire la scheda: {e}"));
        }
    };
    let _ = wv.hide();
    Ok(info)
}

/// Comportamenti comuni alle WebView del browser: guardia, user agent, stato verso la pagina dell'app, popup.
fn configure(app: &AppHandle, registry: &Arc<Registry>, window: &str, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
    let dev = dev_url(app);
    let (app_load, reg_load) = (app.clone(), registry.clone());
    let (app_title, reg_title) = (app.clone(), registry.clone());
    let (app_new, reg_new, win_new) = (app.clone(), registry.clone(), window.to_string());
    builder
        .user_agent(&SAFARI_UA)
        // console della pagina per `browser_console` di Claude
        .initialization_script(CONSOLE_JS)
        .on_navigation(move |u| allow_browser_navigation(u, dev.as_ref()))
        .on_download(|_, _| false)
        .on_page_load(move |wv, payload| {
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            let url = payload.url().to_string();
            if let Some((win, info)) = reg_load.update(wv.label(), |t| {
                t.loading = loading;
                t.url = url;
            }) {
                emit(&app_load, &win, "browser:state", info);
            }
            // indietro/avanti dalla WKWebView: fuori dal thread principale (aspetta la sua risposta)
            let (app, reg, id) = (app_load.clone(), reg_load.clone(), wv.label().to_string());
            std::thread::spawn(move || refresh_history(&app, &reg, &id));
        })
        .on_document_title_changed(move |wv, title| {
            if let Some((win, info)) = reg_title.update(wv.label(), |t| t.title = title) {
                emit(&app_title, &win, "browser:state", info);
            }
        })
        .on_new_window(move |url, features| new_window(&app_new, &reg_new, &win_new, url, features))
}

static POPUPS: AtomicU64 = AtomicU64::new(0);

/// `window.open` / `target=_blank`. Con dimensioni chieste (un popup di login, es. Google) → una finestra popup
/// che condivide la configurazione della WKWebView d'origine (stessi cookie, `window.opener` funziona); senza →
/// una nuova scheda browser nella stessa finestra di progetto.
fn new_window(app: &AppHandle, registry: &Arc<Registry>, window: &str, url: Url, features: tauri::webview::NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if !allow_browser_navigation(&url, dev_url(app).as_ref()) {
        return NewWindowResponse::Deny;
    }
    if features.size().is_some() {
        let label = format!("{BROWSER_LABEL_PREFIX}popup-{}", POPUPS.fetch_add(1, Ordering::Relaxed) + 1);
        let dev = dev_url(app);
        let built = WebviewWindowBuilder::new(app, label, WebviewUrl::External("about:blank".parse().expect("url")))
            .window_features(features)
            .user_agent(&SAFARI_UA)
            .on_navigation(move |u| allow_browser_navigation(u, dev.as_ref()))
            .on_download(|_, _| false)
            .on_document_title_changed(|w, title| {
                let _ = w.set_title(&title);
            })
            .title(url.host_str().unwrap_or("Accesso"))
            .build();
        return match built {
            Ok(window) => NewWindowResponse::Create { window },
            Err(_) => NewWindowResponse::Deny,
        };
    }
    // nuova scheda: la crea un altro thread (`add_child` non si può aspettare dal thread principale)
    let (app, registry, window) = (app.clone(), registry.clone(), window.to_string());
    std::thread::spawn(move || {
        if let Ok(info) = open(&app, &registry, &window, &url) {
            emit(&app, &window, "browser:opened", info);
        }
    });
    NewWindowResponse::Deny
}

/// Aggiorna `can_back`/`can_forward` dalla WKWebView e manda lo stato alla pagina dell'app.
fn refresh_history(app: &AppHandle, registry: &Registry, id: &str) {
    let Ok(wv) = webview(app, id) else { return };
    let Ok((back, forward)) = on_wkwebview(&wv, |wk| unsafe { (wk.canGoBack(), wk.canGoForward()) }) else { return };
    if let Some((win, info)) = registry.update(id, |t| {
        t.can_back = back;
        t.can_forward = forward;
    }) {
        emit(app, &win, "browser:state", info);
    }
}

/// Esegue `f` sulla WKWebView nel thread principale e ne aspetta il risultato.
pub fn on_wkwebview<T: Send + 'static>(
    wv: &Webview,
    f: impl FnOnce(&objc2_web_kit::WKWebView) -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    wv.with_webview(move |pv| {
        // SAFETY: su macOS `inner()` è il puntatore alla WKWebView di wry, viva per tutta la chiamata
        let wk = unsafe { &*(pv.inner() as *const objc2_web_kit::WKWebView) };
        let _ = tx.send(f(wk));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(NATIVE_TIMEOUT).map_err(|_| "la pagina non risponde".to_string())
}

/// Posizione e dimensione in punti, rispetto all'angolo in alto a sinistra della finestra (le stesse coordinate di
/// `getBoundingClientRect` nella pagina dell'app, che occupa tutta la finestra).
pub fn set_bounds(app: &AppHandle, id: &str, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    let wv = webview(app, id)?;
    wv.set_bounds(tauri::Rect { position: LogicalPosition::new(x, y).into(), size: LogicalSize::new(w.max(1.0), h.max(1.0)).into() })
        .map_err(|e| e.to_string())
}

pub fn set_visible(app: &AppHandle, id: &str, visible: bool) -> Result<(), String> {
    let wv = webview(app, id)?;
    if visible { wv.show() } else { wv.hide() }.map_err(|e| e.to_string())
}

/// `back`, `forward`, `reload`, `stop`, oppure un URL http(s).
pub fn go(app: &AppHandle, id: &str, target: &str) -> Result<(), String> {
    let wv = webview(app, id)?;
    let r = match target {
        "back" => wv.eval("history.back()"),
        "forward" => wv.eval("history.forward()"),
        "reload" => wv.reload(),
        "stop" => wv.eval("window.stop()"),
        url => {
            let u = Url::parse(url).map_err(|_| format!("indirizzo non valido: {url}"))?;
            if !matches!(u.scheme(), "http" | "https") || !allow_browser_navigation(&u, dev_url(app).as_ref()) {
                return Err(format!("indirizzo non ammesso: {url}"));
            }
            wv.navigate(u)
        }
    };
    r.map_err(|e| e.to_string())
}

pub fn close(app: &AppHandle, id: &str) {
    if let Some(wv) = app.get_webview(id) {
        let _ = wv.close();
    }
}

pub fn focus(app: &AppHandle, id: &str) -> Result<(), String> {
    webview(app, id)?.set_focus().map_err(|e| e.to_string())
}

#[derive(Clone, Copy, PartialEq)]
pub enum ImageFormat {
    Png,
    Jpeg,
}

/// Istantanea PNG della parte visibile della pagina (al posto della pagina sotto una sovrapposizione).
pub fn snapshot(app: &AppHandle, id: &str) -> Result<Vec<u8>, String> {
    snapshot_as(app, id, ImageFormat::Png)
}

/// Istantanea della parte visibile, nel formato voluto (JPEG per gli screenshot di Claude: molto più leggero).
pub fn snapshot_as(app: &AppHandle, id: &str, format: ImageFormat) -> Result<Vec<u8>, String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    let wv = webview(app, id)?;
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    wv.with_webview(move |pv| {
        // SAFETY: come in `on_wkwebview`
        let wk = unsafe { &*(pv.inner() as *const objc2_web_kit::WKWebView) };
        let tx = std::sync::Mutex::new(Some(tx));
        let done = block2::RcBlock::new(move |img: *mut NSImage, _err: *mut NSError| {
            let png = unsafe { img.as_ref() }
                .and_then(|img| img.TIFFRepresentation())
                .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                .and_then(|rep| {
                    let kind = if format == ImageFormat::Png { NSBitmapImageFileType::PNG } else { NSBitmapImageFileType::JPEG };
                    unsafe { rep.representationUsingType_properties(kind, &NSDictionary::new()) }
                })
                .map(|data| data.to_vec())
                .filter(|v| !v.is_empty())
                .ok_or_else(|| "istantanea non riuscita".to_string());
            if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
                let _ = tx.send(png);
            }
        });
        unsafe { wk.takeSnapshotWithConfiguration_completionHandler(None, &done) };
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(NATIVE_TIMEOUT).map_err(|_| "la pagina non risponde".to_string())?
}

/// Testo del risultato di un JavaScript eseguito dalla WKWebView: le stringhe come sono, il resto come lo descrive
/// Foundation; un errore con il messaggio dell'eccezione JavaScript se c'è.
unsafe fn js_result(value: *mut objc2::runtime::AnyObject, err: *mut objc2_foundation::NSError) -> Result<String, String> {
    use objc2_foundation::NSString;
    if let Some(err) = unsafe { err.as_ref() } {
        let info = err.userInfo();
        let message = info
            .objectForKey(&NSString::from_str("WKJavaScriptExceptionMessage"))
            .and_then(|m| m.downcast::<NSString>().ok())
            .map(|m| m.to_string())
            .unwrap_or_else(|| err.localizedDescription().to_string());
        return Err(message.strip_prefix("Error: ").unwrap_or(&message).to_string());
    }
    let Some(value) = (unsafe { value.as_ref() }) else { return Ok("undefined".into()) };
    if let Some(s) = value.downcast_ref::<NSString>() {
        return Ok(s.to_string());
    }
    let description: objc2::rc::Retained<NSString> = unsafe { objc2::msg_send![value, description] };
    Ok(description.to_string())
}

/// Esegue JavaScript nella WKWebView `id` e ne aspetta il risultato. `isolated`: nel mondo «codeart» con
/// `callAsyncJavaScript` (corpo di funzione, `await` ammesso); altrimenti nel mondo della pagina con
/// `evaluateJavaScript` (valore dell'ultima espressione).
fn run_js(app: &AppHandle, id: &str, code: String, isolated: bool) -> Result<String, String> {
    use objc2_foundation::NSString;
    use objc2_web_kit::WKContentWorld;
    let wv = webview(app, id)?;
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    wv.with_webview(move |pv| {
        // SAFETY: come in `on_wkwebview`; la closure gira nel thread principale
        let wk = unsafe { &*(pv.inner() as *const objc2_web_kit::WKWebView) };
        let Some(mtm) = objc2::MainThreadMarker::new() else {
            let _ = tx.send(Err("non nel thread principale".into()));
            return;
        };
        let tx = std::sync::Mutex::new(Some(tx));
        let done = block2::RcBlock::new(move |value: *mut objc2::runtime::AnyObject, err: *mut objc2_foundation::NSError| {
            let r = unsafe { js_result(value, err) };
            if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
                let _ = tx.send(r);
            }
        });
        let source = NSString::from_str(&code);
        unsafe {
            if isolated {
                let world = WKContentWorld::worldWithName(&NSString::from_str("codeart"), mtm);
                wk.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&source, None, None, &world, Some(&done));
            } else {
                wk.evaluateJavaScript_inFrame_inContentWorld_completionHandler(&source, None, &WKContentWorld::pageWorld(mtm), Some(&done));
            }
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(NATIVE_TIMEOUT).map_err(|_| "la pagina non ha risposto entro 10 secondi".to_string())?
}

/// `__codeart.<op>(args)` di `js/agent.js` nel mondo isolato (lo script si installa una volta per documento).
pub fn eval_agent(app: &AppHandle, id: &str, op: &str, args: &serde_json::Value) -> Result<String, String> {
    let op = serde_json::to_string(op).map_err(|e| e.to_string())?;
    let args = serde_json::to_string(args).map_err(|e| e.to_string())?;
    let code = format!("{AGENT_JS}\nconst __r = await globalThis.__codeart[{op}]({args});\nreturn typeof __r === 'string' ? __r : JSON.stringify(__r);");
    run_js(app, id, code, true)
}

/// JavaScript nel mondo della pagina (`browser_eval`, console).
pub fn eval_page(app: &AppHandle, id: &str, code: &str) -> Result<String, String> {
    run_js(app, id, code.to_string(), false)
}
