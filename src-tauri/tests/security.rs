//! Verifiche di sicurezza a livello di integrazione: confinamento dei percorsi, permessi Tauri, CSP e
//! inventario dei comandi (ogni `#[tauri::command]` è registrato e documentato in `docs/sicurezza.md`).
use code_art_lib::fs_tree::{self, create, list, movable_path, mutable_path, read as fs_read, readable_path, rename, write, FsError};
use code_art_lib::store::{Project, Store};
use code_art_lib::trust;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src ipc: http://ipc.localhost; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'";

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

const LABEL: &str = "proj-p1";

/// Store con il progetto `p1` (finestra `proj-p1`) sulle cartelle date.
fn store_with(dir: &Path, folders: &[&Path], trusted: bool) -> Store {
    let store = Store::open(&dir.join("t.db")).unwrap();
    let folders: Vec<String> = folders.iter().map(|f| f.to_string_lossy().into_owned()).collect();
    store.upsert_project(&Project { id: "p1".into(), name: "p".into(), folders: folders.clone() }).unwrap();
    if trusted {
        for f in &folders {
            trust::mark_trusted(&store, f).unwrap();
        }
    }
    store
}

/// Stessa sequenza di `fs_write`: etichetta della finestra → radici (fidate) → `ensure_inside` → scrittura.
fn fs_write(store: &Store, label: &str, path: &Path, text: &str) -> Result<i64, FsError> {
    write(&mutable_path(store, label, &path.to_string_lossy())?, text, None)
}

#[test]
fn fs_write_outside_project_is_rejected() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let (proj, outside) = (base.join("progetto"), base.join("fuori"));
    std::fs::create_dir_all(proj.join("src")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("segreto.txt"), "originale").unwrap();
    std::os::unix::fs::symlink(&outside, proj.join("scorciatoia")).unwrap();
    std::os::unix::fs::symlink(outside.join("nuovo.txt"), proj.join("pendente")).unwrap();
    let store = store_with(&base, &[&proj], true);

    let attempts = [
        outside.join("segreto.txt"),                      // fuori dalla cartella
        proj.join("../fuori/segreto.txt"),                // con `..`
        proj.join("src/../../fuori/segreto.txt"),         // `..` annidati
        proj.join("scorciatoia/segreto.txt"),             // link simbolico che esce dal progetto
        proj.join("scorciatoia/nuovo.txt"),               // file nuovo attraverso il link
        proj.join("pendente"),                            // link pendente verso l'esterno
        proj.join("src/nuova/../../../fuori/altro.txt"),  // `..` dopo componenti inesistenti
        PathBuf::from("relativo.txt"),                    // percorso relativo
    ];
    for p in &attempts {
        let err = fs_write(&store, LABEL, p, "compromesso").expect_err(&p.display().to_string());
        assert_eq!(err.code, "forbidden", "{}", p.display());
        assert_eq!(serde_json::to_value(&err).unwrap()["code"], "forbidden");
    }
    // le finestre non di progetto non hanno radici
    for label in ["welcome", "proj-", "proj-altro"] {
        assert!(fs_write(&store, label, &proj.join("src/x.rs"), "x").is_err(), "{label}");
    }
    assert_eq!(read(&outside.join("segreto.txt")), "originale");
    assert!(!outside.join("nuovo.txt").exists() && !outside.join("altro.txt").exists());

    // dentro il progetto si scrive
    fs_write(&store, LABEL, &proj.join("src/main.rs"), "fn main() {}").unwrap();
    assert_eq!(read(&proj.join("src/main.rs")), "fn main() {}");
}

#[test]
fn project_root_cannot_be_renamed_or_trashed() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let proj = base.join("progetto");
    std::fs::create_dir_all(proj.join("src")).unwrap();
    let store = store_with(&base, &[&proj], true);
    for p in [proj.clone(), proj.join("src/.."), PathBuf::from(format!("{}/", proj.display()))] {
        let err = movable_path(&store, LABEL, &p.to_string_lossy()).expect_err(&p.display().to_string());
        assert_eq!(err.code, "forbidden", "{}", p.display());
    }
    assert!(movable_path(&store, LABEL, &proj.join("src").to_string_lossy()).is_ok());
}

#[test]
fn untrusted_project_is_read_only() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let (a, b) = (base.join("a"), base.join("b"));
    std::fs::create_dir_all(&a).unwrap();
    std::fs::create_dir_all(&b).unwrap();
    std::fs::write(a.join("f.txt"), "uno").unwrap();
    // `a` fidata, `b` no: basta una cartella non fidata per la sola lettura
    let store = store_with(&base, &[&a, &b], false);
    trust::mark_trusted(&store, &a.to_string_lossy()).unwrap();
    let p = |path: PathBuf| path.to_string_lossy().into_owned();
    let refused = |r: Result<PathBuf, FsError>| assert_eq!(r.unwrap_err().code, trust::UNTRUSTED);

    // fs_write, fs_create, fs_rename (entrambi i capi), fs_trash: rifiutati
    refused(mutable_path(&store, LABEL, &p(a.join("f.txt"))));
    refused(mutable_path(&store, LABEL, &p(a.join("nuovo.txt"))));
    refused(mutable_path(&store, LABEL, &p(b.join(".git/hooks/pre-commit"))));
    assert_eq!(fs_write(&store, LABEL, &a.join("f.txt"), "due").unwrap_err().code, trust::UNTRUSTED);
    assert_eq!(read(&a.join("f.txt")), "uno");
    // lettura, elenco, ricerca dei file: permessi
    assert_eq!(fs_read(&readable_path(&store, LABEL, &p(a.join("f.txt"))).unwrap()).unwrap().text, "uno");
    assert_eq!(list(&readable_path(&store, LABEL, &p(a.clone())).unwrap()).unwrap().len(), 1);
    assert_eq!(fs_tree::all_files(&fs_tree::roots_for_label(&store, LABEL).unwrap()).len(), 1);

    // fidate tutte: le modifiche passano
    trust::mark_trusted(&store, &b.to_string_lossy()).unwrap();
    fs_write(&store, LABEL, &a.join("f.txt"), "due").unwrap();
    create(&mutable_path(&store, LABEL, &p(b.join("nuovo.txt"))).unwrap(), false).unwrap();
    rename(&mutable_path(&store, LABEL, &p(b.join("nuovo.txt"))).unwrap(), &mutable_path(&store, LABEL, &p(b.join("x.txt"))).unwrap()).unwrap();
    assert!(b.join("x.txt").is_file());
    // fs_trash usa lo stesso `mutable_path` (non lo si esegue: sposterebbe file nel Cestino dell'utente)
    assert!(mutable_path(&store, LABEL, &p(b.join("x.txt"))).is_ok());
    assert_eq!(read(&a.join("f.txt")), "due");
}

fn capabilities() -> Vec<(String, Value)> {
    let dir = manifest().join("capabilities");
    let mut out: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .map(|e| (e.file_name().to_string_lossy().into_owned(), serde_json::from_str(&read(&e.path())).unwrap()))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    assert!(!out.is_empty());
    out
}

fn permission_ids(cap: &Value) -> Vec<String> {
    cap["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().or_else(|| p["identifier"].as_str()).unwrap().to_string())
        .collect()
}

#[test]
fn capabilities_grant_no_shell_or_fs_plugin() {
    for (file, cap) in capabilities() {
        let ids = permission_ids(&cap);
        for id in &ids {
            assert!(!id.starts_with("shell:") && !id.starts_with("fs:"), "{file}: {id}");
            // né insiemi ampi (core:default, dialog:default, …) né plugin che la WebView non usa
            assert!(!id.ends_with(":default") && !id.starts_with("dialog:") && !id.starts_with("notification:"), "{file}: {id}");
            assert!(!id.contains("allow-emit"), "{file}: la WebView non emette eventi verso altre finestre ({id})");
        }
        for p in cap["permissions"].as_array().unwrap().iter().filter(|p| p["identifier"] == "opener:allow-open-url") {
            for scope in p["allow"].as_array().unwrap() {
                let url = scope["url"].as_str().unwrap();
                assert!(url == "https://*" || url == "http://*", "{file}: opener limitato a http(s), trovato {url}");
            }
            assert!(p.get("deny").is_none());
        }
        assert!(!cap["webviews"].as_array().unwrap().iter().any(|w| w == "*"), "{file}: WebView esplicite");
    }
    // la finestra di benvenuto non apre link e non ascolta eventi
    let (_, welcome) = capabilities().into_iter().find(|(_, c)| c["webviews"] == serde_json::json!(["welcome"])).unwrap();
    assert!(permission_ids(&welcome).iter().all(|id| id.starts_with("core:window:")));
}

#[test]
fn csp_has_no_unsafe_eval_or_remote_origin() {
    let conf: Value = serde_json::from_str(&read(&manifest().join("tauri.conf.json"))).unwrap();
    let sec = &conf["app"]["security"];
    assert_eq!(sec["csp"], CSP);
    let dev = sec["devCsp"].as_str().unwrap();
    assert_eq!(dev, CSP.replace("http://ipc.localhost;", "http://ipc.localhost ws://localhost:1420;"));
    assert!(CSP.contains("form-action 'none'") && CSP.contains("object-src 'none'") && CSP.contains("base-uri 'none'"));
    for csp in [CSP, dev] {
        assert!(!csp.contains("unsafe-eval") && !csp.contains("wasm-unsafe-eval"));
        assert!(!csp.contains('*'));
        for token in csp.split([' ', ';']).filter(|t| t.contains(':')) {
            let allowed = ["data:", "blob:", "ipc:", "http://ipc.localhost", "ws://localhost:1420"];
            assert!(allowed.contains(&token), "origine non ammessa nella CSP: {token}");
        }
    }
    assert_eq!(sec["dangerousDisableAssetCspModification"], false);
    assert!(sec.get("assetProtocol").is_none());
    assert_ne!(conf["app"]["withGlobalTauri"], true);
}

/// Nomi delle funzioni marcate `#[tauri::command]` nei sorgenti.
fn declared_commands() -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![manifest().join("src")];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
                continue;
            }
            if p.extension().is_none_or(|x| x != "rs") {
                continue;
            }
            let text = read(&p);
            let mut lines = text.lines();
            while let Some(l) = lines.next() {
                if l.trim() != "#[tauri::command]" {
                    continue;
                }
                let sig = lines.by_ref().map(str::trim).find(|l| !l.starts_with("#[")).unwrap();
                let name = sig.split("fn ").nth(1).unwrap().split(['(', '<']).next().unwrap();
                out.insert(name.to_string());
            }
        }
    }
    out
}

#[test]
fn every_command_is_registered_and_listed() {
    let declared = declared_commands();
    let lib = read(&manifest().join("src/lib.rs"));
    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let registered: BTreeSet<String> = handler
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.rsplit("::").next().unwrap().to_string())
        .collect();
    assert_eq!(declared, registered, "comandi dichiarati e registrati devono coincidere");
    let doc = read(&manifest().join("../docs/sicurezza.md"));
    let missing: Vec<_> = declared.iter().filter(|c| !doc.contains(&format!("| `{c}` |"))).collect();
    assert!(missing.is_empty(), "comandi non elencati in docs/sicurezza.md: {missing:?}");
    for gone in ["project_open_folder", "project_add_folder", "project_relocate"] {
        assert!(!declared.contains(gone), "{gone} accetterebbe un percorso dalla WebView");
    }
}

#[test]
fn search_never_returns_files_outside_the_project_even_through_symlinks() {
    use code_art_lib::search::{search, SearchQuery};
    use std::sync::atomic::AtomicBool;
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let (proj, outside) = (base.join("progetto"), base.join("fuori"));
    std::fs::create_dir_all(&proj).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("segreto.txt"), "needle\n").unwrap();
    std::fs::write(proj.join("dentro.txt"), "needle\n").unwrap();
    std::os::unix::fs::symlink(&outside, proj.join("scorciatoia")).unwrap();
    std::os::unix::fs::symlink(outside.join("segreto.txt"), proj.join("link.txt")).unwrap();
    std::os::unix::fs::symlink("/etc", proj.join("etc")).unwrap();
    // anche in un progetto non fidato la ricerca funziona (sola lettura), ma resta nel progetto
    let store = store_with(&base, &[&proj], false);
    let roots = fs_tree::roots_for_label(&store, LABEL).unwrap();
    let mut paths = Vec::new();
    let q = SearchQuery { text: "needle".into(), ..Default::default() };
    let s = search(&roots, &q, &AtomicBool::new(false), |c| paths.extend(c.into_iter().map(|h| h.path)));
    assert_eq!(paths, vec![proj.join("dentro.txt").to_string_lossy().into_owned()]);
    assert_eq!(s.hits, 1);
    let etc = SearchQuery { text: "root".into(), ..Default::default() };
    let s = search(&roots, &etc, &AtomicBool::new(false), |c| assert!(c.is_empty(), "{c:?}"));
    assert_eq!(s.hits, 0);
}

/// Nessun comando git accetta dalla pagina un percorso o un nome di branch che inizia con `-`: il rifiuto viene
/// dalla validazione (errore specifico), non da git. Controllo positivo: un nome valido arriva fino a git.
#[test]
fn git_commands_refuse_dash_arguments() {
    use code_art_lib::git::write::{self, Confirm, Trasher};
    struct Never;
    impl Confirm for Never {
        fn confirm(&self, _: &str, _: &str, _: &str) -> bool {
            panic!("nessuna conferma deve essere chiesta")
        }
    }
    impl Trasher for Never {
        fn trash(&self, _: &Path) -> Result<(), String> {
            panic!("niente nel Cestino")
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let repo = base.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let init = std::process::Command::new("git")
        .current_dir(&repo)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap();
    assert!(init.success());
    let store = store_with(&base, &[&repo], true);
    let r = repo.to_string_lossy().into_owned();
    const BAD_PATH: &str = "percorso non valido";
    const BAD_BRANCH: &str = "nome di branch non valido";
    for bad in ["-f", "--force", "--all", "-D", "--orphan=x", "-"] {
        let paths = vec![bad.to_string()];
        assert_eq!(write::stage(&store, "p1", &r, &paths).unwrap_err(), BAD_PATH, "stage {bad}");
        assert_eq!(write::unstage(&store, "p1", &r, &paths).unwrap_err(), BAD_PATH, "unstage {bad}");
        assert_eq!(write::discard(&store, "p1", &r, &paths, &Never, &Never).unwrap_err(), BAD_PATH, "discard {bad}");
        assert_eq!(write::checkout(&store, "p1", &r, bad).unwrap_err(), BAD_BRANCH, "checkout {bad}");
        assert_eq!(write::create_branch(&store, "p1", &r, bad, None, true).unwrap_err(), BAD_BRANCH, "create {bad}");
        assert_eq!(write::create_branch(&store, "p1", &r, "ok", Some(bad), false).unwrap_err(), BAD_BRANCH, "from {bad}");
        assert_eq!(write::delete_branch(&store, "p1", &r, bad, &Never).unwrap_err(), BAD_BRANCH, "delete {bad}");
        assert_eq!(write::merge(&store, "p1", &r, bad).unwrap_err(), BAD_BRANCH, "merge {bad}");
    }
    // controllo positivo: nomi validi superano la validazione e l'errore arriva da git
    assert!(write::stage(&store, "p1", &r, &["manca.txt".to_string()]).unwrap_err().starts_with("git: "));
    assert_eq!(write::checkout(&store, "p1", &r, "manca").unwrap_err(), "Il branch «manca» non esiste");
}

/// Comandi della tappa 2 che avviano processi o scrivono sul disco: tutti rifiutano un progetto non fidato
/// (verificato da `untrusted_tests::every_process_or_write_command_refuses_an_untrusted_project`, nel crate).
/// Un comando nuovo con questi prefissi rompe il test finché non lo si aggiunge qui E a quella prova.
const TRUST_GATED: &[&str] = &[
    "git_repos", "git_status", "git_diff", "git_branches", "git_log", "git_stage", "git_unstage", "git_discard", "git_revert", "git_commit",
    "git_checkout", "git_create_branch", "git_delete_branch", "git_merge", "git_merge_abort", "git_init", "git_remote_op",
    "gh_remote", "gh_repo_create", "gh_pr_list", "gh_pr_checks", "gh_pr_create", "gh_pr_merge", "lsp_start", "lsp_send",
    "search_replace", "ssh_servers", "ssh_server_save", "ssh_server_delete", "ssh_password_set", "ssh_password_clear",
    "ssh_connect", "ssh_disconnect", "ssh_states", "ssh_home", "ssh_list", "ssh_read", "ssh_write", "ssh_mkdir", "ssh_rename",
    "ssh_delete", "ssh_upload", "ssh_download", "ssh_clipboard_write", "ssh_clipboard_state", "ssh_paste", "ssh_duplicate", "pty_spawn_ssh", "db_connections", "db_connection_save", "db_connection_delete",
    "db_password_set", "db_password_clear", "db_history", "db_history_add",
    "db_oracle_client_status", "db_oracle_client_pick", "db_connect", "db_disconnect", "db_states", "db_pg_tree", "db_pg_columns", "db_pg_preview_edits", "db_pg_apply_edits", "db_ora_tree", "db_ora_columns", "db_ora_preview_edits", "db_ora_apply_edits", "db_mongo_tree", "db_mongo_find", "db_mongo_aggregate", "db_mongo_replace", "db_mongo_insert", "db_mongo_delete", "db_query", "db_query_more", "db_query_close", "db_query_cancel", "db_export",
];
/// Eccezioni volute: dalla finestra di benvenuto, senza eseguire codice di un progetto; `git_cancel`, `lsp_stop` e `ssh_transfer_cancel`
/// fermano soltanto processi già avviati dalla finestra stessa.
const NO_TRUST_NEEDED: &[&str] = &["gh_accounts", "gh_repo_list", "gh_clone", "git_cancel", "lsp_stop", "ssh_transfer_cancel"];

#[test]
fn new_process_commands_are_all_classified() {
    let declared = declared_commands();
    for c in declared.iter().filter(|c| ["git_", "gh_", "lsp_", "ssh_", "db_"].iter().any(|p| c.starts_with(p)) || *c == "search_replace" || *c == "pty_spawn_ssh") {
        assert!(TRUST_GATED.contains(&c.as_str()) || NO_TRUST_NEEDED.contains(&c.as_str()), "{c}: classificalo in security.rs");
    }
    for c in TRUST_GATED.iter().chain(NO_TRUST_NEEDED) {
        assert!(declared.contains(*c), "{c} non esiste più");
    }
}

/// File sorgente non di test della tappa 2 (senza il modulo `#[cfg(test)]` finale né i file `tests.rs`).
fn stage2_sources() -> Vec<(String, String)> {
    let src = manifest().join("src");
    let mut files = vec![src.join("search.rs"), src.join("tools.rs"), src.join("github.rs")];
    for dir in ["git", "github", "lsp"] {
        let mut stack = vec![src.join(dir)];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    files.push(p);
                }
            }
        }
    }
    files
        .into_iter()
        .filter(|p| !p.file_name().is_some_and(|n| n == "tests.rs" || n == "testutil.rs"))
        .map(|p| {
            let text = read(&p);
            let prod = text.split("\n#[cfg(test)]").next().unwrap().to_string();
            (p.strip_prefix(&src).unwrap().display().to_string(), prod)
        })
        .collect()
}

#[test]
fn stage2_sources_never_spawn_a_shell() {
    let files = stage2_sources();
    assert!(files.len() >= 8, "{} file trovati", files.len());
    for (name, text) in files {
        for shell in ["\"sh\"", "\"bash\"", "\"zsh\"", "\"/bin/sh\"", "\"/bin/bash\"", "\"/bin/zsh\"", "\"SHELL\""] {
            assert!(!text.contains(shell), "{name}: usa una shell ({shell}); i processi vanno avviati con lista di argomenti");
        }
        // nessun riferimento a una shell, quindi nessun `-c` che esegua testo composto (`git -c chiave=valore` e
        // `git switch -c` sono opzioni di git, non di una shell)
    }
}

#[test]
fn gh_token_appears_only_in_github_rs() {
    let src = manifest().join("src");
    let mut stack = vec![src.clone()];
    let mut found = Vec::new();
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "rs") && p.file_name().is_none_or(|n| n != "tests.rs") {
                let text = read(&p);
                let prod = text.split("\n#[cfg(test)]").next().unwrap();
                if prod.contains("GH_TOKEN") {
                    found.push(p.strip_prefix(&src).unwrap().display().to_string());
                }
            }
        }
    }
    assert_eq!(found, vec!["github.rs".to_string()]);
}

/// Misura (non parte della suite normale): `cargo test --release --test security search_speed -- --ignored --nocapture`.
/// Cerca una parola comune nel repository e dentro `node_modules`.
#[test]
#[ignore]
fn search_speed_on_this_repo() {
    use code_art_lib::search::{search, SearchQuery};
    use std::sync::atomic::AtomicBool;
    let repo = manifest().parent().unwrap().to_path_buf();
    // "the" è comune (nell'albero grande raggiunge il tetto di 10 000 risultati); "zzqqxx" non trova nulla e
    // costringe a leggere tutti i file: il caso peggiore.
    let q = SearchQuery { text: std::env::var("SEARCH_WORD").unwrap_or("the".into()), ..Default::default() };
    // La ricerca salta `node_modules` (rumore e `.gitignore`): per misurarla su un albero grande si cerca anche
    // dentro `node_modules` come radice.
    for root in [repo.clone(), repo.join("node_modules")] {
        for round in 1..=3 {
            let t = std::time::Instant::now();
            let s = search(std::slice::from_ref(&root), &q, &AtomicBool::new(false), |_| {});
            println!("{} giro {round}: {:?}, {:?}", root.file_name().unwrap().to_string_lossy(), t.elapsed(), s);
        }
    }
}
