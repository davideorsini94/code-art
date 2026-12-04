use rusqlite::{params, Connection, OptionalExtension};
use crate::claude::Conversation;
use crate::db::{DbConnection, DbKind, DbTls, HistoryEntry, HISTORY_KEEP};
use crate::ssh::{Server, ServerSource};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub type Result<T> = std::result::Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    /// folders[0] = cartella principale
    pub folders: Vec<String>,
}

/// Clonabile: le copie condividono la stessa connessione (il motore la usa dai suoi thread).
#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  folders_json TEXT NOT NULL,
  last_opened INTEGER NOT NULL DEFAULT 0,
  was_open INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  session_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  prev_title TEXT,
  title_changed_at INTEGER,
  title_locked INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idle',
  owned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  last_activity INTEGER NOT NULL DEFAULT 0,
  turn_count INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  permission_mode TEXT NOT NULL DEFAULT '',
  context_used_pct REAL,
  title_turn INTEGER,
  seen_turn INTEGER
);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id);
CREATE TABLE IF NOT EXISTS trusted_folders (
  path TEXT PRIMARY KEY
);
";

/// Migrazioni dello schema, in ordine: la voce `i` porta il database alla versione `i + 1` (`PRAGMA user_version`).
/// La versione 1 è lo schema della tappa 1; un database creato prima del versionamento (versione 0, tabelle già
/// presenti) la riceve senza cambiamenti (`IF NOT EXISTS`). Uno schema nuovo si aggiunge in coda, mai modificando
/// le voci esistenti.
const SSH_SERVERS: &str = "
CREATE TABLE ssh_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  user TEXT,
  port INTEGER,
  identity_file TEXT,
  start_dir TEXT
);
";

const DB_CONNECTIONS: &str = "
CREATE TABLE db_connections (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  user TEXT,
  database TEXT,
  tls TEXT NOT NULL,
  accept_invalid_certs INTEGER NOT NULL DEFAULT 0,
  ssh_server_id TEXT
);
CREATE TABLE db_history (
  id INTEGER PRIMARY KEY,
  connection_id TEXT NOT NULL,
  text TEXT NOT NULL,
  at_ms INTEGER NOT NULL
);
CREATE INDEX idx_db_history_connection ON db_history(connection_id, id);
";

/// Livello di thinking per conversazione (`None` = predefinito di claude).
const CONV_EFFORT: &str = "ALTER TABLE conversations ADD COLUMN effort TEXT;";

/// Regole dei limiti d'uso per conversazione (src-tauri/src/limits).
const USAGE_RULES: &str = "
CREATE TABLE usage_rules (
  session_id TEXT PRIMARY KEY,
  five_hour_pct INTEGER,
  weekly_pct INTEGER,
  auto_resume INTEGER NOT NULL DEFAULT 0,
  paused_window TEXT,
  paused_until INTEGER,
  pause_at_turn_end INTEGER NOT NULL DEFAULT 0,
  suspended_five_until INTEGER,
  suspended_weekly_until INTEGER,
  warned_five_reset INTEGER,
  warned_weekly_reset INTEGER
);";

const MIGRATIONS: &[&str] = &[SCHEMA, SSH_SERVERS, DB_CONNECTIONS, CONV_EFFORT, USAGE_RULES];

/// Regola di una conversazione: fin dove lavorare (percentuali 1–100 dei limiti di 5 ore e settimanale), se riprendere
/// da sola, e lo stato (pausa, sospensioni decise dall'utente, avvisi già mandati per una finestra).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRule {
    pub session_id: String,
    pub five_hour_pct: Option<u8>,
    pub weekly_pct: Option<u8>,
    pub auto_resume: bool,
    /// `five_hour` o `weekly` mentre è in pausa per quel limite.
    pub paused_window: Option<String>,
    /// Quando il limite che l'ha fermata si azzera (Unix s).
    pub paused_until: Option<i64>,
    /// Regola data con il limite già superato: pausa alla fine del turno in corso.
    pub pause_at_turn_end: bool,
    pub suspended_five_until: Option<i64>,
    pub suspended_weekly_until: Option<i64>,
    pub warned_five_reset: Option<i64>,
    pub warned_weekly_reset: Option<i64>,
}

fn usage_rule_row(r: &rusqlite::Row) -> rusqlite::Result<UsageRule> {
    Ok(UsageRule {
        session_id: r.get(0)?,
        five_hour_pct: r.get(1)?,
        weekly_pct: r.get(2)?,
        auto_resume: r.get(3)?,
        paused_window: r.get(4)?,
        paused_until: r.get(5)?,
        pause_at_turn_end: r.get(6)?,
        suspended_five_until: r.get(7)?,
        suspended_weekly_until: r.get(8)?,
        warned_five_reset: r.get(9)?,
        warned_weekly_reset: r.get(10)?,
    })
}

const USAGE_RULE_COLS: &str = "session_id, five_hour_pct, weekly_pct, auto_resume, paused_window, paused_until, pause_at_turn_end, suspended_five_until, suspended_weekly_until, warned_five_reset, warned_weekly_reset";

/// Applica le migrazioni mancanti, ciascuna in una transazione insieme al nuovo `user_version`. Un database di una
/// versione più recente (app tornata indietro) resta com'è.
fn migrate(conn: &mut Connection, migrations: &[&str]) -> Result<()> {
    let current: usize = conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).map_err(err)?.max(0) as usize;
    for (i, sql) in migrations.iter().enumerate().skip(current) {
        let tx = conn.transaction().map_err(err)?;
        tx.execute_batch(sql).map_err(err)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1)).map_err(err)?;
        tx.commit().map_err(err)?;
    }
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

const CONV_SELECT: &str = "SELECT session_id, project_id, cwd, title, prev_title, title_changed_at, title_locked, summary,
  status, owned, archived, last_activity, turn_count, model, permission_mode, context_used_pct, effort FROM conversations";

fn row_to_conversation(r: &rusqlite::Row) -> rusqlite::Result<Conversation> {
    Ok(Conversation {
        session_id: r.get(0)?,
        project_id: r.get(1)?,
        cwd: r.get(2)?,
        title: r.get(3)?,
        prev_title: r.get(4)?,
        title_changed_at: r.get(5)?,
        title_locked: r.get(6)?,
        summary: r.get(7)?,
        status: r.get(8)?,
        owned: r.get(9)?,
        archived: r.get(10)?,
        last_activity: r.get(11)?,
        turn_count: r.get(12)?,
        model: r.get(13)?,
        permission_mode: r.get(14)?,
        context_used_pct: r.get(15)?,
        effort: r.get(16)?,
        maybe_open_elsewhere: false,
    })
}

fn row_to_project(row: &rusqlite::Row) -> rusqlite::Result<(String, String, String)> {
    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
}

fn build_project(raw: (String, String, String)) -> Result<Project> {
    let folders: Vec<String> = serde_json::from_str(&raw.2).map_err(err)?;
    Ok(Project { id: raw.0, name: raw.1, folders })
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(err)?;
        }
        let mut conn = Connection::open(path).map_err(err)?;
        migrate(&mut conn, MIGRATIONS)?;
        conn.execute(
            "INSERT OR IGNORE INTO settings(key, value) VALUES ('default_permission_mode', 'bypassPermissions')",
            [],
        )
        .map_err(err)?;
        Ok(Store { conn: Arc::new(Mutex::new(conn)) })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Inserisce o aggiorna nome e cartelle; non tocca `last_opened` né `was_open` di un progetto esistente.
    pub fn upsert_project(&self, p: &Project) -> Result<()> {
        let folders = serde_json::to_string(&p.folders).map_err(err)?;
        self.conn()
            .execute(
                "INSERT INTO projects(id, name, folders_json, last_opened, was_open) VALUES (?1, ?2, ?3, ?4, 0)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, folders_json = excluded.folders_json",
                params![p.id, p.name, folders, now_ms()],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn get_project(&self, id: &str) -> Result<Option<Project>> {
        let raw = self
            .conn()
            .query_row("SELECT id, name, folders_json FROM projects WHERE id = ?1", [id], row_to_project)
            .optional()
            .map_err(err)?;
        raw.map(build_project).transpose()
    }

    /// Più recenti per primi.
    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT id, name, folders_json FROM projects ORDER BY last_opened DESC, name")
            .map_err(err)?;
        let rows = stmt.query_map([], row_to_project).map_err(err)?;
        rows.map(|r| build_project(r.map_err(err)?)).collect()
    }

    /// Imposta il flag "aperto" e, se true, aggiorna `last_opened`.
    pub fn set_open_flag(&self, id: &str, open: bool) -> Result<()> {
        let conn = self.conn();
        if open {
            conn.execute(
                "UPDATE projects SET was_open = 1, last_opened = ?2 WHERE id = ?1",
                params![id, now_ms()],
            )
        } else {
            conn.execute("UPDATE projects SET was_open = 0 WHERE id = ?1", [id])
        }
        .map_err(err)?;
        Ok(())
    }

    /// Nuova sessione: solo `keep` resta fra i progetti da riaprire all'avvio.
    pub fn clear_open_flags_except(&self, keep: &str) -> Result<()> {
        self.conn().execute("UPDATE projects SET was_open = 0 WHERE id <> ?1", [keep]).map(|_| ()).map_err(err)
    }

    pub fn open_projects(&self) -> Result<Vec<Project>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT id, name, folders_json FROM projects WHERE was_open = 1 ORDER BY last_opened")
            .map_err(err)?;
        let rows = stmt.query_map([], row_to_project).map_err(err)?;
        rows.map(|r| build_project(r.map_err(err)?)).collect()
    }

    /// Inserisce una sessione nuova (owned=false, idle, permessi dal default) oppure aggiorna SOLO
    /// cwd, last_activity e turn_count di una già nota: titolo, archiviazione, letto/non letto restano.
    /// Per le conversazioni pilotate da Code Art (`owned = 1`) `turn_count` (e lo stato) li scrive solo il motore,
    /// che conta ogni fine turno (anche i comandi slash): il conteggio dei prompt del file non lo sovrascrive.
    pub fn upsert_synced_conversation(
        &self,
        project_id: &str,
        session_id: &str,
        cwd: &str,
        title: &str,
        last_activity: i64,
        turn_count: i64,
    ) -> Result<()> {
        let conn = self.conn();
        let mode: String = conn
            .query_row("SELECT value FROM settings WHERE key = 'default_permission_mode'", [], |r| r.get(0))
            .optional()
            .map_err(err)?
            .unwrap_or_default();
        conn.execute(
            "INSERT INTO conversations(session_id, project_id, cwd, title, last_activity, turn_count, permission_mode)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(session_id) DO UPDATE SET
               cwd = excluded.cwd, last_activity = excluded.last_activity,
               turn_count = CASE WHEN conversations.owned = 1 THEN conversations.turn_count ELSE excluded.turn_count END",
            params![session_id, project_id, cwd, title, last_activity, turn_count, mode],
        )
        .map_err(err)?;
        Ok(())
    }

    pub fn get_conversation(&self, session_id: &str) -> Result<Option<Conversation>> {
        self.conn()
            .query_row(&format!("{CONV_SELECT} WHERE session_id = ?1"), [session_id], row_to_conversation)
            .optional()
            .map_err(err)
    }

    /// Più recenti per primi.
    pub fn list_conversations(&self, project_id: &str) -> Result<Vec<Conversation>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!("{CONV_SELECT} WHERE project_id = ?1 ORDER BY last_activity DESC, session_id"))
            .map_err(err)?;
        let rows = stmt.query_map([project_id], row_to_conversation).map_err(err)?;
        rows.map(|r| r.map_err(err)).collect()
    }

    /// Nuova conversazione avviata da Code Art (owned, idle).
    pub fn insert_owned_conversation(
        &self,
        project_id: &str,
        session_id: &str,
        cwd: &str,
        model: Option<&str>,
        permission_mode: &str,
    ) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO conversations(session_id, project_id, cwd, owned, last_activity, model, permission_mode, seen_turn)
                 VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, 0)",
                params![session_id, project_id, cwd, now_ms(), model, permission_mode],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Stato della macchina degli stati salvato: (status, turn_count, seen_turn).
    pub fn conversation_state(&self, session_id: &str) -> Result<Option<(String, i64, Option<i64>)>> {
        self.conn()
            .query_row(
                "SELECT status, turn_count, seen_turn FROM conversations WHERE session_id = ?1",
                [session_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(err)
    }

    /// Salva lo stato della macchina degli stati; `touch` aggiorna anche `last_activity`.
    pub fn save_conversation_state(&self, session_id: &str, status: &str, turn_count: i64, seen_turn: i64, touch: bool) -> Result<()> {
        self.conn()
            .execute(
                "UPDATE conversations SET status = ?2, turn_count = ?3, seen_turn = ?4,
                   last_activity = CASE WHEN ?5 THEN ?6 ELSE last_activity END
                 WHERE session_id = ?1",
                params![session_id, status, turn_count, seen_turn, touch, now_ms()],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Imposta `owned = 1` e riporta a `waiting` uno stato `working` rimasto da un processo che non c'è più.
    pub fn mark_conversation_owned(&self, session_id: &str) -> Result<()> {
        self.conn()
            .execute(
                "UPDATE conversations SET owned = 1, status = CASE status WHEN 'working' THEN 'waiting' ELSE status END
                 WHERE session_id = ?1",
                [session_id],
            )
            .map_err(err)?;
        Ok(())
    }

    /// All'avvio dell'app nessun processo è vivo: gli stati `working` salvati diventano `waiting`.
    /// Restituisce le sessioni il cui turno è rimasto a metà.
    pub fn reset_working_conversations(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let ids = {
            let mut stmt = conn.prepare("SELECT session_id FROM conversations WHERE status = 'working'").map_err(err)?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
            rows.collect::<std::result::Result<Vec<_>, _>>().map_err(err)?
        };
        conn.execute("UPDATE conversations SET status = 'waiting' WHERE status = 'working'", []).map_err(err)?;
        Ok(ids)
    }

    /// Conversazioni `waiting` non archiviate, di tutti i progetti (numero sul Dock).
    pub fn waiting_total(&self) -> Result<usize> {
        let n: i64 = self
            .conn()
            .query_row("SELECT COUNT(*) FROM conversations WHERE status = 'waiting' AND archived = 0", [], |r| r.get(0))
            .map_err(err)?;
        Ok(n.max(0) as usize)
    }

    pub fn set_conversation_model(&self, session_id: &str, model: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET model = ?2 WHERE session_id = ?1", params![session_id, model])
            .map_err(err)?;
        Ok(())
    }

    pub fn set_conversation_effort(&self, session_id: &str, effort: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET effort = ?2 WHERE session_id = ?1", params![session_id, effort])
            .map_err(err)?;
        Ok(())
    }

    pub fn set_conversation_permission_mode(&self, session_id: &str, mode: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET permission_mode = ?2 WHERE session_id = ?1", params![session_id, mode])
            .map_err(err)?;
        Ok(())
    }

    pub fn set_conversation_context(&self, session_id: &str, pct: f64) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET context_used_pct = ?2 WHERE session_id = ?1", params![session_id, pct])
            .map_err(err)?;
        Ok(())
    }

    pub fn delete_conversation(&self, session_id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM conversations WHERE session_id = ?1", [session_id]).map_err(err)?;
        self.usage_rule_delete(session_id)
    }

    /// Archiviare toglie anche la regola dei limiti d'uso (una conversazione archiviata non lavora più).
    pub fn set_conversation_archived(&self, session_id: &str, archived: bool) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET archived = ?2 WHERE session_id = ?1", params![session_id, archived])
            .map_err(err)?;
        if archived {
            self.usage_rule_delete(session_id)?;
        }
        Ok(())
    }

    pub fn usage_rule_get(&self, session_id: &str) -> Result<Option<UsageRule>> {
        use rusqlite::OptionalExtension;
        self.conn()
            .query_row(&format!("SELECT {USAGE_RULE_COLS} FROM usage_rules WHERE session_id = ?1"), [session_id], usage_rule_row)
            .optional()
            .map_err(err)
    }

    pub fn usage_rule_list(&self) -> Result<Vec<UsageRule>> {
        let c = self.conn();
        let mut st = c.prepare(&format!("SELECT {USAGE_RULE_COLS} FROM usage_rules ORDER BY session_id")).map_err(err)?;
        let rows = st.query_map([], usage_rule_row).map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }

    pub fn usage_rule_set(&self, r: &UsageRule) -> Result<()> {
        self.conn()
            .execute(
                &format!("INSERT OR REPLACE INTO usage_rules({USAGE_RULE_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)"),
                params![
                    r.session_id,
                    r.five_hour_pct,
                    r.weekly_pct,
                    r.auto_resume,
                    r.paused_window,
                    r.paused_until,
                    r.pause_at_turn_end,
                    r.suspended_five_until,
                    r.suspended_weekly_until,
                    r.warned_five_reset,
                    r.warned_weekly_reset
                ],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn usage_rule_delete(&self, session_id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM usage_rules WHERE session_id = ?1", [session_id]).map_err(err)?;
        Ok(())
    }

    pub fn title_turn(&self, session_id: &str) -> Result<Option<i64>> {
        let v: Option<Option<i64>> = self
            .conn()
            .query_row("SELECT title_turn FROM conversations WHERE session_id = ?1", [session_id], |r| r.get(0))
            .optional()
            .map_err(err)?;
        Ok(v.flatten())
    }

    /// `title_turn` di ogni conversazione del progetto (`None` = mai titolata).
    pub fn title_turns(&self, project_id: &str) -> Result<std::collections::HashMap<String, Option<i64>>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT session_id, title_turn FROM conversations WHERE project_id = ?1").map_err(err)?;
        let rows = stmt.query_map([project_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))).map_err(err)?;
        rows.map(|r| r.map_err(err)).collect()
    }

    /// Salva titolo e riassunto generati, solo se nel frattempo la conversazione non è stata bloccata
    /// (titolo scelto dall'utente) né archiviata. Restituisce true se la riga è stata aggiornata.
    pub fn apply_title_result(&self, c: &Conversation, title_turn: i64) -> Result<bool> {
        let n = self
            .conn()
            .execute(
                "UPDATE conversations SET title = ?2, prev_title = ?3, title_changed_at = ?4, summary = ?5, title_turn = ?6
                 WHERE session_id = ?1 AND title_locked = 0 AND archived = 0",
                params![c.session_id, c.title, c.prev_title, c.title_changed_at, c.summary, title_turn],
            )
            .map_err(err)?;
        Ok(n > 0)
    }

    /// Titolo scelto dall'utente: blocca la titolazione automatica.
    pub fn rename_conversation(&self, session_id: &str, title: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE conversations SET title = ?2, title_locked = 1 WHERE session_id = ?1", params![session_id, title])
            .map_err(err)?;
        Ok(())
    }

    pub fn unlock_conversation_title(&self, session_id: &str) -> Result<()> {
        self.conn().execute("UPDATE conversations SET title_locked = 0 WHERE session_id = ?1", [session_id]).map_err(err)?;
        Ok(())
    }

    #[cfg(test)]
    pub fn exec_for_test(&self, sql: &str, arg: &str) {
        self.conn().execute(sql, [arg]).unwrap();
    }

    pub fn folder_trusted(&self, path: &str) -> Result<bool> {
        self.conn()
            .query_row("SELECT 1 FROM trusted_folders WHERE path = ?1", [path], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(err)
    }

    pub fn trust_folder(&self, path: &str) -> Result<()> {
        self.conn().execute("INSERT OR IGNORE INTO trusted_folders(path) VALUES (?1)", [path]).map_err(err)?;
        Ok(())
    }

    pub fn ssh_servers(&self) -> Result<Vec<Server>> {
        let conn = self.conn();
        let mut st = conn
            .prepare("SELECT id, name, host, user, port, identity_file, start_dir FROM ssh_servers ORDER BY name COLLATE NOCASE, id")
            .map_err(err)?;
        let rows = st
            .query_map([], |r| {
                Ok(Server {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    host: r.get(2)?,
                    user: r.get(3)?,
                    port: r.get::<_, Option<u16>>(4)?,
                    identity_file: r.get(5)?,
                    start_dir: r.get(6)?,
                    source: ServerSource::Saved,
                    has_password: false,
                })
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }

    pub fn ssh_server_exists(&self, id: &str) -> Result<bool> {
        self.conn()
            .query_row("SELECT 1 FROM ssh_servers WHERE id = ?1", [id], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(err)
    }

    pub fn ssh_server_upsert(&self, s: &Server) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO ssh_servers(id, name, host, user, port, identity_file, start_dir) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, host = excluded.host, user = excluded.user,
                   port = excluded.port, identity_file = excluded.identity_file, start_dir = excluded.start_dir",
                params![s.id, s.name, s.host, s.user, s.port, s.identity_file, s.start_dir],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn ssh_server_delete(&self, id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM ssh_servers WHERE id = ?1", [id]).map_err(err)?;
        Ok(())
    }

    pub fn db_connections(&self) -> Result<Vec<DbConnection>> {
        let conn = self.conn();
        let mut st = conn
            .prepare(
                "SELECT id, kind, name, host, port, user, database, tls, accept_invalid_certs, ssh_server_id
                 FROM db_connections ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(err)?;
        let rows = st
            .query_map([], |r| {
                let kind: String = r.get(1)?;
                let tls: String = r.get(7)?;
                Ok(DbConnection {
                    id: r.get(0)?,
                    kind: DbKind::parse(&kind).unwrap_or(DbKind::Postgres),
                    name: r.get(2)?,
                    host: r.get(3)?,
                    port: r.get(4)?,
                    user: r.get(5)?,
                    database: r.get(6)?,
                    tls: DbTls::parse(&tls).unwrap_or(DbTls::Prefer),
                    accept_invalid_certs: r.get(8)?,
                    ssh_server_id: r.get(9)?,
                    has_password: false,
                })
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }

    pub fn db_connection_exists(&self, id: &str) -> Result<bool> {
        self.conn()
            .query_row("SELECT 1 FROM db_connections WHERE id = ?1", [id], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(err)
    }

    pub fn db_connection_upsert(&self, c: &DbConnection) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO db_connections(id, kind, name, host, port, user, database, tls, accept_invalid_certs, ssh_server_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, host = excluded.host,
                   port = excluded.port, user = excluded.user, database = excluded.database, tls = excluded.tls,
                   accept_invalid_certs = excluded.accept_invalid_certs, ssh_server_id = excluded.ssh_server_id",
                params![c.id, c.kind.as_str(), c.name, c.host, c.port, c.user, c.database, c.tls.as_str(), c.accept_invalid_certs, c.ssh_server_id],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Elimina la connessione e la sua cronologia, in una transazione.
    pub fn db_connection_delete(&self, id: &str) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(err)?;
        tx.execute("DELETE FROM db_history WHERE connection_id = ?1", [id]).map_err(err)?;
        tx.execute("DELETE FROM db_connections WHERE id = ?1", [id]).map_err(err)?;
        tx.commit().map_err(err)
    }

    /// Cronologia della connessione, dalla più recente.
    pub fn db_history(&self, connection_id: &str) -> Result<Vec<HistoryEntry>> {
        let conn = self.conn();
        let mut st = conn
            .prepare("SELECT id, text, at_ms FROM db_history WHERE connection_id = ?1 ORDER BY id DESC")
            .map_err(err)?;
        let rows = st
            .query_map([connection_id], |r| Ok(HistoryEntry { id: r.get(0)?, text: r.get(1)?, at_ms: r.get(2)? }))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }

    /// Aggiunge `text` alla cronologia, salvo che sia uguale alla voce più recente; tiene le ultime `HISTORY_KEEP`
    /// (le più vecchie si tolgono nella stessa transazione).
    pub fn db_history_add(&self, connection_id: &str, text: &str, at_ms: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(err)?;
        let last: Option<String> = tx
            .query_row(
                "SELECT text FROM db_history WHERE connection_id = ?1 ORDER BY id DESC LIMIT 1",
                [connection_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if last.as_deref() != Some(text) {
            tx.execute(
                "INSERT INTO db_history(connection_id, text, at_ms) VALUES (?1, ?2, ?3)",
                params![connection_id, text, at_ms],
            )
            .map_err(err)?;
            tx.execute(
                "DELETE FROM db_history WHERE connection_id = ?1 AND id NOT IN
                 (SELECT id FROM db_history WHERE connection_id = ?1 ORDER BY id DESC LIMIT ?2)",
                params![connection_id, HISTORY_KEEP as i64],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)
    }

    pub fn setting_get(&self, key: &str) -> Result<Option<String>> {
        self.conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional()
            .map_err(err)
    }

    pub fn setting_set(&self, key: &str, value: &str) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(err)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user_version(path: &Path) -> i64 {
        Connection::open(path).unwrap().query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn schema_is_versioned_and_unversioned_databases_are_adopted() {
        let dir = tempfile::tempdir().unwrap();
        // database nuovo: versione 1
        let fresh = dir.path().join("nuovo.db");
        Store::open(&fresh).unwrap();
        assert_eq!(user_version(&fresh), MIGRATIONS.len() as i64);
        // database creato prima del versionamento: tabelle e dati restano, versione 1
        let old = dir.path().join("vecchio.db");
        {
            let c = Connection::open(&old).unwrap();
            c.execute_batch(SCHEMA).unwrap();
            c.execute("INSERT INTO settings(key, value) VALUES ('default_permission_mode', 'plan')", []).unwrap();
            assert_eq!(user_version(&old), 0);
        }
        let s = Store::open(&old).unwrap();
        assert_eq!(s.setting_get("default_permission_mode").unwrap().as_deref(), Some("plan"));
        assert_eq!(user_version(&old), MIGRATIONS.len() as i64);
    }

    #[test]
    fn migrations_apply_only_the_missing_steps() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.db");
        let mut c = Connection::open(&path).unwrap();
        migrate(&mut c, &[SCHEMA]).unwrap();
        // la seconda migrazione fallirebbe se la prima venisse rieseguita senza IF NOT EXISTS
        let v2 = "CREATE TABLE extra (x INTEGER); INSERT INTO extra VALUES (1);";
        migrate(&mut c, &[SCHEMA, v2]).unwrap();
        migrate(&mut c, &[SCHEMA, v2]).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM extra", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "ogni passo una volta sola");
        assert_eq!(user_version(&path), 2);
        // un passo che fallisce non lascia mezza migrazione né sposta la versione
        assert!(migrate(&mut c, &[SCHEMA, v2, "CREATE TABLE y (a); SELECT * FROM nessuna;"]).is_err());
        assert_eq!(user_version(&path), 2);
        let y: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'y'", [], |r| r.get(0)).unwrap();
        assert_eq!(y, 0);
    }

    #[test]
    fn usage_rules_round_trip_and_go_away_with_their_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        store.insert_owned_conversation("p1", "s1", "/Users/dev/x", None, "default").unwrap();
        store.insert_owned_conversation("p1", "s2", "/Users/dev/x", None, "default").unwrap();
        assert_eq!(store.usage_rule_get("s1").unwrap(), None);
        let rule = UsageRule {
            session_id: "s1".into(),
            weekly_pct: Some(80),
            auto_resume: true,
            paused_window: Some("weekly".into()),
            paused_until: Some(1_796_436_000),
            warned_weekly_reset: Some(1_796_436_000),
            ..Default::default()
        };
        store.usage_rule_set(&rule).unwrap();
        assert_eq!(store.usage_rule_get("s1").unwrap(), Some(rule.clone()));
        let changed = UsageRule { paused_window: None, paused_until: None, suspended_weekly_until: Some(5), ..rule.clone() };
        store.usage_rule_set(&changed).unwrap();
        assert_eq!(store.usage_rule_get("s1").unwrap(), Some(changed.clone()));
        store.usage_rule_set(&UsageRule { session_id: "s2".into(), five_hour_pct: Some(50), ..Default::default() }).unwrap();
        assert_eq!(store.usage_rule_list().unwrap().len(), 2);
        store.delete_conversation("s1").unwrap();
        assert_eq!(store.usage_rule_get("s1").unwrap(), None);
        store.set_conversation_archived("s2", true).unwrap();
        assert_eq!(store.usage_rule_get("s2").unwrap(), None);
        store.usage_rule_set(&UsageRule { session_id: "s2".into(), five_hour_pct: Some(50), ..Default::default() }).unwrap();
        store.usage_rule_delete("s2").unwrap();
        assert!(store.usage_rule_list().unwrap().is_empty());
    }

    #[test]
    fn default_permission_mode_seeded_and_settings_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        assert_eq!(store.setting_get("default_permission_mode").unwrap().as_deref(), Some("bypassPermissions"));
        store.setting_set("default_permission_mode", "plan").unwrap();
        assert_eq!(store.setting_get("default_permission_mode").unwrap().as_deref(), Some("plan"));
        assert_eq!(store.setting_get("nope").unwrap(), None);
    }

    #[test]
    fn sync_does_not_touch_the_turn_count_of_owned_conversations() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        store.insert_owned_conversation("p", "own", "/Users/dev/x", None, "default").unwrap();
        store.save_conversation_state("own", "waiting", 5, 4, false).unwrap();
        store.upsert_synced_conversation("p", "own", "/Users/dev/x", "t", 10, 2).unwrap();
        assert_eq!(store.conversation_state("own").unwrap(), Some(("waiting".into(), 5, Some(4))));
        // importata: il conteggio viene dal file
        store.upsert_synced_conversation("p", "imp", "/Users/dev/x", "t", 10, 2).unwrap();
        store.upsert_synced_conversation("p", "imp", "/Users/dev/x", "t", 11, 3).unwrap();
        assert_eq!(store.get_conversation("imp").unwrap().unwrap().turn_count, 3);
    }

    #[test]
    fn reopening_keeps_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        let p = Project { id: "a".into(), name: "A".into(), folders: vec!["/x".into()] };
        Store::open(&path).unwrap().upsert_project(&p).unwrap();
        assert_eq!(Store::open(&path).unwrap().get_project("a").unwrap(), Some(p));
    }
}
