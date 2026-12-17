//! Copia, taglia e incolla dei file di un server. Gli «appunti remoti» vivono nel core e valgono finché gli appunti di
//! sistema restano quelli scritti alla copia (lì finiscono i percorsi come testo): così vale sempre l'ultima copia,
//! che sia di un server, del progetto o del Finder. Sullo stesso server copia e spostamento sono comandi sul server;
//! verso un altro server o verso il Mac sono trasferimenti (`transfer`), con l'originale tolto solo a lavoro riuscito.
use super::fs::{self as rfs, Runner};
use crate::fs_ops::{Cut, FileClipboard, PlaceResult, Placed};
use crate::fs_tree::FsError;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq)]
pub struct RemoteCopy {
    pub count: i64,
    pub label: String,
    pub server_id: String,
    pub paths: Vec<String>,
    pub cut: bool,
}

#[derive(Default)]
pub struct RemoteClip(Mutex<Option<RemoteCopy>>);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteClipState {
    /// Server degli elementi copiati o tagliati da questa finestra (ancora validi), altrimenti nessuno.
    pub server_id: Option<String>,
    pub paths: Vec<String>,
    pub cut: bool,
    /// Negli appunti di sistema ci sono file (del progetto o del Finder): si possono caricare.
    pub files: bool,
}

impl RemoteClip {
    fn valid<'a>(c: &'a Option<RemoteCopy>, cb: &dyn FileClipboard, label: &str) -> Option<&'a RemoteCopy> {
        c.as_ref().filter(|c| c.label == label && c.count == cb.change_count())
    }

    pub fn write(&self, cb: &dyn FileClipboard, label: &str, server_id: &str, paths: Vec<String>, cut: bool) -> Result<(), String> {
        if paths.is_empty() {
            return Err("nessun elemento selezionato".into());
        }
        let mut st = crate::lock(&self.0);
        let count = cb.write_text(&paths.join("\n"))?;
        *st = Some(RemoteCopy { count, label: label.into(), server_id: server_id.into(), paths, cut });
        Ok(())
    }

    pub fn current(&self, cb: &dyn FileClipboard, label: &str) -> Option<RemoteCopy> {
        Self::valid(&crate::lock(&self.0), cb, label).cloned()
    }

    pub fn state(&self, cb: &dyn FileClipboard, label: &str) -> RemoteClipState {
        let c = self.current(cb, label);
        RemoteClipState {
            server_id: c.as_ref().map(|c| c.server_id.clone()),
            paths: c.as_ref().map(|c| c.paths.clone()).unwrap_or_default(),
            cut: c.as_ref().is_some_and(|c| c.cut),
            files: cb.has_files(),
        }
    }

    /// Gli elementi da incollare; un taglio si consuma (due «Incolla» di seguito non spostano due volte).
    pub fn take_for_paste(&self, cb: &dyn FileClipboard, label: &str) -> Option<RemoteCopy> {
        let mut st = crate::lock(&self.0);
        let c = Self::valid(&st, cb, label)?.clone();
        if c.cut {
            *st = None;
        }
        Some(c)
    }

    /// Il server è stato modificato o eliminato: ciò che era stato copiato da lì non vale più (stesso id, altro host).
    pub fn forget(&self, server_id: &str) {
        let mut st = crate::lock(&self.0);
        if st.as_ref().is_some_and(|c| c.server_id == server_id) {
            *st = None;
        }
    }

    /// Rimette tagliati gli elementi non spostati, se intanto gli appunti non sono cambiati.
    pub fn restore(&self, c: RemoteCopy, cb: &dyn FileClipboard) {
        let mut st = crate::lock(&self.0);
        if !c.paths.is_empty() && c.count == cb.change_count() && st.is_none() {
            *st = Some(c);
        }
    }
}

/// Cosa fa «Incolla» in una cartella del server `server_id`.
#[derive(Debug)]
pub enum Paste {
    Same { paths: Vec<String>, cut: bool },
    Other { from: String, paths: Vec<String>, cut: bool },
    /// File del Mac negli appunti; `cut` = quelli tagliati dall'albero del progetto (vanno nel Cestino a fine lavoro).
    Upload { files: Vec<PathBuf>, cut: Vec<String> },
    Empty,
}

pub fn plan_paste(clip: &RemoteClip, cb: &dyn FileClipboard, cut: &Cut, label: &str, server_id: &str) -> Paste {
    if let Some(c) = clip.take_for_paste(cb, label) {
        return if c.server_id == server_id {
            Paste::Same { paths: c.paths, cut: c.cut }
        } else {
            Paste::Other { from: c.server_id, paths: c.paths, cut: c.cut }
        };
    }
    let files = cb.files();
    if files.is_empty() {
        return Paste::Empty;
    }
    Paste::Upload { files, cut: crate::fs_ops::take_cut(label, cb, cut) }
}

fn name_of(p: &str) -> &str {
    p.trim_end_matches('/').rsplit('/').next().unwrap_or(p)
}

/// Copia (o sposta) ogni elemento in `dir` sullo stesso server; restituisce l'esito e gli elementi non riusciti.
pub fn place_all(r: Runner, paths: &[String], dir: &str, cut: bool) -> (PlaceResult, Vec<String>) {
    let mut out = PlaceResult::default();
    let mut left = Vec::new();
    for p in paths {
        let res = if cut { rfs::move_into(r, p, dir) } else { rfs::copy_into(r, p, dir) };
        match res {
            Ok(to) => out.items.push(Placed { from: p.clone(), to, moved: cut }),
            Err(e) => {
                out.fail(p, e);
                left.push(p.clone());
            }
        }
    }
    (out, left)
}

/// Copia ogni elemento accanto all'originale.
pub fn duplicate_all(r: Runner, paths: &[String]) -> PlaceResult {
    let mut out = PlaceResult::default();
    for p in paths {
        let t = p.trim_end_matches('/');
        let parent = match t.rfind('/') {
            Some(0) => "/",
            Some(i) => &t[..i],
            None => t,
        };
        match rfs::copy_into(r, p, parent) {
            Ok(to) => out.items.push(Placed { from: p.clone(), to, moved: false }),
            Err(e) => out.fail(p, e),
        }
    }
    out
}

/// Toglie gli originali di uno spostamento riuscito verso un altro posto (nessun dialogo: l'utente ha tagliato).
/// Mai `/`, la home (lo script), né percorsi con `.` o `..`.
pub fn remove_remote(r: Runner, paths: &[String]) -> Result<(), String> {
    for p in paths {
        rfs::validate_path(p).map_err(|e| e.message)?;
        if p.split('/').any(|c| c == ".." || c == ".") || p.trim_end_matches('/').is_empty() {
            return Err(format!("«{}»: percorso non valido", rfs::sanitize_display(name_of(p))));
        }
        let out = r(rfs::DELETE_SCRIPT, &[p.trim_end_matches('/')], None)?;
        if out.status != 0 {
            return Err(format!("«{}» non eliminato sul server", rfs::sanitize_display(name_of(p))));
        }
    }
    Ok(())
}

/// Nessun originale contiene la cartella di destinazione (a percorsi reali, controllati sul server degli originali): lo
/// stesso server configurato due volte sembra «un altro server», e togliere l'originale toglierebbe anche la copia.
pub fn check_not_nested(r: Runner, sources: &[String], dir: &str) -> Result<(), FsError> {
    for p in sources {
        if rfs::nested(r, p, dir)? {
            return Err(fs_err(format!("«{}»: la destinazione è dentro l'originale (stesso server?)", rfs::sanitize_display(name_of(p)))));
        }
    }
    Ok(())
}

/// `remove_remote` dopo un nuovo controllo che la destinazione non stia dentro un originale.
pub fn remove_moved(r: Runner, sources: &[String], dir: &str) -> Result<(), String> {
    check_not_nested(r, sources, dir).map_err(|e| e.message)?;
    remove_remote(r, sources)
}

fn fs_err(e: impl Into<String>) -> FsError {
    FsError::new("io", e)
}

// ---------- comandi ----------

use super::transfer::{self, relay, with_after, Request, EVENT_GAP};

/// Copie, spostamenti ed eliminazioni sul server possono durare: non il limite di 60 s dei comandi brevi.
pub const LONG: std::time::Duration = std::time::Duration::from_secs(30 * 60);
use crate::fs_ops::SystemClipboard;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State, Webview};

/// Copia o taglia elementi del server negli appunti remoti (e i percorsi, come testo, in quelli di sistema).
#[tauri::command]
pub async fn ssh_clipboard_write(app: AppHandle, window: Webview, clip: State<'_, Arc<RemoteClip>>, id: String, paths: Vec<String>, cut: bool) -> Result<(), FsError> {
    let (clip, label, handle) = (clip.inner().clone(), window.label().to_string(), app.clone());
    super::remote(app, window, id.clone(), move |_, r| {
        let mut resolved = Vec::new();
        for p in &paths {
            let p = rfs::resolve(r, p)?;
            if p.trim_end_matches('/').is_empty() {
                return Err(fs_err("la radice non si può copiare"));
            }
            resolved.push(p);
        }
        clip.write(&SystemClipboard(handle), &label, &id, resolved, cut).map_err(fs_err)
    })
    .await
}

#[tauri::command]
pub async fn ssh_clipboard_state(app: AppHandle, window: Webview, clip: State<'_, Arc<RemoteClip>>) -> Result<RemoteClipState, FsError> {
    super::trusted_store(&app, &window).map_err(fs_err)?;
    let (clip, label) = (clip.inner().clone(), window.label().to_string());
    tauri::async_runtime::spawn_blocking(move || clip.state(&SystemClipboard(app), &label)).await.map_err(|e| fs_err(e.to_string()))
}

/// Cartella privata per il passaggio tra due server.
fn scratch(app: &AppHandle) -> PathBuf {
    app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("relay")
}

/// Incolla in `dir` sul server `id`: elementi di questo server (copia o sposta sul server), di un altro server
/// (passaggio dal Mac) o file del Mac negli appunti (caricamento, letti qui: la pagina non passa percorsi locali).
#[tauri::command]
pub async fn ssh_paste(
    app: AppHandle,
    window: Webview,
    clip: State<'_, Arc<RemoteClip>>,
    cut: State<'_, Arc<Cut>>,
    id: String,
    dir: String,
) -> Result<PlaceResult, FsError> {
    let (clip, cut, label) = (clip.inner().clone(), cut.inner().clone(), window.label().to_string());
    let (p, store) = transfer::prepare(&app, &window, &id).map_err(fs_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        let run = |s: &str, a: &[&str], i: Option<Vec<u8>>| p.conns.run_with_timeout(&p.server, s, a, i, LONG);
        let dir = rfs::resolve(&run, &dir)?;
        let cb = SystemClipboard(app.clone());
        match plan_paste(&clip, &cb, &cut, &label, &id) {
            Paste::Empty => Err(fs_err("Negli appunti non ci sono file")),
            Paste::Same { paths, cut: is_cut } => {
                let count = cb.change_count();
                let (out, left) = place_all(&run, &paths, &dir, is_cut);
                if is_cut {
                    clip.restore(RemoteCopy { count, label: label.clone(), server_id: id.clone(), paths: left, cut: true }, &cb);
                }
                Ok(out)
            }
            Paste::Other { from, paths, cut: is_cut } => {
                let src = super::find_server(&store, super::read_user_config().as_deref(), &from).map_err(fs_err)?;
                if is_cut {
                    let on_src = |s: &str, a: &[&str], i: Option<Vec<u8>>| p.conns.run(&src, s, a, i);
                    check_not_nested(&on_src, &paths, &dir)?;
                }
                let from_t = transfer::SshTransport { conns: p.conns.clone(), server: src };
                let to_t = transfer::SshTransport { conns: p.conns.clone(), server: p.server.clone() };
                let tmp = scratch(&app);
                let tid = transfer::start_job(&app, &p.project_id, move |tid, cancel, emit| {
                    let go = |e: &dyn Fn(transfer::TransferEvent)| relay(tid, &from_t, &to_t, &paths, &dir, &tmp, cancel, e, EVENT_GAP);
                    if is_cut {
                        let gone = || remove_moved(&|s: &str, a: &[&str], i: Option<Vec<u8>>| from_t.conns.run_with_timeout(&from_t.server, s, a, i, LONG), &paths, &dir);
                        with_after(emit, &go, &gone);
                    } else {
                        go(emit);
                    }
                });
                Ok(PlaceResult { transfer: Some(tid), ..Default::default() })
            }
            Paste::Upload { files, cut: local_cut } => {
                let to_t = transfer::SshTransport { conns: p.conns.clone(), server: p.server.clone() };
                let req = Request::Upload { sources: files, remote_dir: dir, fresh: true };
                let tid = transfer::start_job(&app, &p.project_id, move |tid, cancel, emit| {
                    let go = |e: &dyn Fn(transfer::TransferEvent)| transfer::execute(tid, &req, &to_t, cancel, e, EVENT_GAP);
                    if local_cut.is_empty() {
                        go(emit);
                    } else {
                        let gone = || {
                            for f in &local_cut {
                                crate::fs_tree::movable_path(&store, &label, f)
                                    .and_then(|f| crate::fs_tree::trash_path(&f))
                                    .map_err(|e| format!("«{}»: {}", name_of(f), e.message))?;
                            }
                            Ok(())
                        };
                        with_after(emit, &go, &gone);
                    }
                });
                Ok(PlaceResult { transfer: Some(tid), ..Default::default() })
            }
        }
    })
    .await
    .map_err(|e| fs_err(e.to_string()))?
}

/// «Incolla» nell'albero del progetto quando gli appunti remoti sono validi: scarica in `dir` (dentro il progetto,
/// scrivibile) con nomi liberi; un taglio toglie gli originali sul server a lavoro riuscito. `None` = niente di remoto.
pub fn paste_into_project(app: &AppHandle, window: &Webview, clip: &RemoteClip, dir: &str) -> Option<Result<PlaceResult, FsError>> {
    let cb = SystemClipboard(app.clone());
    let label = window.label().to_string();
    clip.current(&cb, &label)?;
    Some((|| {
        let store = app.state::<crate::store::Store>().inner().clone();
        let target = crate::fs_tree::mutable_path(&store, &label, dir)?;
        if !target.is_dir() {
            return Err(fs_err("la destinazione non è una cartella"));
        }
        let c = clip.take_for_paste(&cb, &label).ok_or_else(|| fs_err("Negli appunti non ci sono file"))?;
        let (p, _) = transfer::prepare(app, window, &c.server_id).map_err(fs_err)?;
        let t = transfer::SshTransport { conns: p.conns.clone(), server: p.server.clone() };
        let req = Request::Download { sources: c.paths.clone(), local_dir: target, fresh: true };
        let tid = transfer::start_job(app, &p.project_id, move |tid, cancel, emit| {
            let go = |e: &dyn Fn(transfer::TransferEvent)| transfer::execute(tid, &req, &t, cancel, e, EVENT_GAP);
            if c.cut {
                let gone = || remove_remote(&|s: &str, a: &[&str], i: Option<Vec<u8>>| t.conns.run_with_timeout(&t.server, s, a, i, LONG), &c.paths);
                with_after(emit, &go, &gone);
            } else {
                go(emit);
            }
        });
        Ok(PlaceResult { transfer: Some(tid), ..Default::default() })
    })())
}

/// Copia ogni elemento accanto all'originale, sul server.
#[tauri::command]
pub async fn ssh_duplicate(app: AppHandle, window: Webview, id: String, paths: Vec<String>) -> Result<PlaceResult, FsError> {
    let (p, _) = transfer::prepare(&app, &window, &id).map_err(fs_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        let r = |s: &str, a: &[&str], i: Option<Vec<u8>>| p.conns.run_with_timeout(&p.server, s, a, i, LONG);
        let resolved = paths.iter().map(|x| rfs::resolve(&r, x)).collect::<Result<Vec<_>, _>>()?;
        Ok(duplicate_all(&r, &resolved))
    })
    .await
    .map_err(|e| fs_err(e.to_string()))?
}

#[cfg(test)]
mod tests;
