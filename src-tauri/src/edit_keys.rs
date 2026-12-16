//! ⌘C, ⌘X e ⌘V per l'albero dei file. Il menu «Modifica» li prende prima della pagina (la WebView dell'app è una
//! vista figlia: wry non le passa le scorciatoie), quindi un elenco che li usa per sé non riceverebbe nessun
//! `keydown`. Finché la pagina dice di volerli, un monitor locale li intercetta e glieli manda come `menu:key`;
//! altrimenti arrivano al menu come sempre (testo, editor, terminale).
use crate::projects::{emit_to_project, project_id_of_label};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, Webview};

/// Finestre la cui pagina ha il fuoco su un elenco che vuole questi tasti.
#[derive(Default)]
pub struct EditKeys(Mutex<HashSet<String>>);

/// La pagina prende o rilascia i tasti, solo per la propria finestra.
#[tauri::command]
pub fn edit_keys_claim(window: Webview, state: State<'_, Arc<EditKeys>>, on: bool) {
    let mut s = crate::lock(&state.0);
    if on {
        s.insert(window.label().to_string());
    } else {
        s.remove(window.label());
    }
}

/// Voce per il tasto premuto: solo ⌘ da solo con C, X o V.
fn key_for(command_only: bool, chars: &str) -> Option<&'static str> {
    match (command_only, chars.to_lowercase().as_str()) {
        (true, "c") => Some("edit-copy"),
        (true, "x") => Some("edit-cut"),
        (true, "v") => Some("edit-paste"),
        _ => None,
    }
}

/// Installa il monitor (una volta, dal thread principale). Vale solo per gli eventi di questa app.
pub fn install(app: &AppHandle, keys: Arc<EditKeys>) {
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags};
    let app = app.clone();
    let handler = block2::RcBlock::new(move |ev: std::ptr::NonNull<NSEvent>| -> *mut NSEvent {
        let event = unsafe { ev.as_ref() };
        let pass = ev.as_ptr();
        if crate::lock(&keys.0).is_empty() {
            return pass;
        }
        let used = NSEventModifierFlags::Command | NSEventModifierFlags::Option | NSEventModifierFlags::Control | NSEventModifierFlags::Shift;
        let command_only = event.modifierFlags() & used == NSEventModifierFlags::Command;
        let Some(key) = event.charactersIgnoringModifiers().and_then(|c| key_for(command_only, &c.to_string())) else { return pass };
        let number = event.windowNumber();
        let label = app.windows().into_iter().find_map(|(label, w)| {
            let ns = w.ns_window().ok()? as *const objc2_app_kit::NSWindow;
            (!ns.is_null() && unsafe { &*ns }.windowNumber() == number).then_some(label)
        });
        let Some(label) = label.filter(|l| crate::lock(&keys.0).contains(l)) else { return pass };
        let Some(pid) = project_id_of_label(&label) else { return pass };
        emit_to_project(&app, pid, "menu:key", key);
        std::ptr::null_mut()
    });
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler) };
    // resta attivo per tutta la vita dell'app
    std::mem::forget(monitor);
}

#[cfg(test)]
mod tests {
    use super::key_for;

    #[test]
    fn only_plain_command_c_x_v() {
        assert_eq!([key_for(true, "c"), key_for(true, "X"), key_for(true, "v")], [Some("edit-copy"), Some("edit-cut"), Some("edit-paste")]);
        assert_eq!([key_for(true, "a"), key_for(true, ""), key_for(false, "c")], [None, None, None]);
    }
}
