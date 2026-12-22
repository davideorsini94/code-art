mod browser;
mod claude;
/// Pubblico per i test di integrazione (argomenti dei comandi git).
pub mod git;
/// Pubblici per i test di integrazione (`tests/security.rs`): confinamento dei percorsi, store, fiducia.
mod edit_keys;
pub mod fs_ops;
pub mod fs_tree;
mod github;
mod lifecycle;
mod limits;
mod lsp;
mod projects;
mod pty;
pub mod search;
pub mod db;
pub mod ssh;
pub mod store;
mod tools;
mod trasher;
#[cfg(test)]
mod untrusted_tests;
pub mod trust;

use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Manager, RunEvent, WindowEvent};

/// Blocca un mutex anche se un altro thread è andato in panic tenendolo (lo stato resta usabile).
pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // misura di avvio, attiva solo con CODEART_TIMING=1: ms dall'inizio di `run`
    let timing = std::env::var_os("CODEART_TIMING").is_some_and(|v| v == "1");
    let t0 = std::time::Instant::now();
    let app = tauri::Builder::default()
        .on_page_load(move |window, payload| {
            if timing && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                eprintln!("[timing] pagina caricata in {} ms ({})", t0.elapsed().as_millis(), window.label());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(projects::Quitting::default())
        .manage(fs_tree::Watchers::default())
        .manage(Arc::new(fs_ops::Cut::default()))
        .manage(Arc::new(ssh::clip::RemoteClip::default()))
        .manage(Arc::new(edit_keys::EditKeys::default()))
        .manage(pty::Ptys::default())
        .manage(search::Searches::default())
        .manage(Arc::new(git::remote::RemoteOps::default()))
        .manage(Arc::new(lsp::Lsp::default()))
        .manage(trust::TrustPrompts::default())
        .manage(claude::sessions::SessionWatchers::default())
        .manage(claude::sessions::MetaCache::default())
        .manage(claude::delete::DeletePrompts::default())
        // niente script dell'opener che intercetta i link: la pagina dell'app li gestisce da sé (links.ts, openExternal)
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .setup(move |app| {
            edit_keys::install(app.handle(), app.state::<Arc<edit_keys::EditKeys>>().inner().clone());
            let dir = app.path().home_dir()?.join("Library/Application Support/CodeArt");
            let store = store::Store::open(&dir.join("codeart.db"))?;
            let launch = claude::engine::app_launch();
            let life = Arc::new(lifecycle::Lifecycle::default());
            // ogni cambio di stato passa da qui: numero sul Dock e notifiche
            let sink: Arc<dyn claude::engine::EventSink> = Arc::new(lifecycle::LifecycleSink {
                inner: Arc::new(claude::engine::TauriSink(app.handle().clone())),
                app: app.handle().clone(),
                life: life.clone(),
                store: store.clone(),
            });
            let engine = claude::engine::Engine::new(
                launch.clone(),
                store.clone(),
                sink.clone(),
                claude::sessions::default_root(),
                claude::engine::image_dir(),
            );
            let titles = claude::titles::TitleQueue::new(
                store.clone(),
                sink,
                claude::sessions::default_root(),
                std::sync::Arc::new(claude::titles::ClaudeRunner::new(launch.clone())),
            );
            engine.set_titles(titles.clone());
            // browser interno: registro delle schede e strumenti di Claude (server MCP `codeart`)
            let browser_registry = std::sync::Arc::new(browser::registry::Registry::default());
            let browser_agent = std::sync::Arc::new(browser::agent::Agent::new(
                browser::agent::TauriNative { app: app.handle().clone(), registry: browser_registry.clone() },
                browser_registry.clone(),
            ));
            // soglie dei limiti d'uso: letture da `/usage` (nessun consumo) e dagli eventi della CLI
            let usage_launch = launch.clone();
            let limits = limits::controller::Limits::new(
                store.clone(),
                Box::new(move || {
                    let l = &**usage_launch;
                    let claude = l.claude.as_ref()?;
                    let text = limits::usage::fetch_usage(claude, &l.env).ok()?;
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
                    Some(limits::usage::parse_usage(&text, now, &limits::usage::LocalClock))
                }),
                Box::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)),
            );
            limits.set_ops(std::sync::Arc::new(claude::engine::EngineOps(engine.clone())));
            // strumenti del server MCP `codeart`: browser interno e soglie dei limiti
            engine.set_browser(std::sync::Arc::new(limits::tools::AppTools { browser: browser_agent, limits: limits.clone() }));
            engine.set_limits(limits.clone());
            limits.start();
            app.manage(limits);
            app.manage(engine);
            app.manage(browser_registry);
            app.manage(titles);
            app.manage(store.clone());
            app.manage(life.clone());
            // connessioni SSH: valgono per tutta l'app (un server può comparire in più finestre), quindi `ssh:state`
            // va a tutte le finestre; non contiene segreti (id del server, stato, messaggio d'errore di ssh)
            let handle = app.handle().clone();
            let emit: ssh::conn::Emitter = Arc::new(move |e: ssh::conn::StateEvent| {
                use tauri::Emitter;
                let _ = handle.emit("ssh:state", e);
            });
            let ssh_conns = Arc::new(ssh::conn::Connections::new(ssh::conn::SshPaths::new(dir.clone()), emit));
            app.manage(ssh_conns.clone());
            // sessioni dei database: come `ssh:state`, `db:state` va a tutte le finestre (id, stato, messaggio senza segreti)
            let handle = app.handle().clone();
            let db_emit: db::pg::Emitter = Arc::new(move |e: ssh::conn::StateEvent| {
                use tauri::Emitter;
                let _ = handle.emit("db:state", e);
            });
            app.manage(Arc::new(db::mongo::MongoSessions::new(ssh_conns.clone(), db_emit.clone())));
            app.manage(Arc::new(db::ora::OraSessions::new(ssh_conns.clone(), db_emit.clone())));
            app.manage(Arc::new(db::pg::Sessions::new(ssh_conns, db_emit)));
            app.manage(Arc::new(db::pg_query::Queries::new()));
            app.manage(Arc::new(ssh::transfer::Transfers::default()));
            lifecycle::register_notification_clicks(app.handle(), life.clone());
            lifecycle::update_badge(app.handle(), &life, &store);
            projects::rebuild_menu(app.handle())?;
            projects::restore_windows(app.handle())?;
            if timing {
                eprintln!("[timing] finestra creata in {} ms", t0.elapsed().as_millis());
            }
            Ok(())
        })
        .on_menu_event(|app, event| projects::on_menu_event(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } => lifecycle::on_close_requested(window, api),
                WindowEvent::Focused(true) => lifecycle::on_window_focused(window.app_handle(), window.label()),
                WindowEvent::Destroyed => projects::on_window_destroyed(window.app_handle(), window.label()),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            projects::project_current,
            projects::project_rename,
            projects::project_pick_and_add_folder,
            projects::project_pick_relocate,
            projects::project_missing_folders,
            projects::project_pick_and_open,
            projects::project_branch,
            projects::settings_get,
            projects::settings_set,
            projects::project_setting_get,
            projects::project_setting_set,
            fs_tree::fs_list,
            fs_tree::fs_create,
            fs_tree::fs_rename,
            fs_tree::fs_trash,
            fs_tree::fs_read,
            fs_tree::fs_read_bytes,
            fs_tree::fs_stat,
            fs_tree::fs_write,
            fs_tree::fs_all_files,
            fs_ops::fs_clipboard_write,
            fs_ops::fs_clipboard_state,
            fs_ops::fs_paste,
            fs_ops::fs_duplicate,
            fs_ops::fs_reveal,
            edit_keys::edit_keys_claim,
            git::write::git_revert,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_pick_cwd,
            pty::pty_spawn_ssh,
            claude::sessions::conv_list,
            claude::sessions::conv_history,
            claude::sessions::conv_search,
            claude::commands::claude_check,
            claude::commands::claude_models,
            claude::commands::conv_start,
            claude::commands::conv_send,
            claude::commands::conv_edit,
            claude::commands::limits_state,
            claude::commands::limits_rule_clear,
            claude::commands::limits_resume,
            browser::commands::browser_create,
            browser::commands::browser_close,
            browser::commands::browser_set_bounds,
            browser::commands::browser_set_visible,
            browser::commands::browser_activate,
            browser::commands::browser_go,
            browser::commands::browser_focus_page,
            browser::commands::browser_snapshot,
            browser::commands::browser_tabs,
            claude::commands::conv_answer,
            claude::commands::conv_interrupt,
            claude::commands::conv_set_model,
            claude::commands::conv_remote_control,
            claude::commands::conv_remote_states,
            claude::commands::conv_set_effort,
            claude::commands::conv_set_permission_mode,
            claude::commands::conv_mark_viewed,
            claude::commands::conv_archive,
            claude::commands::conv_delete,
            claude::commands::conv_save_image,
            claude::commands::conv_save_attachment,
            claude::commands::conv_pending,
            claude::titles::conv_rename,
            claude::titles::conv_unlock_title,
            db::db_connections,
            db::db_connection_save,
            db::db_connection_delete,
            db::db_password_set,
            db::db_password_clear,
            db::db_history,
            db::db_history_add,
            db::oracle_client::db_oracle_client_status,
            db::oracle_client::db_oracle_client_pick,
            db::db_connect,
            db::db_disconnect,
            db::db_states,
            db::db_pg_tree,
            db::db_pg_columns,
            db::db_pg_preview_edits,
            db::db_pg_apply_edits,
            db::db_ora_tree,
            db::db_ora_columns,
            db::db_ora_preview_edits,
            db::db_ora_apply_edits,
            db::db_mongo_tree,
            db::db_mongo_find,
            db::db_mongo_aggregate,
            db::db_mongo_replace,
            db::db_mongo_insert,
            db::db_mongo_delete,
            db::db_query,
            db::db_query_more,
            db::db_query_close,
            db::db_export,
            db::db_query_cancel,
            ssh::ssh_servers,
            ssh::ssh_server_save,
            ssh::ssh_server_delete,
            ssh::ssh_password_set,
            ssh::ssh_password_clear,
            ssh::ssh_connect,
            ssh::ssh_disconnect,
            ssh::ssh_states,
            ssh::ssh_home,
            ssh::ssh_list,
            ssh::ssh_read,
            ssh::ssh_write,
            ssh::ssh_mkdir,
            ssh::ssh_rename,
            ssh::ssh_delete,
            ssh::clip::ssh_clipboard_write,
            ssh::clip::ssh_clipboard_state,
            ssh::clip::ssh_paste,
            ssh::clip::ssh_duplicate,
            ssh::transfer::ssh_upload,
            ssh::transfer::ssh_download,
            ssh::transfer::ssh_transfer_cancel,
            trust::trust_check,
            trust::trust_accept,
            lifecycle::editor_set_dirty,
            tools::tools_check,
            search::search_start,
            search::search_cancel,
            search::search_replace,
            git::git_repos,
            git::git_status,
            git::git_diff,
            git::git_branches,
            git::git_log,
            git::write::git_stage,
            git::write::git_unstage,
            git::write::git_discard,
            git::write::git_commit,
            git::write::git_checkout,
            git::write::git_create_branch,
            git::write::git_delete_branch,
            git::write::git_merge,
            git::write::git_merge_abort,
            git::write::git_init,
            git::remote::git_remote_op,
            git::remote::git_cancel,
            github::gh_accounts,
            github::gh_repo_list,
            github::gh_clone,
            github::gh_remote,
            github::gh_repo_create,
            github::gh_pr_list,
            github::gh_pr_checks,
            github::gh_pr_create,
            github::gh_pr_merge,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        match event {
            // senza codice = chiusa l'ultima finestra: l'app resta viva (i processi in sottofondo e il Dock);
            // con codice = uscita vera (`app.exit`)
            RunEvent::ExitRequested { code, api, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                } else {
                    projects::mark_quitting(app);
                }
            }
            RunEvent::Reopen { has_visible_windows, .. } => lifecycle::on_reopen(app, has_visible_windows),
            // i processi `claude` non sopravvivono all'app (la chiusura di una finestra invece non li ferma);
            // l'uscita dal Dock o dal sistema arriva qui senza `ExitRequested`
            RunEvent::Exit => {
                projects::mark_quitting(app);
                app.state::<claude::engine::Engine>().stop_all();
                app.state::<Arc<lsp::Lsp>>().stop_all();
                // git e `gh` in corso: SIGTERM e attesa, altrimenti morirebbero di SIGPIPE lasciando `index.lock`
                app.state::<Arc<git::remote::RemoteOps>>().stop_all();
                // sessioni dei database e relativi inoltri SSH, prima di chiudere le connessioni SSH
                if let Some(s) = app.try_state::<Arc<db::pg::Sessions>>() {
                    s.close_all();
                }
                if let Some(s) = app.try_state::<Arc<db::mongo::MongoSessions>>() {
                    s.close_all();
                }
                if let Some(s) = app.try_state::<Arc<db::ora::OraSessions>>() {
                    s.close_all();
                }
                // connessioni SSH condivise: `ssh -O exit` prima di fermare i processi (servono `run_tool`)
                if let Some(c) = app.try_state::<Arc<ssh::conn::Connections>>() {
                    c.close_all();
                }
                tools::stop_all();
            }
            _ => {}
        }
    });
}
