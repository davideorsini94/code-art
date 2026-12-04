//! Progetti: logica pura (testabile con `&Store`), comandi Tauri e gestione finestre.
use crate::store::{Project, Result, Store};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, State, TitleBarStyle, WebviewUrl, Webview, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

pub const PROJECT_PREFIX: &str = "proj-";
const WELCOME_LABEL: &str = "welcome";

// ---------- logica pura ----------

pub(crate) fn normalize(path: &str) -> String {
    let t = path.trim_end_matches('/');
    if t.is_empty() { "/".to_string() } else { t.to_string() }
}

fn must_get(store: &Store, id: &str) -> Result<Project> {
    store.get_project(id)?.ok_or_else(|| format!("progetto {id} inesistente"))
}

pub fn open_folder(store: &Store, path: &str) -> Result<Project> {
    let path = normalize(path);
    if let Some(p) = store.list_projects()?.into_iter().find(|p| p.folders.first() == Some(&path)) {
        return Ok(p);
    }
    let name = Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    let p = Project { id: uuid::Uuid::new_v4().to_string(), name, folders: vec![path] };
    store.upsert_project(&p)?;
    Ok(p)
}

pub fn rename(store: &Store, id: &str, name: &str) -> Result<Project> {
    let name = name.trim();
    if name.is_empty() {
        return Err("il nome non può essere vuoto".into());
    }
    let mut p = must_get(store, id)?;
    p.name = name.to_string();
    store.upsert_project(&p)?;
    Ok(p)
}

pub fn add_folder(store: &Store, id: &str, path: &str) -> Result<Project> {
    let path = normalize(path);
    let mut p = must_get(store, id)?;
    if !p.folders.contains(&path) {
        p.folders.push(path);
        store.upsert_project(&p)?;
    }
    Ok(p)
}

pub fn relocate(store: &Store, id: &str, old: &str, new: &str) -> Result<Project> {
    let (old, new) = (normalize(old), normalize(new));
    let mut p = must_get(store, id)?;
    let slot = p.folders.iter_mut().find(|f| **f == old).ok_or("cartella non trovata nel progetto")?;
    *slot = new;
    store.upsert_project(&p)?;
    Ok(p)
}

pub fn missing_folders(store: &Store, id: &str) -> Result<Vec<String>> {
    Ok(must_get(store, id)?.folders.into_iter().filter(|f| !Path::new(f).is_dir()).collect())
}

/// Branch mostrato nella barra del titolo e repository a cui appartiene.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBranch {
    pub repo: String,
    pub name: String,
}

/// Branch corrente di un repository, letto da `<repo>/.git/HEAD` (anche worktree con `.git` file).
fn head_branch(root: &str) -> Option<String> {
    let mut git = Path::new(root).join(".git");
    if git.is_file() {
        let text = std::fs::read_to_string(&git).ok()?;
        let dir = text.trim().strip_prefix("gitdir:")?.trim();
        git = if Path::new(dir).is_absolute() { dir.into() } else { Path::new(root).join(dir) };
    }
    let head = std::fs::read_to_string(git.join("HEAD")).ok()?;
    let head = head.trim();
    match head.strip_prefix("ref: refs/heads/") {
        Some(b) => Some(b.to_string()),
        None if head.len() >= 7 && head.chars().all(|c| c.is_ascii_hexdigit()) => Some(head[..7].to_string()),
        None => None,
    }
}

/// Branch per la barra del titolo: con un solo repository nel progetto, il suo (senza `file`, o se `file` ci sta dentro); con più repository, quello che
/// contiene `file` (il file attivo nell'editor; usato solo come prefisso di percorso); altrimenti nessuno.
pub fn branch(store: &Store, id: &str, file: Option<&str>) -> Result<Option<ProjectBranch>> {
    let p = must_get(store, id)?;
    let repos = crate::git::repos_in(&p.folders);
    let repo = match (repos.as_slice(), file) {
        ([one], None) => one,
        ([one], Some(f)) if Path::new(f).starts_with(one) => one,
        ([_], Some(_)) => return Ok(None),
        ([], _) | (_, None) => return Ok(None),
        (many, Some(f)) => match many.iter().filter(|r| Path::new(f).starts_with(r)).max_by_key(|r| r.len()) {
            Some(r) => r,
            None => return Ok(None),
        },
    };
    Ok(head_branch(repo).map(|name| ProjectBranch { repo: repo.clone(), name }))
}

// ---------- finestre ----------

/// Impostato all'uscita dell'app: la chiusura delle finestre in quel momento non deve azzerare `was_open`.
#[derive(Default)]
pub struct Quitting(pub AtomicBool);

pub fn window_label(project_id: &str) -> String {
    format!("{PROJECT_PREFIX}{project_id}")
}

/// Nome di un evento di un progetto (`conv:event`, `fs:changed`, `pty:data`…): l'id del progetto fa parte del
/// nome. Un ascoltatore globale (`listen` senza finestra) di un'altra finestra riceve ogni evento emesso con
/// `emit_to`; con l'id nel nome deve almeno conoscere l'UUID del progetto, che le altre finestre non vedono.
/// Lo stesso nome lo costruisce l'interfaccia (`src/lib/events.ts`) dal proprio id di progetto.
pub fn project_event(name: &str, project_id: &str) -> String {
    format!("{name}:{project_id}")
}

/// Emette un evento di progetto alla sola finestra del progetto (vedi `project_event`).
pub fn emit_to_project<S: serde::Serialize + Clone>(app: &AppHandle, project_id: &str, name: &str, payload: S) {
    use tauri::Emitter;
    let _ = app.emit_to(window_label(project_id).as_str(), project_event(name, project_id).as_str(), payload);
}

/// La WebView resta sempre sulla pagina dell'app: si naviga solo verso la sua origine (`tauri://localhost`,
/// `http(s)://tauri.localhost`) e, nelle build di sviluppo, verso l'URL del server di Vite. Tutto il resto (un file o
/// un link trascinato fuori dalle zone di rilascio, un `location =` da una pagina compromessa) è bloccato; i link
/// esterni passano solo dal browser di sistema (`opener`).
pub fn allow_navigation(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost")) => true,
        _ => dev_url.is_some_and(|d| {
            d.scheme() == url.scheme() && d.host_str() == url.host_str() && d.port_or_known_default() == url.port_or_known_default()
        }),
    }
}

/// Il titolo nativo resta impostato (Mission Control, menu Finestra, Dock) ma non va disegnato
/// nella barra: lo disegna già `Titlebar.svelte`.
fn build_window(app: &AppHandle, label: &str, title: &str) -> tauri::Result<tauri::WebviewWindow> {
    let dev_url = if cfg!(debug_assertions) { app.config().build.dev_url.clone() } else { None };
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .on_navigation(move |url| allow_navigation(url, dev_url.as_ref()))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .title(title)
        .inner_size(1400.0, 860.0)
        .min_inner_size(900.0, 560.0)
        .transparent(false) // finestra opaca (scelta dell'utente): il vetro è solo dentro la pagina
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .disable_drag_drop_handler() // serve per il drag & drop HTML5 dell'albero file
        .build()
}

/// Apre (o porta in primo piano) la finestra del progetto e ne ricorda lo stato "aperto".
pub fn show_project_window(app: &AppHandle, project: &Project) -> Result<()> {
    open_project_window(app, project, true)
}

/// Finestre di progetto aperte, esclusa `except`.
fn other_project_windows(app: &AppHandle, except: &str) -> bool {
    app.windows().keys().any(|l| l.starts_with(PROJECT_PREFIX) && l != except)
}

/// `new_session`: aprire un progetto senza altre finestre di progetto aperte fa ripartire la sessione (i progetti
/// tenuti da una sessione precedente non si riaprono più all'avvio). Falso quando si ripristina la sessione.
fn open_project_window(app: &AppHandle, project: &Project, new_session: bool) -> Result<()> {
    let store = app.state::<Store>();
    let label = window_label(&project.id);
    if let Some(w) = app.get_window(&label) {
        let _ = w.unminimize();
        w.set_focus().map_err(|e| e.to_string())?;
    } else {
        if new_session && !other_project_windows(app, &label) {
            store.clear_open_flags_except(&project.id)?;
        }
        build_window(app, &label, &project.name).map_err(|e| e.to_string())?;
    }
    store.set_open_flag(&project.id, true)?;
    start_watchers(app, project);
    if let Some(w) = app.get_window(WELCOME_LABEL) {
        let _ = w.close();
    }
    let _ = rebuild_menu(app);
    Ok(())
}

/// Avvia (o riavvia) i watcher del progetto (albero file e sessioni) su un thread a parte: `canonicalize` e
/// l'iscrizione agli eventi del disco non devono bloccare il thread principale (anche da `restore_windows` in
/// `setup`). Un avvio alla volta, così l'ultimo elenco di cartelle vince; se intanto la finestra è stata chiusa,
/// i watcher appena avviati si fermano.
pub fn start_watchers(app: &AppHandle, project: &Project) {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let (app, project) = (app.clone(), project.clone());
    std::thread::spawn(move || {
        let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        // il mutex non è FIFO: l'istantanea presa all'avvio del thread può essere vecchia, vince l'elenco attuale
        let project = app.state::<Store>().get_project(&project.id).ok().flatten().unwrap_or(project);
        crate::fs_tree::watch_project(&app, &project);
        crate::claude::sessions::watch_project(&app, &project);
        if app.get_window(&window_label(&project.id)).is_none() {
            crate::fs_tree::unwatch_project(&app, &project.id);
            crate::claude::sessions::unwatch_project(&app, &project.id);
        }
    });
}

pub fn show_welcome_window(app: &AppHandle) -> Result<()> {
    if let Some(w) = app.get_window(WELCOME_LABEL) {
        w.set_focus().map_err(|e| e.to_string())?;
    } else {
        build_window(app, WELCOME_LABEL, "Code Art").map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn restore_windows(app: &AppHandle) -> Result<()> {
    let open = app.state::<Store>().open_projects()?;
    if open.is_empty() {
        return show_welcome_window(app);
    }
    for p in &open {
        if let Err(e) = open_project_window(app, p, false) {
            eprintln!("impossibile riaprire il progetto {}: {e}", p.name);
        }
    }
    Ok(())
}

/// La chiusura di una finestra azzera `was_open` solo se non stiamo uscendo dall'app e restano altre finestre di
/// progetto: chiudere l'ultima (l'app su macOS resta viva) la lascia nella sessione da riaprire, come VS Code.
pub fn should_clear_open_flag(quitting: bool, others_open: bool) -> bool {
    !quitting && others_open
}

/// Dimentica lo stato "aperto" di un progetto dopo la chiusura della sua finestra.
pub fn handle_window_closed(store: &Store, label: &str, quitting: bool, others_open: bool) -> Result<()> {
    if !should_clear_open_flag(quitting, others_open) {
        return Ok(());
    }
    match label.strip_prefix(PROJECT_PREFIX) {
        Some(id) => store.set_open_flag(id, false),
        None => Ok(()),
    }
}

pub fn mark_quitting(app: &AppHandle) {
    app.state::<Quitting>().0.store(true, Ordering::SeqCst);
}

pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    if let Some(id) = label.strip_prefix(PROJECT_PREFIX) {
        crate::fs_tree::unwatch_project(app, id);
        crate::claude::sessions::unwatch_project(app, id);
        app.state::<crate::search::Searches>().cancel_project(id);
        app.state::<std::sync::Arc<crate::git::remote::RemoteOps>>().cancel_project(id);
        app.state::<std::sync::Arc<crate::lsp::Lsp>>().stop_project(id);
    }
    app.state::<crate::pty::Ptys>().kill_owner(label);
    // le WebView del browser muoiono con la finestra: via anche dal registro
    app.state::<std::sync::Arc<crate::browser::registry::Registry>>().close_window(label);
    app.state::<std::sync::Arc<crate::lifecycle::Lifecycle>>().window_gone(label);
    let quitting = app.state::<Quitting>().0.load(Ordering::SeqCst);
    let others_open = other_project_windows(app, label);
    let _ = handle_window_closed(&app.state::<Store>(), label, quitting, others_open);
}

/// Selettore nativo "Apri cartella": unica via (con menu e recenti) per aprire una cartella come progetto.
/// La cartella scelta qui diventa fidata.
pub fn pick_and_open(app: &AppHandle) {
    let app = app.clone();
    app.dialog().file().pick_folder({
        let app = app.clone();
        move |picked| {
            if let Some(path) = picked.and_then(|p| p.into_path().ok()) {
                let path = path.to_string_lossy();
                let _ = crate::trust::mark_trusted(&app.state::<Store>(), &path);
                let _ = open_path(&app, &path);
            }
        }
    });
}

pub(crate) fn open_path(app: &AppHandle, path: &str) -> Result<Project> {
    let project = open_folder(&app.state::<Store>(), path)?;
    show_project_window(app, &project)?;
    Ok(project)
}

/// Selettore nativo come foglio della finestra, aperto dal core: il percorso non arriva mai dalla WebView.
/// La cartella scelta diventa fidata. `None` = annullato.
async fn pick_folder_for(app: &AppHandle, window: &Webview, title: &str) -> Result<Option<String>> {
    let Some(path) = pick_folder(app, window, title).await? else { return Ok(None) };
    crate::trust::mark_trusted(&app.state::<Store>(), &path)?;
    Ok(Some(path))
}

/// Selettore nativo di cartella come foglio della finestra, senza concedere fiducia. `None` = annullato.
pub(crate) async fn pick_folder(app: &AppHandle, window: &Webview, title: &str) -> Result<Option<String>> {
    pick_folder_in(app, window, title, None).await
}

/// Come `pick_folder`, partendo da `start` se indicata.
pub(crate) async fn pick_folder_in(
    app: &AppHandle,
    window: &Webview,
    title: &str,
    start: Option<std::path::PathBuf>,
) -> Result<Option<String>> {
    let mut dialog = app.dialog().file().set_title(title).set_parent(&window.window());
    if let Some(dir) = start {
        dialog = dialog.set_directory(dir);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    Ok(picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
}

/// Id del progetto di una finestra a partire dalla sua etichetta (`proj-<id>`); `None` per le altre finestre.
pub fn project_id_of_label(label: &str) -> Option<&str> {
    label.strip_prefix(PROJECT_PREFIX).filter(|id| !id.is_empty())
}

/// Progetto della finestra chiamante (dall'etichetta, mai da un argomento). Unico punto usato dai comandi.
pub(crate) fn window_project_id(window: &Webview) -> Result<String> {
    project_id_of_label(window.label()).map(String::from).ok_or_else(|| "questa finestra non è un progetto".into())
}

/// Progetto della finestra chiamante.
pub(crate) fn window_project(window: &Webview, store: &Store) -> Result<Project> {
    must_get(store, &window_project_id(window)?)
}

// ---------- menu ----------

pub fn rebuild_menu(app: &AppHandle) -> tauri::Result<()> {
    let recent = Submenu::with_id(app, "recent", "Recenti", true)?;
    if let Ok(list) = app.state::<Store>().list_projects() {
        for p in list.iter().take(10) {
            recent.append(&MenuItem::with_id(app, format!("recent:{}", p.id), &p.name, true, None::<&str>)?)?;
        }
    }
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &MenuItem::with_id(app, "open_folder", "Apri cartella…", true, Some("CmdOrCtrl+O"))?,
            &recent,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some("Chiudi finestra"))?,
        ],
    )?;
    let app_menu = Submenu::with_items(
        app,
        "Code Art",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("Informazioni su Code Art"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Nascondi Code Art"))?,
            &PredefinedMenuItem::hide_others(app, Some("Nascondi altri"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Esci da Code Art", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Modifica",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Annulla"))?,
            &PredefinedMenuItem::redo(app, Some("Ripeti"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Taglia"))?,
            &PredefinedMenuItem::copy(app, Some("Copia"))?,
            &PredefinedMenuItem::paste(app, Some("Incolla"))?,
            &PredefinedMenuItem::select_all(app, Some("Seleziona tutto"))?,
        ],
    )?;
    // scorciatoie dell'app anche con la tastiera dentro una pagina del browser interno: lì i `keydown` non arrivano
    // alla pagina dell'app, mentre i tasti non gestiti dalla pagina web passano al menu (`on_menu_event` → `menu:key`)
    let view = Submenu::with_id(app, "view", "Vista", true)?;
    for (title, id, accel) in MENU_KEYS {
        view.append(&MenuItem::with_id(app, format!("key:{id}"), *title, true, Some(*accel))?)?;
    }
    let window = Submenu::with_items(
        app,
        "Finestra",
        true,
        &[&PredefinedMenuItem::minimize(app, Some("Riduci a icona"))?],
    )?;
    app.set_menu(Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window])?)?;
    Ok(())
}

/// Voci del menu «Vista»: titolo, nome passato alla pagina (`src/lib/menukeys.ts`), scorciatoia.
const MENU_KEYS: &[(&str, &str, &str)] = &[
    ("Apri file…", "palette-files", "CmdOrCtrl+P"),
    ("Comandi…", "palette-commands", "CmdOrCtrl+Shift+P"),
    ("Cerca ovunque…", "palette-all", "CmdOrCtrl+K"),
    ("Nuova scheda browser", "browser-new", "CmdOrCtrl+T"),
    ("Barra dell'indirizzo", "browser-address", "CmdOrCtrl+L"),
];

/// Nome della scorciatoia di una voce del menu «Vista» (`key:<nome>`), solo se è tra quelle note.
fn menu_key(id: &str) -> Option<&'static str> {
    let name = id.strip_prefix("key:")?;
    MENU_KEYS.iter().find(|(_, k, _)| *k == name).map(|(_, k, _)| *k)
}

pub fn on_menu_event(app: &AppHandle, id: &str) {
    if let Some(key) = menu_key(id) {
        // alla finestra di progetto in primo piano; prima la tastiera torna alla pagina dell'app (era nella pagina web)
        if let Some(win) = app.windows().into_values().find(|w| w.is_focused().unwrap_or(false)) {
            if let Some(pid) = project_id_of_label(win.label()) {
                if let Some(main) = app.get_webview(win.label()) {
                    let _ = main.set_focus();
                }
                emit_to_project(app, pid, "menu:key", key);
            }
        }
    } else if id == "quit" {
        crate::lifecycle::request_quit(app);
    } else if id == "open_folder" {
        pick_and_open(app);
    } else if let Some(pid) = id.strip_prefix("recent:") {
        if let Ok(Some(p)) = app.state::<Store>().get_project(pid) {
            let _ = show_project_window(app, &p);
        }
    }
}

// ---------- comandi (involucri sottili) ----------
// Nessun comando accetta un percorso o un id di progetto dalla WebView: il progetto è quello della finestra
// chiamante, le cartelle nuove arrivano solo dal selettore nativo.

#[tauri::command]
pub fn project_current(window: Webview, store: State<Store>) -> Result<Project> {
    window_project(&window, &store)
}

#[tauri::command]
pub fn project_rename(app: AppHandle, window: Webview, store: State<Store>, name: String) -> Result<Project> {
    let p = rename(&store, &window_project_id(&window)?, &name)?;
    let _ = window.window().set_title(&p.name);
    let _ = rebuild_menu(&app);
    Ok(p)
}

/// Aggiunge al progetto della finestra una cartella scelta con il selettore nativo. `None` = annullato.
#[tauri::command]
pub async fn project_pick_and_add_folder(app: AppHandle, window: Webview) -> Result<Option<Project>> {
    let id = window_project_id(&window)?;
    let Some(path) = pick_folder_for(&app, &window, "Aggiungi cartella al progetto").await? else { return Ok(None) };
    let p = add_folder(&app.state::<Store>(), &id, &path)?;
    start_watchers(&app, &p);
    Ok(Some(p))
}

/// Sostituisce la cartella `old` del progetto della finestra con una scelta dal selettore nativo. `None` = annullato.
#[tauri::command]
pub async fn project_pick_relocate(app: AppHandle, window: Webview, old: String) -> Result<Option<Project>> {
    let id = window_project_id(&window)?;
    if !must_get(&app.state::<Store>(), &id)?.folders.contains(&normalize(&old)) {
        return Err("cartella non trovata nel progetto".into());
    }
    let Some(path) = pick_folder_for(&app, &window, "Scegli la nuova posizione").await? else { return Ok(None) };
    let p = relocate(&app.state::<Store>(), &id, &old, &path)?;
    start_watchers(&app, &p);
    Ok(Some(p))
}

/// Lavoro sul disco fuori dal thread principale (i comandi sincroni di Tauri girano lì).
pub(crate) async fn off_main<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_missing_folders(app: AppHandle, window: Webview) -> Result<Vec<String>> {
    let id = window_project_id(&window)?;
    off_main(move || missing_folders(&app.state::<Store>(), &id)).await
}

#[tauri::command]
pub fn project_pick_and_open(app: AppHandle) {
    pick_and_open(&app);
}

#[tauri::command]
pub async fn project_branch(app: AppHandle, window: Webview, file: Option<String>) -> Result<Option<ProjectBranch>> {
    let id = window_project_id(&window)?;
    off_main(move || branch(&app.state::<Store>(), &id, file.as_deref())).await
}

/// Impostazioni modificabili dalla WebView, ciascuna con il suo validatore.
/// Chiave e validatore di un'impostazione modificabile dalla WebView.
type SettingRule = (&'static str, fn(&str) -> bool);

const WEB_SETTINGS: &[SettingRule] =
    &[("default_permission_mode", crate::claude::engine::valid_permission_mode), (crate::git::remote::PULL_MODE_KEY, crate::git::remote::valid_pull_mode)];

fn web_setting(key: &str) -> Result<fn(&str) -> bool> {
    WEB_SETTINGS.iter().find(|(k, _)| *k == key).map(|(_, v)| *v).ok_or_else(|| format!("impostazione sconosciuta: {key}"))
}

/// Valida chiave e valore di un'impostazione scritta dalla WebView.
pub fn check_web_setting(key: &str, value: &str) -> Result<()> {
    if web_setting(key)?(value) { Ok(()) } else { Err(format!("valore non valido per {key}")) }
}

/// Impostazioni di progetto modificabili dalla WebView, ciascuna con il suo validatore.
const PROJECT_SETTINGS: &[SettingRule] = &[(crate::github::ACCOUNT_KEY, crate::github::valid_account)];

/// Chiave nello store di un'impostazione di progetto.
fn project_setting_key(project_id: &str, key: &str) -> Result<String> {
    if !PROJECT_SETTINGS.iter().any(|(k, _)| *k == key) {
        return Err(format!("impostazione di progetto sconosciuta: {key}"));
    }
    Ok(format!("project:{project_id}:{key}"))
}

pub fn project_setting_get_for(store: &Store, project_id: &str, key: &str) -> Result<Option<String>> {
    store.setting_get(&project_setting_key(project_id, key)?)
}

pub fn project_setting_set_for(store: &Store, project_id: &str, key: &str, value: &str) -> Result<()> {
    let full = project_setting_key(project_id, key)?;
    let valid = PROJECT_SETTINGS.iter().find(|(k, _)| *k == key).is_some_and(|(_, v)| v(value));
    if !valid {
        return Err(format!("valore non valido per {key}"));
    }
    store.setting_set(&full, value)
}

#[tauri::command]
pub fn settings_get(store: State<Store>, key: String) -> Result<Option<String>> {
    web_setting(&key)?;
    store.setting_get(&key)
}

#[tauri::command]
pub fn settings_set(store: State<Store>, key: String, value: String) -> Result<()> {
    check_web_setting(&key, &value)?;
    store.setting_set(&key, &value)
}

/// Impostazione del progetto della finestra chiamante (whitelist: `github_account`).
#[tauri::command]
pub fn project_setting_get(window: Webview, store: State<Store>, key: String) -> Result<Option<String>> {
    project_setting_get_for(&store, &window_project_id(&window)?, &key)
}

#[tauri::command]
pub fn project_setting_set(window: Webview, store: State<Store>, key: String, value: String) -> Result<()> {
    project_setting_set_for(&store, &window_project_id(&window)?, &key, &value)
}

#[cfg(test)]
mod tests {
    #[test]
    fn window_lookups_survive_child_webviews() {
        // con una WebView figlia (il browser interno) Tauri non considera più la finestra una WebviewWindow:
        // `get_webview_window`/`webview_windows` non la trovano e la finestra sembrerebbe chiusa
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut stack = vec![dir];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    let text = std::fs::read_to_string(&p).unwrap();
                    let code: String = text.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
                    for banned in ["get_webview_window(", "webview_windows("] {
                        let hits = code.matches(banned).count() - usize::from(p.ends_with("projects.rs")) * banned_in_this_test(banned);
                        assert_eq!(hits, 0, "{}: usa get_window/windows al posto di {banned}", p.display());
                    }
                }
            }
        }
    }

    /// Le occorrenze dentro questo stesso test (le stringhe sopra).
    fn banned_in_this_test(banned: &str) -> usize {
        include_str!("projects.rs").split("fn window_lookups_survive_child_webviews").nth(1).map(|t| t.split("fn banned_in_this_test").next().unwrap_or("").matches(banned).count()).unwrap_or(0)
    }

    #[test]
    fn menu_shortcuts_map_only_to_known_keys() {
        assert_eq!(super::menu_key("key:palette-files"), Some("palette-files"));
        assert_eq!(super::menu_key("key:browser-address"), Some("browser-address"));
        for (_, id, _) in super::MENU_KEYS {
            assert_eq!(super::menu_key(&format!("key:{id}")), Some(*id));
        }
        assert_eq!(super::menu_key("key:rm"), None);
        assert_eq!(super::menu_key("palette-files"), None);
        assert_eq!(super::menu_key("quit"), None);
    }

    use super::*;
    use crate::store::{Project, Store};

    /// Corpo di `build_window` letto dal sorgente: i test sotto fissano le opzioni della finestra.
    fn build_window_source() -> &'static str {
        let src = include_str!("projects.rs");
        let start = src.find("fn build_window(").unwrap();
        let end = start + src[start..].find("\n}\n").unwrap();
        &src[start..end]
    }

    #[test]
    fn window_is_opaque_without_vibrancy() {
        let body = build_window_source();
        assert!(body.contains(".transparent(false)"), "{body}");
        assert!(!body.contains("vibrancy"), "{body}");
        assert!(!include_str!("../Cargo.toml").contains("window-vibrancy"));
    }

    #[test]
    fn native_title_hidden_but_still_set() {
        // senza hidden_title il titolo appare doppio (nativo + Titlebar.svelte); .title resta per Mission Control
        let body = build_window_source();
        assert!(body.contains(".hidden_title(true)"), "{body}");
        assert!(body.contains(".title(title)"), "{body}");
    }

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(&dir.path().join("t.db")).unwrap();
        (dir, s)
    }

    #[test]
    fn navigation_stays_on_the_app_origin() {
        let u = |s: &str| tauri::Url::parse(s).unwrap();
        let dev = u("http://localhost:1420");
        for ok in ["tauri://localhost/", "tauri://localhost/index.html", "http://tauri.localhost/", "https://tauri.localhost/x"] {
            assert!(allow_navigation(&u(ok), None), "{ok}");
        }
        assert!(allow_navigation(&u("http://localhost:1420/src/main.ts"), Some(&dev)));
        for bad in [
            "file:///Users/dev/progetto/a.html",
            "https://example.com/",
            "http://localhost:1420/",
            "tauri://evil/",
            "http://tauri.localhost.example.com/",
            "data:text/html,<script>1</script>",
            "blob:tauri://localhost/123",
            "about:blank",
        ] {
            assert!(!allow_navigation(&u(bad), None), "{bad}");
        }
        assert!(!allow_navigation(&u("http://localhost:1421/"), Some(&dev)));
        assert!(!allow_navigation(&u("https://localhost:1420/"), Some(&dev)));
        assert!(build_window_source().contains(".on_navigation("), "ogni finestra ha la guardia");
    }

    #[test]
    fn project_events_carry_the_project_id_in_the_name() {
        let id = "8f0e2c1a-1111-4111-8111-111111111111";
        for name in ["conv:event", "conv:upsert", "conv:removed", "conv:focus", "fs:changed", "pty:data", "pty:exit"] {
            assert_eq!(project_event(name, id), format!("{name}:{id}"));
        }
        // ogni emissione di progetto passa dall'unico helper: nessun `emit_to` con un nome fisso altrove
        for (file, src) in [
            ("fs_tree.rs", include_str!("fs_tree.rs")),
            ("pty.rs", include_str!("pty.rs")),
            ("lifecycle.rs", include_str!("lifecycle.rs")),
            ("claude/sessions.rs", include_str!("claude/sessions.rs")),
            ("claude/engine.rs", include_str!("claude/engine.rs")),
        ] {
            assert!(!src.contains(".emit_to("), "{file}: usare projects::emit_to_project");
        }
    }

    #[test]
    fn folder_io_stays_off_the_main_thread() {
        let src = include_str!("projects.rs");
        let body = |f: &str| {
            let start = src.find(f).unwrap();
            &src[start..start + src[start..].find("\n}\n").unwrap()]
        };
        // i comandi che toccano le cartelle sono asincroni e passano da spawn_blocking
        assert!(src.contains("pub async fn project_missing_folders("));
        assert!(src.contains("pub async fn project_branch("));
        // i watcher (canonicalize, FSEvents) partono da un thread a parte
        assert!(!body("pub fn show_project_window(").contains("watch_project"));
        assert!(body("pub fn start_watchers(").contains("std::thread::spawn"));
        // sotto il lock l'elenco di cartelle si rilegge dallo store: l'ultimo vince
        assert!(body("pub fn start_watchers(").contains("get_project(&project.id)"));
        assert!(!src.contains(concat!("::watch_project(", "&app, &p)")));
    }

    #[test]
    fn open_folder_names_project_after_last_segment() {
        let (_d, s) = store();
        let p = open_folder(&s, "/tmp/x/demo-api").unwrap();
        assert_eq!(p.name, "demo-api");
        assert_eq!(p.folders, vec!["/tmp/x/demo-api".to_string()]);
    }

    #[test]
    fn open_same_folder_twice_returns_same_project() {
        let (_d, s) = store();
        let a = open_folder(&s, "/tmp/x/demo-api").unwrap();
        let b = open_folder(&s, "/tmp/x/demo-api/").unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(s.list_projects().unwrap().len(), 1);
    }

    #[test]
    fn rename_persists() {
        let (_d, s) = store();
        let p = open_folder(&s, "/tmp/x/demo-api").unwrap();
        rename(&s, &p.id, "Altro").unwrap();
        assert_eq!(s.get_project(&p.id).unwrap().unwrap().name, "Altro");
    }

    #[test]
    fn open_projects_returns_only_flagged() {
        let (_d, s) = store();
        let a = open_folder(&s, "/tmp/x/a").unwrap();
        let _b = open_folder(&s, "/tmp/x/b").unwrap();
        s.set_open_flag(&a.id, true).unwrap();
        let open = s.open_projects().unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].id, a.id);
        s.set_open_flag(&a.id, false).unwrap();
        assert!(s.open_projects().unwrap().is_empty());
    }

    #[test]
    fn missing_folder_is_reported_not_fatal() {
        let (d, s) = store();
        let real = d.path().to_string_lossy().to_string();
        let p = Project {
            id: "p1".into(),
            name: "p".into(),
            folders: vec!["/definitely/not/here".into(), real],
        };
        s.upsert_project(&p).unwrap();
        assert!(s.get_project("p1").unwrap().is_some());
        assert_eq!(missing_folders(&s, "p1").unwrap(), vec!["/definitely/not/here".to_string()]);
    }

    #[test]
    fn closing_window_clears_flag_only_when_not_quitting_and_others_stay() {
        assert!(should_clear_open_flag(false, true));
        assert!(!should_clear_open_flag(true, true));
        assert!(!should_clear_open_flag(false, false));
        let (_d, s) = store();
        let p = open_folder(&s, "/tmp/x/a").unwrap();
        let label = window_label(&p.id);
        s.set_open_flag(&p.id, true).unwrap();
        handle_window_closed(&s, &label, true, true).unwrap();
        assert_eq!(s.open_projects().unwrap().len(), 1);
        handle_window_closed(&s, "welcome", false, true).unwrap();
        assert_eq!(s.open_projects().unwrap().len(), 1);
        // l'ultima finestra chiusa resta nella sessione da riaprire
        handle_window_closed(&s, &label, false, false).unwrap();
        assert_eq!(s.open_projects().unwrap().len(), 1);
        handle_window_closed(&s, &label, false, true).unwrap();
        assert!(s.open_projects().unwrap().is_empty());
    }

    #[test]
    fn a_new_session_keeps_only_the_project_just_opened() {
        let (_d, s) = store();
        let a = open_folder(&s, "/tmp/x/a").unwrap();
        let b = open_folder(&s, "/tmp/x/b").unwrap();
        s.set_open_flag(&a.id, true).unwrap();
        s.set_open_flag(&b.id, true).unwrap();
        s.clear_open_flags_except(&b.id).unwrap();
        let open = s.open_projects().unwrap();
        assert_eq!(open.iter().map(|p| p.id.clone()).collect::<Vec<_>>(), vec![b.id]);
    }


    #[test]
    fn add_folder_and_relocate() {
        let (_d, s) = store();
        let p = open_folder(&s, "/tmp/x/a").unwrap();
        add_folder(&s, &p.id, "/tmp/x/b").unwrap();
        add_folder(&s, &p.id, "/tmp/x/b").unwrap();
        assert_eq!(s.get_project(&p.id).unwrap().unwrap().folders.len(), 2);
        relocate(&s, &p.id, "/tmp/x/a", "/tmp/y/a").unwrap();
        assert_eq!(s.get_project(&p.id).unwrap().unwrap().folders[0], "/tmp/y/a");
    }

    #[test]
    fn web_settings_are_whitelisted_and_validated() {
        assert!(check_web_setting("default_permission_mode", "plan").is_ok());
        assert!(check_web_setting("default_permission_mode", "tutto").is_err());
        assert!(check_web_setting("claude_path", "/tmp/x").is_err());
        assert!(check_web_setting("git_pull_mode", "rebase").is_ok());
        assert!(check_web_setting("git_pull_mode", "--force").is_err());
    }

    #[test]
    fn project_settings_are_per_project_and_validated() {
        let (_d, s) = store();
        assert_eq!(project_setting_get_for(&s, "p1", "github_account").unwrap(), None);
        project_setting_set_for(&s, "p1", "github_account", "octo-work").unwrap();
        assert_eq!(project_setting_get_for(&s, "p1", "github_account").unwrap().as_deref(), Some("octo-work"));
        assert_eq!(project_setting_get_for(&s, "p2", "github_account").unwrap(), None);
        assert!(project_setting_set_for(&s, "p1", "github_account", "--user").is_err());
        assert!(project_setting_set_for(&s, "p1", "claude_path", "/tmp/x").is_err());
        assert!(project_setting_get_for(&s, "p1", "default_permission_mode").is_err());
        assert_eq!(project_setting_key("p1", "github_account").unwrap(), "project:p1:github_account");
    }

    #[test]
    fn branch_reads_git_head() {
        let (d, s) = store();
        let root = d.path().join("repo");
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        let p = open_folder(&s, root.to_str().unwrap()).unwrap();
        let name = |s: &Store| branch(s, &p.id, None).unwrap().map(|b| b.name);
        assert_eq!(name(&s).as_deref(), Some("feature/x"));
        std::fs::write(root.join(".git/HEAD"), "0123456789abcdef0123\n").unwrap();
        assert_eq!(name(&s).as_deref(), Some("0123456"));
        std::fs::remove_dir_all(root.join(".git")).unwrap();
        assert_eq!(name(&s), None);
    }

    #[test]
    fn branch_accepts_a_directory_and_picks_the_deepest_repo() {
        let (d, s) = store();
        let ws = d.path().join("ws");
        for (r, b) in [("a", "dev"), ("b", "main")] {
            std::fs::create_dir_all(ws.join(r).join(".git")).unwrap();
            std::fs::write(ws.join(r).join(".git/HEAD"), format!("ref: refs/heads/{b}\n")).unwrap();
        }
        std::fs::create_dir_all(ws.join("b/src/deep")).unwrap();
        let p = open_folder(&s, ws.to_str().unwrap()).unwrap();
        let root = p.folders[0].clone();
        let got = branch(&s, &p.id, Some(&format!("{root}/b/src/deep"))).unwrap().unwrap();
        assert_eq!((got.repo.as_str(), got.name.as_str()), (format!("{root}/b").as_str(), "main"));
        let got = branch(&s, &p.id, Some(&format!("{root}/a"))).unwrap().unwrap();
        assert_eq!(got.name, "dev");
    }

    #[test]
    fn branch_with_nested_repos_follows_the_active_file() {
        let (d, s) = store();
        let ws = d.path().join("ws");
        for (r, b) in [("a", "dev"), ("b", "main")] {
            std::fs::create_dir_all(ws.join(r).join(".git")).unwrap();
            std::fs::write(ws.join(r).join(".git/HEAD"), format!("ref: refs/heads/{b}\n")).unwrap();
        }
        let p = open_folder(&s, ws.to_str().unwrap()).unwrap();
        let root = p.folders[0].clone();
        // più repository e nessun file: niente
        assert_eq!(branch(&s, &p.id, None).unwrap(), None);
        // file fuori da ogni repository: niente
        assert_eq!(branch(&s, &p.id, Some(&format!("{root}/note.md"))).unwrap(), None);
        let got = branch(&s, &p.id, Some(&format!("{root}/b/src/x.rs"))).unwrap().unwrap();
        assert_eq!((got.repo.as_str(), got.name.as_str()), (format!("{root}/b").as_str(), "main"));
        // un solo repository: il suo, con o senza file
        std::fs::remove_dir_all(ws.join("a")).unwrap();
        crate::git::forget_nested();
        assert_eq!(branch(&s, &p.id, None).unwrap().map(|b| b.name).as_deref(), Some("main"));
    }

    #[test]
    fn branch_with_one_repo_requires_containment_when_a_path_is_given() {
        let (d, s) = store();
        let ws = d.path().join("ws");
        std::fs::create_dir_all(ws.join("api/.git")).unwrap();
        std::fs::write(ws.join("api/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::create_dir_all(ws.join("api/src")).unwrap();
        std::fs::create_dir_all(ws.join("docs")).unwrap();
        crate::git::forget_nested();
        let p = open_folder(&s, ws.to_str().unwrap()).unwrap();
        let root = p.folders[0].clone();
        assert_eq!(branch(&s, &p.id, Some(&format!("{root}/docs"))).unwrap(), None);
        assert_eq!(branch(&s, &p.id, Some(&format!("{root}/api-old"))).unwrap(), None);
        assert_eq!(branch(&s, &p.id, Some(&format!("{root}/api/src"))).unwrap().map(|b| b.name).as_deref(), Some("main"));
        assert_eq!(branch(&s, &p.id, None).unwrap().map(|b| b.name).as_deref(), Some("main"));
    }
}
