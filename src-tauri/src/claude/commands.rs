//! Comandi Tauri del motore delle conversazioni: involucri sottili attorno a `Engine`, eseguiti fuori dal
//! thread principale e confinati al progetto della finestra chiamante.
use super::delete::{dialog_message, DeleteOutcome, DeletePrompts, SystemTrasher, BTN_CANCEL, BTN_TRASH, DIALOG_TITLE};
use super::engine::{ClaudeCheck, Engine, StartOpts};
use super::sessions::MetaCache;
use super::protocol::ClaudeEvent;
use crate::projects::window_project_id;
use crate::store::Result;
use tauri::{AppHandle, Manager, Webview};

/// Esegue `f` fuori dal thread principale con il motore e il progetto della finestra chiamante.
async fn with_engine<T: Send + 'static>(
    app: AppHandle,
    window: Webview,
    f: impl FnOnce(&Engine, &str) -> Result<T> + Send + 'static,
) -> Result<T> {
    let project_id = window_project_id(&window)?;
    let engine = app.state::<Engine>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(&engine, &project_id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn claude_check(app: AppHandle) -> Result<ClaudeCheck> {
    let engine = app.state::<Engine>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.claude_check()).await.map_err(|e| e.to_string())
}

/// Elenco dei modelli della CLI, per aggiornare il selettore all'avvio; `null` se la CLI manca o non risponde.
#[tauri::command]
pub async fn claude_models(app: AppHandle) -> Result<Option<serde_json::Value>> {
    let engine = app.state::<Engine>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.models()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn conv_start(app: AppHandle, window: Webview, project_id: String, opts: Option<StartOpts>) -> Result<String> {
    with_engine(app, window, move |e, pid| {
        if pid != project_id {
            return Err("progetto non della finestra chiamante".into());
        }
        e.start(pid, opts.unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn conv_send(app: AppHandle, window: Webview, session_id: String, text: String, file_paths: Vec<String>) -> Result<()> {
    with_engine(app, window, move |e, pid| {
        e.user_sending(pid, &session_id)?;
        e.send(pid, &session_id, &text, &file_paths)
    })
    .await
}

/// Regola dei limiti d'uso della conversazione e ultima lettura dei limiti (per la pagina all'apertura).
#[tauri::command]
pub async fn limits_state(app: AppHandle, window: Webview, session_id: String) -> Result<serde_json::Value> {
    let limits = app.state::<std::sync::Arc<crate::limits::controller::Limits>>().inner().clone();
    with_engine(app, window, move |e, pid| {
        e.check_owned(pid, &session_id)?;
        Ok(serde_json::json!({ "sessionId": session_id, "rule": limits.rule(&session_id), "usage": limits.cached() }))
    })
    .await
}

/// Toglie la regola dei limiti d'uso della conversazione (✕ sull'etichetta).
#[tauri::command]
pub async fn limits_rule_clear(app: AppHandle, window: Webview, session_id: String) -> Result<()> {
    let limits = app.state::<std::sync::Arc<crate::limits::controller::Limits>>().inner().clone();
    with_engine(app, window, move |e, pid| {
        e.check_owned(pid, &session_id)?;
        limits.clear_rule(&session_id);
        Ok(())
    })
    .await
}

/// «Riprendi ora»: come scrivere alla conversazione in pausa (la regola resta sospesa fino all'azzeramento), più il
/// messaggio a Claude di continuare.
#[tauri::command]
pub async fn limits_resume(app: AppHandle, window: Webview, session_id: String) -> Result<()> {
    with_engine(app, window, move |e, pid| {
        e.user_sending(pid, &session_id)?;
        e.send(pid, &session_id, "[Code Art] L'utente ti chiede di riprendere: continua il lavoro da dove ti eri fermato.", &[])
    })
    .await
}

/// Riscrive un messaggio già inviato (vedi `Engine::edit`); `Some(id)` se la conversazione è ripartita in una nuova.
#[tauri::command]
pub async fn conv_edit(
    app: AppHandle,
    window: Webview,
    session_id: String,
    message_id: String,
    text: String,
    restore_files: bool,
) -> Result<Option<String>> {
    with_engine(app, window, move |e, pid| {
        e.user_sending(pid, &session_id)?;
        e.edit(pid, &session_id, &message_id, &text, restore_files)
    })
    .await
}

#[tauri::command]
pub async fn conv_answer(app: AppHandle, window: Webview, session_id: String, request_id: String, choice: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.answer(pid, &session_id, &request_id, &choice)).await
}

#[tauri::command]
pub async fn conv_interrupt(app: AppHandle, window: Webview, session_id: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.interrupt(pid, &session_id)).await
}

#[tauri::command]
pub async fn conv_set_model(app: AppHandle, window: Webview, session_id: String, model: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.set_model(pid, &session_id, &model)).await
}

/// Accende o spegne Remote Control della conversazione; restituisce lo stato (poi segue su `conv:remote`).
#[tauri::command]
pub async fn conv_remote_control(app: AppHandle, window: Webview, session_id: String, enabled: bool) -> Result<crate::claude::remote::RemoteStatus> {
    with_engine(app, window, move |e, pid| e.remote_control(pid, &session_id, enabled)).await
}

/// Remote Control acceso nelle conversazioni del progetto (dopo un ricaricamento della pagina).
#[tauri::command]
pub async fn conv_remote_states(app: AppHandle, window: Webview) -> Result<Vec<(String, crate::claude::remote::RemoteStatus)>> {
    with_engine(app, window, move |e, pid| Ok(e.remote_states(pid))).await
}

#[tauri::command]
pub async fn conv_set_effort(app: AppHandle, window: Webview, session_id: String, effort: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.set_effort(pid, &session_id, &effort)).await
}

#[tauri::command]
pub async fn conv_set_permission_mode(app: AppHandle, window: Webview, session_id: String, mode: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.set_permission_mode(pid, &session_id, &mode)).await
}

#[tauri::command]
pub async fn conv_mark_viewed(app: AppHandle, window: Webview, session_id: String) -> Result<()> {
    with_engine(app, window, move |e, pid| e.mark_viewed(pid, &session_id)).await
}

#[tauri::command]
pub async fn conv_archive(app: AppHandle, window: Webview, session_id: String, archived: bool) -> Result<()> {
    with_engine(app, window, move |e, pid| e.archive(pid, &session_id, archived)).await
}

/// Richieste di permesso/domanda/piano ancora aperte (eventi `Ask`, dalla più vecchia).
#[tauri::command]
pub async fn conv_pending(app: AppHandle, window: Webview, session_id: String) -> Result<Vec<ClaudeEvent>> {
    with_engine(app, window, move |e, pid| e.pending_asks(pid, &session_id)).await
}

/// Elimina la conversazione: la sposta nel Cestino (insieme alla cartella dei sotto-agenti) dopo una conferma
/// NATIVA mostrata dal core, che la WebView non può aggirare né rispondere. "Annulla" è il pulsante predefinito
/// (Invio): è il primo, dunque quello di default di NSAlert. Un solo dialogo alla volta per finestra.
#[tauri::command]
pub async fn conv_delete(app: AppHandle, window: Webview, session_id: String) -> Result<DeleteOutcome> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
    let Some(_guard) = app.state::<DeletePrompts>().acquire(window.label()) else {
        return Ok(DeleteOutcome::Busy);
    };
    let handle = app.clone();
    let win = window.clone();
    let confirm = move |title: &str| {
        let answer = handle
            .dialog()
            .message(dialog_message(title))
            .title(DIALOG_TITLE)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(BTN_CANCEL.into(), BTN_TRASH.into()))
            .parent(&win.window())
            .blocking_show_with_result();
        matches!(answer, MessageDialogResult::Custom(l) if l == BTN_TRASH)
    };
    let cache = app.clone();
    with_engine(app, window, move |e, pid| {
        e.delete_conversation(pid, &session_id, &cache.state::<MetaCache>(), &confirm, &SystemTrasher)
    })
    .await
}

/// Controlla che i primi byte siano davvero quelli del formato dichiarato.
fn image_magic_ok(ext: &str, b: &[u8]) -> bool {
    match ext {
        "png" => b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" | "jpeg" => b.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a"),
        "webp" => b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP",
        _ => false,
    }
}

/// Valida e scrive un'immagine incollata in `dir` (creata con 0700) con nome casuale; ritorna il percorso.
/// Estensioni accettate: le stesse di `Engine::load_image`. Cancella (best effort) i file più vecchi di 24 ore.
fn save_image_in(dir: &std::path::Path, bytes: &[u8], ext: &str) -> Result<String> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") {
        return Err(format!("formato immagine non supportato: {ext}"));
    }
    if bytes.is_empty() || bytes.len() as u64 > super::engine::IMAGE_MAX_BYTES {
        return Err(format!("immagine vuota o troppo grande (al massimo {} MB)", super::engine::IMAGE_MAX_BYTES / (1024 * 1024)));
    }
    if !image_magic_ok(&ext, bytes) {
        return Err("il contenuto non corrisponde al formato dichiarato".into());
    }
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    if let Ok(rd) = std::fs::read_dir(dir) {
        let limit = std::time::Duration::from_secs(24 * 3600);
        for e in rd.flatten() {
            let old = e.metadata().ok().filter(|m| m.is_file()).and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|age| age > limit);
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let path = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut f, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Salva un'immagine incollata/trascinata nella cartella temporanea dell'app; ritorna il percorso da passare a `conv_send`.
/// I byte arrivano come corpo binario della richiesta (niente array JSON); l'estensione nell'header `ext`.
#[tauri::command]
pub async fn conv_save_image(window: Webview, request: tauri::ipc::Request<'_>) -> Result<String> {
    window_project_id(&window)?; // solo le finestre di progetto
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("corpo della richiesta non binario".into());
    };
    if bytes.len() as u64 > super::engine::IMAGE_MAX_BYTES {
        return Err("immagine troppo grande".into());
    }
    let bytes = bytes.clone();
    let ext = request.headers().get("ext").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    tauri::async_runtime::spawn_blocking(move || save_image_in(&super::engine::image_dir(), &bytes, &ext)).await.map_err(|e| e.to_string())?
}

/// Nome di file sicuro per un allegato: solo l'ultima parte, senza caratteri di controllo né punti iniziali, al più
/// 120 caratteri; «allegato» se non resta nulla.
fn attachment_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base.chars().filter(|c| !c.is_control()).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    let short: String = clean.chars().take(120).collect();
    if short.is_empty() { "allegato".into() } else { short }
}

/// Decodifica `%XX` (il nome arriva in un header HTTP, che accetta solo ASCII).
fn percent_decode(s: &str) -> Result<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("nome del file non valido")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "nome del file non valido")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "nome del file non valido".into())
}

/// Scrive un allegato in `dir/<uuid>/<nome>` (cartelle 0700, file 0600) e ritorna il percorso. Un `.pdf` deve
/// cominciare davvero come un PDF. Cancella (best effort) gli allegati più vecchi di 24 ore.
fn save_attachment_in(dir: &std::path::Path, bytes: &[u8], raw_name: &str) -> Result<String> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
    if bytes.is_empty() || bytes.len() as u64 > super::engine::IMAGE_MAX_BYTES {
        return Err(format!("file vuoto o troppo grande (al massimo {} MB)", super::engine::IMAGE_MAX_BYTES / (1024 * 1024)));
    }
    let name = attachment_name(raw_name);
    if name.to_ascii_lowercase().ends_with(".pdf") && !bytes.starts_with(b"%PDF-") {
        return Err("il file non è un PDF valido".into());
    }
    let mk = |d: &std::path::Path| -> Result<()> {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(d).map_err(|e| e.to_string())?;
        let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
        Ok(())
    };
    mk(dir)?;
    if let Ok(rd) = std::fs::read_dir(dir) {
        let limit = std::time::Duration::from_secs(24 * 3600);
        for e in rd.flatten() {
            let old = e.metadata().ok().filter(|m| m.is_dir()).and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|age| age > limit);
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let sub = dir.join(uuid::Uuid::new_v4().to_string());
    mk(&sub)?;
    let path = sub.join(&name);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut f, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Salva un allegato (PDF o file qualsiasi) incollato, trascinato o scelto; ritorna il percorso da passare a
/// `conv_send`. Byte nel corpo binario, nome (percent-encoded) nell'header `name`.
#[tauri::command]
pub async fn conv_save_attachment(window: Webview, request: tauri::ipc::Request<'_>) -> Result<String> {
    window_project_id(&window)?; // solo le finestre di progetto
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("corpo della richiesta non binario".into());
    };
    if bytes.len() as u64 > super::engine::IMAGE_MAX_BYTES {
        return Err("file troppo grande".into());
    }
    let bytes = bytes.clone();
    let name = percent_decode(request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or_default())?;
    tauri::async_runtime::spawn_blocking(move || save_attachment_in(&super::engine::attachment_dir(), &bytes, &name)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_names_are_made_safe() {
        assert_eq!(attachment_name("../../etc/passwd"), "passwd");
        assert_eq!(attachment_name("..\\x\\nota.txt"), "nota.txt");
        assert_eq!(attachment_name(".env"), "env");
        assert_eq!(attachment_name("  "), "allegato");
        assert_eq!(attachment_name("a\u{0}b\nc.txt"), "abc.txt");
        assert_eq!(attachment_name(&"x".repeat(300)).chars().count(), 120);
        assert_eq!(attachment_name("relazione finale è.pdf"), "relazione finale è.pdf");
    }

    #[test]
    fn percent_decoding_handles_utf8_and_rejects_garbage() {
        assert_eq!(percent_decode("relazione%20finale%20%C3%A8.pdf").unwrap(), "relazione finale è.pdf");
        assert_eq!(percent_decode("plain.txt").unwrap(), "plain.txt");
        assert!(percent_decode("%zz").is_err() && percent_decode("%4").is_err() && percent_decode("%FF").is_err());
    }

    #[test]
    fn attachments_are_saved_privately_under_their_name_and_pdfs_are_checked() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("attachments");
        let p = save_attachment_in(&dir, b"ciao", "../nota due.txt").unwrap();
        assert!(p.starts_with(dir.to_str().unwrap()) && p.ends_with("/nota due.txt"), "{p}");
        assert_eq!(std::fs::read(&p).unwrap(), b"ciao");
        let sub = std::path::Path::new(&p).parent().unwrap();
        assert_eq!(std::fs::metadata(sub).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_ne!(p, save_attachment_in(&dir, b"ciao", "nota due.txt").unwrap());
        assert!(save_attachment_in(&dir, b"finto", "doc.PDF").is_err());
        assert!(save_attachment_in(&dir, b"%PDF-1.4", "doc.pdf").is_ok());
        assert!(save_attachment_in(&dir, b"", "vuoto.txt").is_err());
    }

    #[test]
    fn old_attachment_folders_are_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("vecchia");
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("a.txt"), b"x").unwrap();
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(25 * 3600);
        std::fs::File::open(&old).unwrap().set_modified(t).unwrap();
        save_attachment_in(tmp.path(), b"y", "b.txt").unwrap();
        assert!(!old.exists());
    }

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];

    #[test]
    fn valid_png_is_saved_with_random_name_and_private_dir() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("images");
        let p = save_image_in(&dir, PNG, "PNG").unwrap();
        assert!(p.ends_with(".png") && p.starts_with(dir.to_str().unwrap()));
        assert_eq!(std::fs::read(&p).unwrap(), PNG);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_ne!(p, save_image_in(&dir, PNG, "png").unwrap());
    }

    #[test]
    fn wrong_magic_bad_extension_and_oversize_are_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(save_image_in(tmp.path(), b"not an image at all", "png").is_err());
        assert!(save_image_in(tmp.path(), PNG, "jpg").is_err());
        assert!(save_image_in(tmp.path(), PNG, "svg").is_err());
        assert!(save_image_in(tmp.path(), PNG, "../x").is_err());
        let mut big = PNG.to_vec();
        big.resize(super::super::engine::IMAGE_MAX_BYTES as usize + 1, 0);
        assert!(save_image_in(tmp.path(), &big, "png").is_err());
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    #[test]
    fn old_files_are_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old.png");
        std::fs::write(&old, PNG).unwrap();
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(25 * 3600);
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(t).unwrap();
        save_image_in(tmp.path(), PNG, "png").unwrap();
        assert!(!old.exists());
    }
}
