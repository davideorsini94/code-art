use super::*;
use crate::tools::ToolOutput;
use std::path::PathBuf;
use std::process::{Command, Stdio};

const LABEL: &str = "proj-p1";

/// Appunti finti: contano i cambi come `NSPasteboard`; il testo non porta file.
#[derive(Default)]
struct Fake(Mutex<(i64, Vec<PathBuf>)>);
impl FileClipboard for Fake {
    fn write(&self, paths: &[PathBuf]) -> Result<i64, String> {
        let mut s = self.0.lock().unwrap();
        *s = (s.0 + 1, paths.to_vec());
        Ok(s.0)
    }
    fn write_text(&self, _: &str) -> Result<i64, String> {
        self.write(&[])
    }
    fn change_count(&self) -> i64 {
        self.0.lock().unwrap().0
    }
    fn has_files(&self) -> bool {
        !self.files().is_empty()
    }
    fn files(&self) -> Vec<PathBuf> {
        self.0.lock().unwrap().1.clone()
    }
    fn clear(&self) {
        let _ = self.write(&[]);
    }
}

fn paths(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn the_last_copy_wins_between_server_and_system_clipboard() {
    let (cb, clip) = (Fake::default(), RemoteClip::default());
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a"]), false).unwrap();
    let st = clip.state(&cb, LABEL);
    assert_eq!((st.server_id.as_deref(), st.paths.clone(), st.cut), (Some("s1"), paths(&["/srv/a"]), false));
    // un'altra finestra non li vede
    assert!(clip.state(&cb, "proj-p2").server_id.is_none());
    // poi l'utente copia file nel Finder: vincono quelli
    cb.write(&[PathBuf::from("/Users/dev/x")]).unwrap();
    let st = clip.state(&cb, LABEL);
    assert!(st.server_id.is_none() && st.files);
    assert!(clip.take_for_paste(&cb, LABEL).is_none());
    assert!(clip.write(&cb, LABEL, "s1", vec![], false).is_err());
}

#[test]
fn a_cut_is_taken_once_a_copy_stays() {
    let (cb, clip) = (Fake::default(), RemoteClip::default());
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a"]), false).unwrap();
    assert!(clip.take_for_paste(&cb, LABEL).is_some());
    assert!(clip.take_for_paste(&cb, LABEL).is_some());
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a", "/srv/b"]), true).unwrap();
    let c = clip.take_for_paste(&cb, LABEL).unwrap();
    assert!(c.cut);
    assert!(clip.take_for_paste(&cb, LABEL).is_none());
    // non riusciti: tornano tagliati, ma solo se gli appunti non sono cambiati
    clip.restore(RemoteCopy { paths: paths(&["/srv/b"]), ..c.clone() }, &cb);
    assert_eq!(clip.state(&cb, LABEL).paths, paths(&["/srv/b"]));
    let c = clip.take_for_paste(&cb, LABEL).unwrap();
    cb.write(&[]).unwrap();
    clip.restore(c, &cb);
    assert!(clip.state(&cb, LABEL).server_id.is_none());
}

#[test]
fn paste_on_a_server_picks_the_right_source() {
    let (cb, clip, cut) = (Fake::default(), RemoteClip::default(), Cut::default());
    assert!(matches!(plan_paste(&clip, &cb, &cut, LABEL, "s1"), Paste::Empty));
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a"]), true).unwrap();
    match plan_paste(&clip, &cb, &cut, LABEL, "s1") {
        Paste::Same { paths: p, cut } => assert_eq!((p, cut), (paths(&["/srv/a"]), true)),
        _ => panic!("stesso server"),
    }
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a"]), false).unwrap();
    match plan_paste(&clip, &cb, &cut, LABEL, "s2") {
        Paste::Other { from, paths: p, cut } => assert_eq!((from.as_str(), p, cut), ("s1", paths(&["/srv/a"]), false)),
        _ => panic!("altro server"),
    }
    // file del Mac negli appunti: caricamento, senza taglio locale
    cb.write(&[PathBuf::from("/Users/dev/app/f")]).unwrap();
    match plan_paste(&clip, &cb, &cut, LABEL, "s1") {
        Paste::Upload { files, cut } => assert_eq!((files, cut), (vec![PathBuf::from("/Users/dev/app/f")], vec![])),
        _ => panic!("caricamento"),
    }
}

/// Server finto: `/bin/sh -c <script> _ <args>` in locale.
fn sh(script: &str, args: &[&str], _: Option<Vec<u8>>) -> Result<ToolOutput, String> {
    let o = Command::new("/bin/sh").arg("-c").arg(script).arg("_").args(args).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    Ok(ToolOutput { status: o.status.code().unwrap_or(-1), stdout: o.stdout, stderr: String::from_utf8_lossy(&o.stderr).into_owned() })
}

#[test]
fn place_all_copies_or_moves_each_and_reports_the_first_failure() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().canonicalize().unwrap();
    let at = |n: &str| root.join(n).to_string_lossy().into_owned();
    std::fs::create_dir(root.join("dst")).unwrap();
    std::fs::write(root.join("a"), "a").unwrap();
    std::fs::write(root.join("b"), "b").unwrap();
    let (r, left) = place_all(&sh, &[at("a"), at("manca"), at("b")], &at("dst"), false);
    assert_eq!(r.items.iter().map(|p| p.to.as_str()).collect::<Vec<_>>(), [at("dst/a"), at("dst/b")]);
    assert!(r.error.as_deref().unwrap().contains("«manca»"));
    assert_eq!(left, [at("manca")]);
    assert!(root.join("a").exists());
    let (r, left) = place_all(&sh, &[at("a"), at("b")], &at("dst"), true);
    assert!(r.error.is_none() && left.is_empty() && r.items.iter().all(|p| p.moved));
    assert_eq!(r.items[0].to, at("dst/a copia"));
    assert!(!root.join("a").exists() && !root.join("b").exists());
    // duplica: accanto all'originale
    let r = duplicate_all(&sh, &[at("dst/a")]);
    assert_eq!(r.items[0].to, at("dst/a copia 2"));
}

#[test]
fn removing_sources_after_a_move_stops_at_the_root_and_home() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("f");
    std::fs::write(&f, "x").unwrap();
    remove_remote(&sh, &[f.to_string_lossy().into_owned()]).unwrap();
    assert!(!f.exists());
    assert!(remove_remote(&sh, &["/".into()]).is_err());
    assert!(remove_remote(&sh, &["/a/../b".into()]).is_err());
}

#[test]
fn a_move_never_removes_a_source_that_contains_the_destination() {
    // lo stesso server configurato due volte: la destinazione «altrove» è dentro l'originale
    let d = tempfile::tempdir().unwrap();
    let root = d.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("a/sub/a")).unwrap();
    std::fs::write(root.join("a/sub/a/copia"), "x").unwrap();
    let src = root.join("a").to_string_lossy().into_owned();
    let dest = root.join("a/sub").to_string_lossy().into_owned();
    assert!(check_not_nested(&sh, std::slice::from_ref(&src), &dest).is_err());
    assert!(remove_moved(&sh, std::slice::from_ref(&src), &dest).is_err());
    assert!(root.join("a/sub/a/copia").exists());
    // destinazione davvero altrove: tolto
    std::fs::create_dir(root.join("b")).unwrap();
    check_not_nested(&sh, std::slice::from_ref(&src), &root.join("b").to_string_lossy()).unwrap();
    remove_moved(&sh, &[src], &root.join("b").to_string_lossy()).unwrap();
    assert!(!root.join("a").exists());
}

#[test]
fn editing_or_deleting_a_server_forgets_what_was_copied_from_it() {
    let (cb, clip) = (Fake::default(), RemoteClip::default());
    clip.write(&cb, LABEL, "s1", paths(&["/srv/a"]), true).unwrap();
    clip.forget("s2");
    assert!(clip.current(&cb, LABEL).is_some());
    clip.forget("s1");
    assert!(clip.current(&cb, LABEL).is_none());
}
