//! Schede browser per finestra di progetto (solo in memoria). L'id è anche l'etichetta della WebView.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

pub type TabId = String;

/// Stato di una scheda come lo vede la pagina dell'app (evento `browser:state`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: TabId,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_back: bool,
    pub can_forward: bool,
    /// La scheda mostrata nell'editor della sua finestra (al più una per finestra; la decide la pagina dell'app).
    pub active: bool,
    /// Ultimo caricamento non riuscito (server spento, indirizzo inesistente…); si azzera al successivo.
    pub error: Option<String>,
    /// Caricamenti avviati (per capire se una navigazione è partita davvero).
    #[serde(skip)]
    pub loads: u64,
}

#[derive(Default)]
struct Inner {
    next: u64,
    /// (finestra, scheda), in ordine di apertura.
    tabs: Vec<(String, TabInfo)>,
    /// Ultima scheda usata da ogni conversazione (strumenti senza `tab`).
    last_used: HashMap<String, TabId>,
}

#[derive(Default)]
pub struct Registry(Mutex<Inner>);

impl Registry {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn create(&self, window: &str, url: &str) -> TabInfo {
        let mut g = self.lock();
        g.next += 1;
        let info = TabInfo {
            id: format!("{}{}", super::guard::BROWSER_LABEL_PREFIX, g.next),
            url: url.to_string(),
            title: String::new(),
            loading: true,
            can_back: false,
            can_forward: false,
            active: false,
            error: None,
            loads: 0,
        };
        g.tabs.push((window.to_string(), info.clone()));
        info
    }

    pub fn owner(&self, id: &str) -> Option<String> {
        self.lock().tabs.iter().find(|(_, t)| t.id == id).map(|(w, _)| w.clone())
    }

    fn check_owner(&self, window: &str, id: &str) -> Result<(), String> {
        match self.owner(id) {
            Some(w) if w == window => Ok(()),
            Some(_) => Err("forbidden".into()),
            None => Err(format!("scheda {id} inesistente")),
        }
    }

    pub fn tabs(&self, window: &str) -> Vec<TabInfo> {
        self.lock().tabs.iter().filter(|(w, _)| w == window).map(|(_, t)| t.clone()).collect()
    }

    pub fn close(&self, window: &str, id: &str) -> Result<(), String> {
        self.check_owner(window, id)?;
        let mut g = self.lock();
        g.tabs.retain(|(_, t)| t.id != id);
        g.last_used.retain(|_, t| t != id);
        Ok(())
    }

    /// Scheda mostrata nell'editor della finestra (`None`: nessuna scheda browser in vista).
    pub fn activate(&self, window: &str, id: Option<&str>) -> Result<(), String> {
        if let Some(id) = id {
            self.check_owner(window, id)?;
        }
        for (_, t) in self.lock().tabs.iter_mut().filter(|(w, _)| w == window) {
            t.active = Some(t.id.as_str()) == id;
        }
        Ok(())
    }

    pub fn active(&self, window: &str) -> Option<TabId> {
        self.lock().tabs.iter().find(|(w, t)| w == window && t.active).map(|(_, t)| t.id.clone())
    }

    /// Cambia una scheda; restituisce la sua finestra e il nuovo stato (per l'evento), `None` se non esiste più.
    pub fn update(&self, id: &str, f: impl FnOnce(&mut TabInfo)) -> Option<(String, TabInfo)> {
        let mut g = self.lock();
        let (w, t) = g.tabs.iter_mut().find(|(_, t)| t.id == id)?;
        f(t);
        Some((w.clone(), t.clone()))
    }

    pub fn set_last_used(&self, session_id: &str, id: &str) {
        self.lock().last_used.insert(session_id.to_string(), id.to_string());
    }

    pub fn last_used_by(&self, session_id: &str) -> Option<TabId> {
        let g = self.lock();
        g.last_used.get(session_id).filter(|id| g.tabs.iter().any(|(_, t)| &t.id == *id)).cloned()
    }

    /// La finestra si è chiusa: via tutte le sue schede (le WebView figlie muoiono con lei).
    pub fn close_window(&self, window: &str) -> Vec<TabId> {
        let mut g = self.lock();
        let gone: Vec<TabId> = g.tabs.iter().filter(|(w, _)| w == window).map(|(_, t)| t.id.clone()).collect();
        g.tabs.retain(|(w, _)| w != window);
        g.last_used.retain(|_, t| !gone.contains(t));
        gone
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_are_browser_labels() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let b = r.create("proj-2", "https://b.example/");
        assert_ne!(a.id, b.id);
        assert!(a.id.starts_with(crate::browser::guard::BROWSER_LABEL_PREFIX), "{}", a.id);
        assert_eq!(a.url, "https://a.example/");
        assert!(a.loading && !a.active && !a.can_back && !a.can_forward);
    }

    #[test]
    fn a_window_sees_only_its_own_tabs() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let b = r.create("proj-2", "https://b.example/");
        assert_eq!(r.tabs("proj-1").iter().map(|t| t.id.clone()).collect::<Vec<_>>(), vec![a.id.clone()]);
        assert_eq!(r.owner(&b.id).as_deref(), Some("proj-2"));
        assert!(r.close("proj-1", &b.id).is_err(), "una finestra non chiude le schede di un'altra");
        assert!(r.activate("proj-1", Some(&b.id)).is_err());
        assert_eq!(r.tabs("proj-2").len(), 1);
    }

    #[test]
    fn one_active_tab_per_window() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let b = r.create("proj-1", "https://b.example/");
        r.activate("proj-1", Some(&a.id)).unwrap();
        r.activate("proj-1", Some(&b.id)).unwrap();
        assert_eq!(r.active("proj-1"), Some(b.id.clone()));
        assert_eq!(r.tabs("proj-1").iter().filter(|t| t.active).count(), 1);
        r.activate("proj-1", None).unwrap();
        assert_eq!(r.active("proj-1"), None);
    }

    #[test]
    fn update_changes_a_tab_and_says_which_window_it_belongs_to() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let (win, info) = r
            .update(&a.id, |t| {
                t.title = "A".into();
                t.loading = false;
            })
            .unwrap();
        assert_eq!(win, "proj-1");
        assert_eq!((info.title.as_str(), info.loading), ("A", false));
        assert!(r.update("browser-999", |_| {}).is_none());
    }

    #[test]
    fn last_used_is_per_conversation_and_forgets_closed_tabs() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let b = r.create("proj-1", "https://b.example/");
        r.set_last_used("s1", &a.id);
        r.set_last_used("s2", &b.id);
        assert_eq!(r.last_used_by("s1"), Some(a.id.clone()));
        r.close("proj-1", &a.id).unwrap();
        assert_eq!(r.last_used_by("s1"), None);
        assert_eq!(r.last_used_by("s2"), Some(b.id.clone()));
    }

    #[test]
    fn closing_a_window_drops_all_its_tabs() {
        let r = Registry::default();
        let a = r.create("proj-1", "https://a.example/");
        let b = r.create("proj-1", "https://b.example/");
        let c = r.create("proj-2", "https://c.example/");
        let mut gone = r.close_window("proj-1");
        gone.sort();
        let mut want = vec![a.id, b.id];
        want.sort();
        assert_eq!(gone, want);
        assert!(r.tabs("proj-1").is_empty());
        assert_eq!(r.owner(&c.id).as_deref(), Some("proj-2"));
    }
}
