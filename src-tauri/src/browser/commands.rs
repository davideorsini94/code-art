//! Comandi della pagina dell'app per le schede browser. La finestra è sempre quella chiamante (etichetta della
//! WebView, mai un argomento); una scheda di un'altra finestra → `forbidden`. Tutti `async`: creare o interrogare
//! una WebView passa dal thread principale e ne aspetta la risposta.

use super::registry::{Registry, TabInfo};
use super::view;
use std::sync::Arc;
use tauri::{AppHandle, State, Url, Webview};

type Result<T> = std::result::Result<T, String>;

fn project_window(window: &Webview) -> Result<String> {
    crate::projects::project_id_of_label(window.label()).ok_or("questa finestra non è un progetto")?;
    Ok(window.label().to_string())
}

fn owned(registry: &Registry, window: &Webview, id: &str) -> Result<String> {
    let label = project_window(window)?;
    match registry.owner(id) {
        Some(w) if w == label => Ok(label),
        Some(_) => Err("forbidden".into()),
        None => Err(format!("scheda {id} non più aperta")),
    }
}

#[tauri::command]
pub async fn browser_create(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, url: String) -> Result<TabInfo> {
    let label = project_window(&window)?;
    let url = Url::parse(url.trim()).map_err(|_| format!("indirizzo non valido: {url}"))?;
    view::open(&app, &registry, &label, &url)
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, id: String) -> Result<()> {
    let label = owned(&registry, &window, &id)?;
    registry.close(&label, &id)?;
    view::close(&app, &id);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_set_bounds(
    app: AppHandle,
    window: Webview,
    registry: State<'_, Arc<Registry>>,
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<()> {
    owned(&registry, &window, &id)?;
    if ![x, y, w, h].iter().all(|v| v.is_finite()) {
        return Err("misure non valide".into());
    }
    view::set_bounds(&app, &id, x, y, w, h)
}

#[tauri::command]
pub async fn browser_set_visible(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, id: String, visible: bool) -> Result<()> {
    owned(&registry, &window, &id)?;
    view::set_visible(&app, &id, visible)
}

/// Scheda browser mostrata nell'editor (`None`: nessuna).
#[tauri::command]
pub async fn browser_activate(window: Webview, registry: State<'_, Arc<Registry>>, id: Option<String>) -> Result<()> {
    let label = project_window(&window)?;
    registry.activate(&label, id.as_deref())
}

#[tauri::command]
pub async fn browser_go(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, id: String, target: String) -> Result<()> {
    owned(&registry, &window, &id)?;
    view::go(&app, &registry, &id, target.trim())
}

#[tauri::command]
pub async fn browser_focus_page(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, id: String) -> Result<()> {
    owned(&registry, &window, &id)?;
    view::focus(&app, &id)
}

#[tauri::command]
pub async fn browser_snapshot(app: AppHandle, window: Webview, registry: State<'_, Arc<Registry>>, id: String) -> Result<tauri::ipc::Response> {
    owned(&registry, &window, &id)?;
    Ok(tauri::ipc::Response::new(view::snapshot(&app, &id)?))
}

#[tauri::command]
pub async fn browser_tabs(window: Webview, registry: State<'_, Arc<Registry>>) -> Result<Vec<TabInfo>> {
    let label = project_window(&window)?;
    Ok(registry.tabs(&label))
}
