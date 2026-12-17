//! Copia, spostamento e duplicazione dall'albero dei file, e appunti condivisi con il Finder. Mai sovrascrivere: un
//! nome già preso diventa «nome copia». La pagina non passa mai percorsi esterni: le sorgenti di «Incolla» le legge
//! il core dagli appunti, e il «Taglia» vive qui finché gli appunti non cambiano.
use crate::fs_tree::{movable_path, mutable_path, roots_for_label, FsError};
use crate::store::Store;
use serde::Serialize;
use std::ffi::OsStr;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State, Webview};

type Res<T> = Result<T, FsError>;

fn err(message: impl Into<String>) -> FsError {
    FsError::new("io", message)
}

// ---------- nomi ----------

/// «nome.ts» → «nome copia.ts», «nome copia 2.ts»…; una copia di «nome copia.ts» continua la stessa numerazione.
pub(crate) fn copy_name(name: &str, is_dir: bool, n: usize) -> String {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 && !is_dir => name.split_at(i),
        _ => (name, ""),
    };
    let base = match stem.rsplit_once(" copia") {
        Some((b, rest)) if !b.is_empty() && (rest.is_empty() || rest.strip_prefix(' ').is_some_and(|d| !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit()))) => b,
        _ => stem,
    };
    if n == 1 { format!("{base} copia{ext}") } else { format!("{base} copia {n}{ext}") }
}

fn taken(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

/// Percorsi liberi in `dir` per `name`, dal nome originale in poi.
fn candidates<'a>(dir: &'a Path, name: &'a OsStr, is_dir: bool) -> impl Iterator<Item = PathBuf> + 'a {
    std::iter::once(dir.join(name))
        .chain((1..10_000).map(move |n| dir.join(copy_name(&name.to_string_lossy(), is_dir, n))))
        .filter(|p| !taken(p))
}

// ---------- operazioni sul disco ----------

fn check_target(from: &Path, dir: &Path, is_dir: bool) -> Res<()> {
    if !dir.is_dir() {
        return Err(err("la destinazione non è una cartella"));
    }
    if is_dir {
        let (a, b) = (from.canonicalize()?, dir.canonicalize()?);
        if b.starts_with(&a) {
            return Err(err("una cartella non può finire dentro se stessa"));
        }
    }
    Ok(())
}

/// Copia il contenuto di `from` in `to`, che è nuovo (file o cartella appena creati). I link restano link.
fn fill(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(from)?;
    if meta.is_dir() {
        for e in std::fs::read_dir(from)? {
            let e = e?;
            let (src, dst) = (e.path(), to.join(e.file_name()));
            let kind = e.file_type()?;
            if kind.is_symlink() {
                std::os::unix::fs::symlink(std::fs::read_link(&src)?, &dst)?;
            } else {
                if kind.is_dir() {
                    std::fs::create_dir(&dst)?;
                }
                fill(&src, &dst)?;
            }
        }
        // alla fine: una cartella in sola lettura non accetterebbe i suoi file
        return std::fs::set_permissions(to, meta.permissions());
    }
    if !meta.is_file() {
        return Err(std::io::Error::other("file speciale: non si può copiare"));
    }
    std::fs::copy(from, to).map(drop)
}

/// Toglie una copia rimasta a metà, creata da qui; le cartelle in sola lettura copiate tornano scrivibili per svuotarle.
fn discard_partial(to: &Path) {
    fn unlock(dir: &Path) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if e.file_type().is_ok_and(|t| t.is_dir()) {
                unlock(&e.path());
            }
        }
    }
    if std::fs::symlink_metadata(to).is_ok_and(|m| m.is_dir()) {
        unlock(to);
        let _ = std::fs::remove_dir_all(to);
    } else {
        let _ = std::fs::remove_file(to);
    }
}

/// Rinomina solo se `to` non esiste (deciso dal sistema, non da un controllo prima): altrimenti `AlreadyExists`.
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(std::io::Error::other);
    let (a, b) = (c(from)?, c(to)?);
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    // dischi che non hanno la rinomina esclusiva (es. alcuni di rete)
    if e.raw_os_error() == Some(libc::ENOTSUP) || e.raw_os_error() == Some(libc::EINVAL) {
        return if taken(to) { Err(ErrorKind::AlreadyExists.into()) } else { std::fs::rename(from, to) };
    }
    Err(e)
}

/// Copia `from` (file, cartella o link) dentro `dir`, con un nome libero. Se fallisce a metà toglie la copia parziale.
pub fn copy_into(from: &Path, dir: &Path) -> Res<PathBuf> {
    let name = from.file_name().ok_or_else(|| err("percorso non valido"))?;
    let meta = std::fs::symlink_metadata(from)?;
    check_target(from, dir, meta.is_dir())?;
    for to in candidates(dir, name, meta.is_dir()) {
        // il posto si occupa in modo esclusivo: se nel frattempo il nome è stato preso, si passa al successivo
        let made = if meta.is_symlink() {
            std::os::unix::fs::symlink(std::fs::read_link(from)?, &to)
        } else if meta.is_dir() {
            std::fs::create_dir(&to)
        } else {
            std::fs::OpenOptions::new().write(true).create_new(true).open(&to).map(drop)
        };
        match made {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
            Ok(()) if meta.is_symlink() => return Ok(to),
            Ok(()) => {}
        }
        if let Err(e) = fill(from, &to) {
            discard_partial(&to);
            return Err(e.into());
        }
        return Ok(to);
    }
    Err(err("nessun nome libero"))
}

/// Sposta `from` dentro `dir`, con un nome libero; già lì = niente da fare. Su un altro disco: copia, poi l'originale
/// va nel Cestino.
pub fn move_into(from: &Path, dir: &Path, trash: &dyn Fn(&Path) -> Res<()>) -> Res<PathBuf> {
    let name = from.file_name().ok_or_else(|| err("percorso non valido"))?;
    let is_dir = std::fs::symlink_metadata(from)?.is_dir();
    if from.parent() == Some(dir) {
        return Ok(from.to_path_buf());
    }
    check_target(from, dir, is_dir)?;
    for to in candidates(dir, name, is_dir) {
        match rename_new(from, &to) {
            Ok(()) => return Ok(to),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) if e.kind() == ErrorKind::CrossesDevices => {
                let to = copy_into(from, dir)?;
                trash(from)?;
                return Ok(to);
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(err("nessun nome libero"))
}

// ---------- appunti ----------

/// Appunti di sistema, limitati ai file (finti nei test).
pub trait FileClipboard: Send + Sync {
    /// Sostituisce gli appunti con questi file; restituisce il nuovo `changeCount`.
    fn write(&self, paths: &[PathBuf]) -> Result<i64, String>;
    /// Sostituisce gli appunti con del testo; restituisce il nuovo `changeCount`.
    fn write_text(&self, text: &str) -> Result<i64, String>;
    fn change_count(&self) -> i64;
    /// Ci sono file? Guarda solo i tipi, senza leggere il contenuto.
    fn has_files(&self) -> bool;
    fn files(&self) -> Vec<PathBuf>;
    fn clear(&self);
}

struct CutFiles {
    count: i64,
    label: String,
    paths: Vec<String>,
}

/// File tagliati, validi finché il `changeCount` degli appunti resta quello del taglio.
#[derive(Default)]
pub struct Cut(Mutex<Option<CutFiles>>);

#[derive(Debug, PartialEq, Serialize)]
pub struct ClipState {
    pub files: bool,
    /// Percorsi tagliati da questa finestra e non ancora incollati (sbiaditi nell'albero).
    pub cut: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Placed {
    pub from: String,
    pub to: String,
    pub moved: bool,
}

/// Esito di un'operazione su più file: ciò che è riuscito resta, `error` dice il primo che non lo è.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct PlaceResult {
    pub items: Vec<Placed>,
    pub error: Option<String>,
    /// Avviato un trasferimento (elementi di un server incollati qui): il suo id, avanzamento su `ssh:transfer`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<String>,
}

impl PlaceResult {
    pub(crate) fn fail(&mut self, from: &str, e: FsError) {
        let name = from.rsplit('/').next().unwrap_or(from);
        self.error.get_or_insert_with(|| format!("«{name}»: {}", e.message));
    }
}

/// La voce dell'albero com'è (un link simbolico resta il link, non la sua destinazione), dentro il progetto.
fn readable_entry(store: &Store, label: &str, path: &str) -> Res<PathBuf> {
    crate::fs_tree::entry_inside(&roots_for_label(store, label)?, Path::new(path))
}

pub fn clipboard_write(store: &Store, label: &str, cb: &dyn FileClipboard, cut: &Cut, paths: Vec<String>, is_cut: bool) -> Res<()> {
    if paths.is_empty() {
        return Err(err("nessun file selezionato"));
    }
    let files = paths
        .iter()
        .map(|p| if is_cut { movable_path(store, label, p) } else { readable_entry(store, label, p) })
        .collect::<Res<Vec<_>>>()?;
    let mut state = crate::lock(&cut.0);
    let count = cb.write(&files).map_err(err)?;
    *state = is_cut.then(|| CutFiles { count, label: label.into(), paths });
    Ok(())
}

/// Prende i file tagliati da questa finestra se gli appunti sono ancora quelli del taglio (per incollarli altrove,
/// per esempio su un server): da qui in poi non sono più «tagliati».
pub fn take_cut(label: &str, cb: &dyn FileClipboard, cut: &Cut) -> Vec<String> {
    let mut state = crate::lock(&cut.0);
    match state.as_ref() {
        Some(c) if c.label == label && c.count == cb.change_count() => state.take().map(|c| c.paths).unwrap_or_default(),
        _ => vec![],
    }
}

pub fn clipboard_state(label: &str, cb: &dyn FileClipboard, cut: &Cut) -> ClipState {
    let state = crate::lock(&cut.0);
    let cut = state.as_ref().filter(|c| c.label == label && c.count == cb.change_count()).map(|c| c.paths.clone()).unwrap_or_default();
    ClipState { files: cb.has_files(), cut }
}

/// Incolla in `dir`: sposta i file tagliati, altrimenti copia quelli negli appunti (anche dal Finder).
pub fn paste(store: &Store, label: &str, cb: &dyn FileClipboard, cut: &Cut, dir: &str, trash: &dyn Fn(&Path) -> Res<()>) -> Res<PlaceResult> {
    let target = mutable_path(store, label, dir)?;
    let shown = |p: &Path| Path::new(dir).join(p.file_name().unwrap_or_default()).to_string_lossy().into_owned();
    // occupato per tutta l'operazione: due «Incolla» di seguito non spostano due volte gli stessi file
    let mut state = crate::lock(&cut.0);
    let mut out = PlaceResult::default();
    if let Some(c) = state.take().filter(|c| c.count == cb.change_count()) {
        let mut left = Vec::new();
        for p in &c.paths {
            // ricontrollato adesso, con i permessi della finestra da cui è stato tagliato
            match movable_path(store, &c.label, p).and_then(|f| move_into(&f, &target, trash)) {
                Ok(to) => out.items.push(Placed { from: p.clone(), to: shown(&to), moved: true }),
                Err(e) => {
                    out.fail(p, e);
                    left.push(p.clone());
                }
            }
        }
        if left.is_empty() {
            // se intanto l'utente ha copiato altro, quello resta
            if cb.change_count() == c.count {
                cb.clear();
            }
        } else {
            *state = Some(CutFiles { paths: left, ..c });
        }
        return Ok(out);
    }
    let files = cb.files();
    if files.is_empty() {
        return Err(err("Negli appunti non ci sono file"));
    }
    for f in files {
        let from = f.to_string_lossy().into_owned();
        match copy_into(&f, &target) {
            Ok(to) => out.items.push(Placed { from, to: shown(&to), moved: false }),
            Err(e) => out.fail(&from, e),
        }
    }
    Ok(out)
}

/// Copia ogni voce accanto all'originale.
pub fn duplicate(store: &Store, label: &str, paths: &[String]) -> Res<PlaceResult> {
    let files = paths.iter().map(|p| movable_path(store, label, p)).collect::<Res<Vec<_>>>()?;
    let mut out = PlaceResult::default();
    for (p, f) in paths.iter().zip(files) {
        let parent = f.parent().unwrap_or(Path::new("/"));
        match copy_into(&f, parent) {
            Ok(to) => {
                let shown = Path::new(p).with_file_name(to.file_name().unwrap_or_default());
                out.items.push(Placed { from: p.clone(), to: shown.to_string_lossy().into_owned(), moved: false });
            }
            Err(e) => out.fail(p, e),
        }
    }
    Ok(out)
}

/// Appunti di macOS. `NSPasteboard` si usa dal thread principale: chiamare solo da un altro thread.
pub struct SystemClipboard(pub AppHandle);

mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use std::path::PathBuf;

    pub fn write(pb: &NSPasteboard, paths: &[PathBuf]) -> Result<i64, String> {
        let urls: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
            paths.iter().map(|p| ProtocolObject::from_retained(NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy())))).collect();
        pb.clearContents();
        if !pb.writeObjects(&NSArray::from_retained_slice(&urls)) {
            return Err("gli appunti non hanno accettato i file".into());
        }
        Ok(pb.changeCount() as i64)
    }

    pub fn write_text(pb: &NSPasteboard, text: &str) -> Result<i64, String> {
        pb.clearContents();
        if !pb.setString_forType(&NSString::from_str(text), unsafe { objc2_app_kit::NSPasteboardTypeString }) {
            return Err("gli appunti non hanno accettato il testo".into());
        }
        Ok(pb.changeCount() as i64)
    }

    pub fn has_files(pb: &NSPasteboard) -> bool {
        let kind = unsafe { NSPasteboardTypeFileURL };
        pb.types().is_some_and(|t| t.containsObject(kind))
    }

    pub fn files(pb: &NSPasteboard) -> Vec<PathBuf> {
        let kind = unsafe { NSPasteboardTypeFileURL };
        let Some(items) = pb.pasteboardItems() else { return vec![] };
        items
            .iter()
            .filter_map(|i| i.stringForType(kind))
            .filter_map(|s| NSURL::URLWithString(&s))
            // il Finder può dare un riferimento (`file:///.file/id=…`) invece del percorso
            .filter_map(|u| u.filePathURL())
            .filter_map(|u| u.path())
            .map(|p| PathBuf::from(p.to_string()))
            .collect()
    }
}

impl SystemClipboard {
    fn on_main<T: Send + 'static>(&self, f: impl FnOnce(&objc2_app_kit::NSPasteboard) -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.0
            .run_on_main_thread(move || {
                let _ = tx.send(f(&objc2_app_kit::NSPasteboard::generalPasteboard()));
            })
            .ok()?;
        rx.recv().ok()
    }
}

impl FileClipboard for SystemClipboard {
    fn write(&self, paths: &[PathBuf]) -> Result<i64, String> {
        let paths = paths.to_vec();
        self.on_main(move |pb| mac::write(pb, &paths)).unwrap_or_else(|| Err("appunti non disponibili".into()))
    }
    fn write_text(&self, text: &str) -> Result<i64, String> {
        let text = text.to_string();
        self.on_main(move |pb| mac::write_text(pb, &text)).unwrap_or_else(|| Err("appunti non disponibili".into()))
    }
    fn change_count(&self) -> i64 {
        self.on_main(|pb| pb.changeCount() as i64).unwrap_or(-1)
    }
    fn has_files(&self) -> bool {
        self.on_main(mac::has_files).unwrap_or(false)
    }
    fn files(&self) -> Vec<PathBuf> {
        self.on_main(mac::files).unwrap_or_default()
    }
    fn clear(&self) {
        let _ = self.on_main(|pb| {
            pb.clearContents();
        });
    }
}

// ---------- comandi ----------

async fn off_main<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| err(e.to_string()))?
}

/// Copia o taglia: mette le voci negli appunti di sistema (leggibili anche dal Finder).
#[tauri::command]
pub async fn fs_clipboard_write(app: AppHandle, window: Webview, store: State<'_, Store>, state: State<'_, Arc<Cut>>, paths: Vec<String>, cut: bool) -> Res<()> {
    let (store, state, label) = (store.inner().clone(), state.inner().clone(), window.label().to_string());
    off_main(move || clipboard_write(&store, &label, &SystemClipboard(app), &state, paths, cut)).await
}

#[tauri::command]
pub async fn fs_clipboard_state(app: AppHandle, window: Webview, state: State<'_, Arc<Cut>>, remote: State<'_, Arc<crate::ssh::clip::RemoteClip>>) -> Res<ClipState> {
    let (state, remote, label) = (state.inner().clone(), remote.inner().clone(), window.label().to_string());
    off_main(move || {
        let cb = SystemClipboard(app);
        let mut st = clipboard_state(&label, &cb, &state);
        // elementi di un server copiati da questa finestra: «Incolla» li scarica qui
        st.files |= remote.current(&cb, &label).is_some();
        Ok(st)
    })
    .await
}

#[tauri::command]
pub async fn fs_paste(
    app: AppHandle,
    window: Webview,
    store: State<'_, Store>,
    state: State<'_, Arc<Cut>>,
    remote: State<'_, Arc<crate::ssh::clip::RemoteClip>>,
    dir: String,
) -> Res<PlaceResult> {
    let (store, state, remote, label) = (store.inner().clone(), state.inner().clone(), remote.inner().clone(), window.label().to_string());
    off_main(move || {
        // gli appunti remoti valgono solo se sono l'ultima copia: allora si scarica dal server
        if let Some(r) = crate::ssh::clip::paste_into_project(&app, &window, &remote, &dir) {
            return r;
        }
        paste(&store, &label, &SystemClipboard(app), &state, &dir, &crate::fs_tree::trash_path)
    })
    .await
}

#[tauri::command]
pub async fn fs_duplicate(window: Webview, store: State<'_, Store>, paths: Vec<String>) -> Res<PlaceResult> {
    let (store, label) = (store.inner().clone(), window.label().to_string());
    off_main(move || duplicate(&store, &label, &paths)).await
}

/// Mostra la voce nel Finder, selezionata.
#[tauri::command]
pub async fn fs_reveal(app: AppHandle, window: Webview, store: State<'_, Store>, path: String) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let p = readable_entry(&store, window.label(), &path)?;
    app.opener().reveal_item_in_dir(p).map_err(|e| err(e.to_string()))
}

#[cfg(test)]
mod tests;
