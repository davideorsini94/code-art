use super::*;
use crate::store::Project;
use crate::trust;

const LABEL: &str = "proj-p1";

/// Appunti finti: contano i cambi come `NSPasteboard`.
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

fn no_trash(_: &Path) -> Res<()> {
    panic!("niente nel Cestino")
}

struct Env {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    proj: PathBuf,
    store: Store,
    cb: Fake,
    cut: Cut,
}

fn env(trusted: bool) -> Env {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let proj = base.join("app");
    std::fs::create_dir_all(proj.join("src/sub")).unwrap();
    std::fs::write(proj.join("a.ts"), "a").unwrap();
    std::fs::write(proj.join("src/b.ts"), "b").unwrap();
    let store = Store::open(&base.join("t.db")).unwrap();
    store.upsert_project(&Project { id: "p1".into(), name: "app".into(), folders: vec![s(&proj)] }).unwrap();
    if trusted {
        trust::mark_trusted(&store, &s(&proj)).unwrap();
    }
    Env { _tmp: tmp, base, proj, store, cb: Fake::default(), cut: Cut::default() }
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}
fn read(p: PathBuf) -> String {
    std::fs::read_to_string(p).unwrap()
}

impl Env {
    fn write(&self, paths: &[&str], cut: bool) -> Res<()> {
        clipboard_write(&self.store, LABEL, &self.cb, &self.cut, paths.iter().map(|p| s(&self.proj.join(p))).collect(), cut)
    }
    fn paste(&self, dir: &str) -> Res<PlaceResult> {
        paste(&self.store, LABEL, &self.cb, &self.cut, &s(&self.proj.join(dir)), &no_trash)
    }
}

#[test]
fn copy_names_count_up_and_keep_the_extension() {
    assert_eq!(copy_name("a.ts", false, 1), "a copia.ts");
    assert_eq!(copy_name("a.ts", false, 2), "a copia 2.ts");
    assert_eq!(copy_name("a copia.ts", false, 2), "a copia 2.ts");
    assert_eq!(copy_name("a copia 2.ts", false, 3), "a copia 3.ts");
    assert_eq!(copy_name(".env", false, 1), ".env copia");
    assert_eq!(copy_name("v1.2", true, 1), "v1.2 copia");
    assert_eq!(copy_name("la copiatrice.md", false, 1), "la copiatrice copia.md");
}

#[test]
fn copy_never_overwrites_and_keeps_links_modes_and_contents() {
    use std::os::unix::fs::PermissionsExt;
    let e = env(true);
    let src = e.proj.join("src");
    std::fs::write(src.join("run.sh"), "#!/bin/sh").unwrap();
    std::fs::set_permissions(src.join("run.sh"), PermissionsExt::from_mode(0o755)).unwrap();
    std::os::unix::fs::symlink("b.ts", src.join("link.ts")).unwrap();
    let one = copy_into(&src, &e.proj).unwrap();
    assert_eq!(one, e.proj.join("src copia"));
    assert_eq!(copy_into(&src, &e.proj).unwrap(), e.proj.join("src copia 2"));
    assert_eq!(read(one.join("b.ts")), "b");
    assert!(one.join("sub").is_dir());
    assert_eq!(std::fs::metadata(one.join("run.sh")).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(std::fs::read_link(one.join("link.ts")).unwrap(), PathBuf::from("b.ts"));
    // una cartella dentro se stessa: rifiutata, niente creato
    assert!(copy_into(&src, &src.join("sub")).unwrap_err().message.contains("dentro se stessa"));
    assert_eq!(std::fs::read_dir(src.join("sub")).unwrap().count(), 0);
}

#[test]
fn a_failed_copy_leaves_nothing_behind() {
    let e = env(true);
    let d = e.proj.join("src");
    // un socket non si copia
    let _l = std::os::unix::net::UnixListener::bind(d.join("s.sock")).unwrap();
    assert!(copy_into(&d, &e.proj).unwrap_err().message.contains("speciale"));
    assert!(!e.proj.join("src copia").exists());
}

#[test]
fn copy_then_paste_twice() {
    let e = env(true);
    e.write(&["a.ts"], false).unwrap();
    let st = clipboard_state(LABEL, &e.cb, &e.cut);
    assert_eq!(st, ClipState { files: true, cut: vec![] });
    let r = e.paste("src").unwrap();
    assert_eq!(r.items, vec![Placed { from: s(&e.proj.join("a.ts")), to: s(&e.proj.join("src/a.ts")), moved: false }]);
    assert_eq!(e.paste("src").unwrap().items[0].to, s(&e.proj.join("src/a copia.ts")));
    assert_eq!(read(e.proj.join("a.ts")), "a");
}

#[test]
fn cut_then_paste_moves_once_and_empties_the_clipboard() {
    let e = env(true);
    std::fs::write(e.proj.join("src/a.ts"), "altro").unwrap();
    e.write(&["a.ts"], true).unwrap();
    assert_eq!(clipboard_state(LABEL, &e.cb, &e.cut).cut, vec![s(&e.proj.join("a.ts"))]);
    assert!(clipboard_state("proj-altro", &e.cb, &e.cut).cut.is_empty());
    let r = e.paste("src").unwrap();
    assert_eq!((r.items[0].to.clone(), r.items[0].moved), (s(&e.proj.join("src/a copia.ts")), true));
    assert!(!e.proj.join("a.ts").exists());
    assert_eq!(read(e.proj.join("src/a.ts")), "altro", "mai sovrascritto");
    assert_eq!(clipboard_state(LABEL, &e.cb, &e.cut), ClipState { files: false, cut: vec![] });
    assert!(e.paste("src").unwrap_err().message.contains("non ci sono file"));
}

#[test]
fn a_cut_is_forgotten_when_the_clipboard_changes() {
    let e = env(true);
    e.write(&["a.ts"], true).unwrap();
    let outside = e.base.join("dal finder.txt");
    std::fs::write(&outside, "f").unwrap();
    e.cb.write(std::slice::from_ref(&outside)).unwrap(); // copiato dal Finder
    assert!(clipboard_state(LABEL, &e.cb, &e.cut).cut.is_empty());
    let r = e.paste("src").unwrap();
    assert_eq!(r.items[0].to, s(&e.proj.join("src/dal finder.txt")));
    assert!(outside.exists() && e.proj.join("a.ts").exists());
}

#[test]
fn what_fails_is_reported_and_stays_cut() {
    let e = env(true);
    e.write(&["a.ts", "src"], true).unwrap();
    let r = e.paste("src/sub").unwrap();
    assert_eq!(r.items.len(), 1);
    assert!(r.error.unwrap().starts_with("«src»:"));
    assert_eq!(clipboard_state(LABEL, &e.cb, &e.cut).cut, vec![s(&e.proj.join("src"))]);
}

#[test]
fn moving_where_it_already_is_changes_nothing() {
    let e = env(true);
    e.write(&["a.ts"], true).unwrap();
    assert_eq!(e.paste("").unwrap().items.len(), 1);
    assert_eq!(read(e.proj.join("a.ts")), "a");
    assert!(!e.proj.join("a copia.ts").exists());
}

#[test]
fn a_link_is_acted_on_as_a_link() {
    let e = env(true);
    std::os::unix::fs::symlink(e.proj.join("src/b.ts"), e.proj.join("link.ts")).unwrap();
    std::os::unix::fs::symlink(&e.base, e.proj.join("fuori")).unwrap();
    e.write(&["link.ts", "fuori"], true).unwrap();
    assert!(e.paste("src/sub").unwrap().error.is_none());
    assert!(e.proj.join("src/b.ts").exists(), "la destinazione del link non si muove");
    assert!(std::fs::symlink_metadata(e.proj.join("src/sub/link.ts")).unwrap().is_symlink());
    assert!(e.base.join("t.db").exists());
    // ma non si incolla attraverso un link che esce dal progetto
    assert_eq!(e.write(&["src/sub/fuori/t.db"], false).unwrap_err().code, "forbidden");
    e.write(&["a.ts"], false).unwrap();
    assert_eq!(e.paste("src/sub/fuori").unwrap_err().code, "forbidden");
}

#[test]
fn duplicate_next_to_the_original() {
    let e = env(true);
    let r = duplicate(&e.store, LABEL, &[s(&e.proj.join("a.ts")), s(&e.proj.join("src"))]).unwrap();
    assert_eq!(r.items.iter().map(|i| i.to.clone()).collect::<Vec<_>>(), vec![s(&e.proj.join("a copia.ts")), s(&e.proj.join("src copia"))]);
    assert_eq!(duplicate(&e.store, LABEL, &[s(&e.proj)]).unwrap_err().code, "forbidden");
}

#[test]
fn outside_paths_roots_and_untrusted_projects_are_refused() {
    let e = env(true);
    let out = |cut| clipboard_write(&e.store, LABEL, &e.cb, &e.cut, vec![s(&e.base.join("t.db"))], cut).unwrap_err().code;
    assert_eq!((out(false), out(true)), ("forbidden", "forbidden"));
    assert_eq!(e.write(&[""], true).unwrap_err().code, "forbidden", "la cartella del progetto non si taglia");
    assert_eq!(e.cb.change_count(), 0);
    let u = env(false);
    u.write(&["a.ts"], false).unwrap(); // copiare è solo lettura
    assert_eq!(u.write(&["a.ts"], true).unwrap_err().code, trust::UNTRUSTED);
    assert_eq!(u.paste("src").unwrap_err().code, trust::UNTRUSTED);
    assert_eq!(duplicate(&u.store, LABEL, &[s(&u.proj.join("a.ts"))]).unwrap_err().code, trust::UNTRUSTED);
}

#[test]
fn the_real_pasteboard_round_trips_files() {
    // appunti privati con un nome unico: quelli dell'utente non si toccano
    let pb = objc2_app_kit::NSPasteboard::pasteboardWithUniqueName();
    let e = env(true);
    let files = vec![e.proj.join("a.ts"), e.proj.join("src")];
    assert!(!mac::has_files(&pb));
    let n = mac::write(&pb, &files).unwrap();
    assert_eq!(n, pb.changeCount() as i64);
    assert!(mac::has_files(&pb));
    assert_eq!(mac::files(&pb), files);
    pb.clearContents();
}

#[test]
fn a_failed_copy_with_read_only_folders_is_cleaned_up() {
    use std::os::unix::fs::PermissionsExt;
    let e = env(true);
    let d = e.proj.join("src");
    let locked = d.join("chiusa");
    std::fs::create_dir(&locked).unwrap();
    std::fs::write(locked.join("x"), "x").unwrap();
    std::fs::set_permissions(&locked, PermissionsExt::from_mode(0o555)).unwrap();
    let to = e.base.join("parziale");
    std::fs::create_dir(&to).unwrap();
    fill(&d, &to).unwrap();
    discard_partial(&to);
    assert!(!to.exists());
    std::fs::set_permissions(&locked, PermissionsExt::from_mode(0o755)).unwrap();
}

#[test]
fn a_rename_never_replaces_a_file_born_in_the_meantime() {
    let e = env(true);
    let (a, b) = (e.proj.join("a.ts"), e.proj.join("src/b.ts"));
    assert_eq!(rename_new(&a, &b).unwrap_err().kind(), ErrorKind::AlreadyExists);
    assert_eq!((read(a), read(b)), ("a".into(), "b".into()));
}

#[test]
fn a_project_folder_that_is_a_link_is_still_a_project_folder() {
    let e = env(true);
    let real = e.base.join("vera");
    std::fs::create_dir(&real).unwrap();
    let link = e.proj.join("altra");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    e.store.upsert_project(&Project { id: "p1".into(), name: "app".into(), folders: vec![s(&e.proj), s(&link)] }).unwrap();
    trust::mark_trusted(&e.store, &s(&link)).unwrap();
    assert_eq!(movable_path(&e.store, LABEL, &s(&link)).unwrap_err().code, "forbidden");
}

/// Appunti che cambiano mentre si incolla (l'utente copia altro durante uno spostamento lungo).
struct Busy(Fake, Mutex<bool>);
impl FileClipboard for Busy {
    fn write(&self, p: &[PathBuf]) -> Result<i64, String> {
        self.0.write(p)
    }
    fn write_text(&self, t: &str) -> Result<i64, String> {
        self.0.write_text(t)
    }
    fn change_count(&self) -> i64 {
        let n = self.0.change_count();
        if std::mem::take(&mut *self.1.lock().unwrap()) {
            self.0.write(&[PathBuf::from("/altro")]).unwrap();
        }
        n
    }
    fn has_files(&self) -> bool {
        self.0.has_files()
    }
    fn files(&self) -> Vec<PathBuf> {
        self.0.files()
    }
    fn clear(&self) {
        self.0.clear()
    }
}

#[test]
fn what_was_copied_during_a_move_stays_in_the_clipboard() {
    let e = env(true);
    let cb = Busy(Fake::default(), Mutex::new(false));
    clipboard_write(&e.store, LABEL, &cb, &e.cut, vec![s(&e.proj.join("a.ts"))], true).unwrap();
    *cb.1.lock().unwrap() = true;
    let r = paste(&e.store, LABEL, &cb, &e.cut, &s(&e.proj.join("src")), &no_trash).unwrap();
    assert!(r.items[0].moved);
    assert_eq!(cb.files(), vec![PathBuf::from("/altro")]);
}
