import { invoke } from '@tauri-apps/api/core'
import type { DbConnection, DbExported, DbQueryPage, DbQueryResult, MongoDb, PgColumn, PgRowEdit, PgTree, DbConnectionInput, DbHistoryEntry, OracleClientStatus, DbStateEvent, Project, ProjectBranch } from './types'

export const projectCurrent = () => invoke<Project>('project_current')
// Le cartelle entrano in un progetto solo dal selettore nativo aperto dal core: nessun percorso parte da qui.
export const projectPickAndOpen = () => invoke<void>('project_pick_and_open')
/** `null` = selezione annullata. */
export const projectPickAndAddFolder = () => invoke<Project | null>('project_pick_and_add_folder')
/** Sceglie (selettore nativo) la nuova posizione della cartella `old` del progetto; `null` = annullato. */
export const projectPickRelocate = (old: string) => invoke<Project | null>('project_pick_relocate', { old })
export const projectRename = (name: string) => invoke<Project>('project_rename', { name })
export const projectMissingFolders = () => invoke<string[]>('project_missing_folders')
/** Branch della barra del titolo: l'unico repository del progetto o quello che contiene `file`; `null` se non è chiaro. */
export const projectBranch = (file: string | null = null) => invoke<ProjectBranch | null>('project_branch', { file })
/** Cartelle del progetto della finestra non ancora fidate (Claude e terminale disattivati finché ce n'è una). */
export const trustCheck = () => invoke<string[]>('trust_check')
/** Mostra la domanda nativa "Ti fidi di questa cartella?"; vero se ora il progetto è fidato.
 *  `fromClick`: richiesta dal "Mi fido" del banner (altrimenti automatica all'apertura). */
export const trustAccept = (fromClick = false) => invoke<boolean>('trust_accept', { fromClick })
/** Numero di schede con modifiche non salvate nella finestra: il core lo usa per chiedere prima di chiudere o uscire. */
export const editorSetDirty = (count: number) => invoke<void>('editor_set_dirty', { count })
export const settingsGet = (key: string) => invoke<string | null>('settings_get', { key })
export const settingsSet = (key: string, value: string) => invoke<void>('settings_set', { key, value })

// ---- file system ----
import type { DirEntry, FileContent, FsClipState, FsError, FsPlaceResult, RemoteClipState } from './types'
import type { RemoteStatus } from './stores/remote.svelte'
export const fsList = (path: string) => invoke<DirEntry[]>('fs_list', { path })
export const fsCreate = (path: string, isDir: boolean) => invoke<void>('fs_create', { path, isDir })
export const fsRename = (from: string, to: string) => invoke<void>('fs_rename', { from, to })
export const fsTrash = (path: string) => invoke<void>('fs_trash', { path })
/** Mette le voci negli appunti di sistema; `cut`: «Incolla» le sposta, finché gli appunti non cambiano. */
export const fsClipboardWrite = (paths: string[], cut: boolean) => invoke<void>('fs_clipboard_write', { paths, cut })
export const fsClipboardState = () => invoke<FsClipState>('fs_clipboard_state')
/** Incolla in `dir` i file degli appunti (letti dal core, anche dal Finder); mai sovrascrive. */
export const fsPaste = (dir: string) => invoke<FsPlaceResult>('fs_paste', { dir })
export const fsDuplicate = (paths: string[]) => invoke<FsPlaceResult>('fs_duplicate', { paths })
/** ⌘C, ⌘X e ⌘V a questa pagina (come `menu:key`) invece che al menu «Modifica», finché non si rilasciano. */
export const editKeysClaim = (on: boolean) => invoke<void>('edit_keys_claim', { on })
export const fsReveal = (path: string) => invoke<void>('fs_reveal', { path })
export const fsRead = (path: string) => invoke<FileContent>('fs_read', { path })
/** Byte grezzi di un file del progetto (anteprime; ≤ 50 MB). Il core risponde con un corpo binario. */
export const fsReadBytes = async (path: string, maxBytes?: number) =>
  new Uint8Array(await invoke<ArrayBuffer>('fs_read_bytes', { path, maxBytes: maxBytes ?? null }))
/** Dimensione di un file del progetto, senza leggerlo. */
export const fsStat = (path: string) => invoke<{ size: number; isFile: boolean }>('fs_stat', { path })
export const fsWrite = (path: string, text: string, expectedMtimeMs: number | null) =>
  invoke<number>('fs_write', { path, text, expectedMtimeMs })

/** Normalizza un errore di comando in `FsError`. */
export function asFsError(e: unknown): FsError {
  if (e && typeof e === 'object' && 'code' in e) return e as FsError
  return { code: 'io', message: String(e) }
}

// ---- terminale ----
export const ptySpawn = (cwd: string, cols: number, rows: number) => invoke<{ id: number; shell: string }>('pty_spawn', { cwd, cols, rows })
export const ptySpawnSsh = (serverId: string, dir: string, cols: number, rows: number) =>
  invoke<{ id: number; shell: string }>('pty_spawn_ssh', { serverId, dir, cols, rows })
export const ptyWrite = (id: number, data: string) => invoke<void>('pty_write', { id, data })
export const ptyResize = (id: number, cols: number, rows: number) => invoke<void>('pty_resize', { id, cols, rows })
export const ptyKill = (id: number) => invoke<void>('pty_kill', { id })
export const ptyPickCwd = () => invoke<string | null>('pty_pick_cwd')

// ---- conversazioni ----
import type { ChatItem, Conversation } from './types'
export const convList = (projectId: string) => invoke<Conversation[]>('conv_list', { projectId })
export const convHistory = (sessionId: string) => invoke<ChatItem[]>('conv_history', { sessionId })

// ---- motore conversazioni ----
import type { ClaudeCheck, ClaudeEvent, ConvDeleteOutcome, ConvStartOpts } from './types'
export const claudeCheck = () => invoke<ClaudeCheck>('claude_check')
/** Modelli della CLI installata (dati grezzi, da `sanitizeModels`); null se manca o non risponde. */
export const claudeModels = () => invoke<unknown>('claude_models')
export const convStart = (projectId: string, opts: ConvStartOpts = {}) => invoke<string>('conv_start', { projectId, opts })
/** `filePaths`: allegati (immagini, PDF, testo, altri file), che il motore trasforma in blocchi del messaggio. */
export const convSend = (sessionId: string, text: string, filePaths: string[] = []) =>
  invoke<void>('conv_send', { sessionId, text, filePaths })
/** Riscrive un messaggio già inviato (`messageId`: il suo uuid nel file di sessione) e riparte da lì; `restoreFiles`
 *  riporta prima i file a com'erano. Ritorna l'id della conversazione nuova se si è ripartiti da capo (primo messaggio). */
export const convEdit = (sessionId: string, messageId: string, text: string, restoreFiles: boolean) =>
  invoke<string | null>('conv_edit', { sessionId, messageId, text, restoreFiles })
/** `choice`: permesso `allow`/`deny`; piano `approve`/`reject`; domanda = etichetta scelta o testo libero. */
export const convAnswer = (sessionId: string, requestId: string, choice: string) =>
  invoke<void>('conv_answer', { sessionId, requestId, choice })
export const convInterrupt = (sessionId: string) => invoke<void>('conv_interrupt', { sessionId })
/** Accende o spegne Remote Control della conversazione; lo stato poi segue su `conv:remote`. */
export const convRemoteControl = (sessionId: string, enabled: boolean) => invoke<RemoteStatus>('conv_remote_control', { sessionId, enabled })
export const convRemoteStates = () => invoke<[string, RemoteStatus][]>('conv_remote_states')
export const convSetModel = (sessionId: string, model: string) => invoke<void>('conv_set_model', { sessionId, model })
export const convSetEffort = (sessionId: string, effort: string) => invoke<void>('conv_set_effort', { sessionId, effort })
export const convSetPermissionMode = (sessionId: string, mode: string) =>
  invoke<void>('conv_set_permission_mode', { sessionId, mode })
export const convMarkViewed = (sessionId: string) => invoke<void>('conv_mark_viewed', { sessionId })
export const convArchive = (sessionId: string, archived: boolean) => invoke<void>('conv_archive', { sessionId, archived })
/** Elimina la conversazione (file di sessione nel Cestino) dopo una conferma NATIVA mostrata dal core. */
export const convDelete = (sessionId: string) => invoke<ConvDeleteOutcome>('conv_delete', { sessionId })
/** Richieste (permesso/domanda/piano) ancora aperte, dalla più vecchia: servono a chi apre la scheda dopo che sono state emesse. */
export const convPending = (sessionId: string) => invoke<ClaudeEvent[]>('conv_pending', { sessionId })
export const convRename = (sessionId: string, title: string) => invoke<void>('conv_rename', { sessionId, title })
export const convUnlockTitle = (sessionId: string) => invoke<void>('conv_unlock_title', { sessionId })
/** Salva un'immagine incollata/trascinata nella cartella temporanea dell'app (validata dal motore); ritorna il percorso per `convSend`.
 *  I byte viaggiano come corpo binario, l'estensione nell'header `ext`. */
export const convSaveImage = (bytes: Uint8Array, ext: string) => invoke<string>('conv_save_image', bytes, { headers: { ext } })
/** Salva un allegato (PDF o file qualsiasi) nella cartella temporanea dell'app; ritorna il percorso. Il nome viaggia
 *  percent-encoded nell'header `name` (gli header accettano solo ASCII). */
export const convSaveAttachment = (bytes: Uint8Array, name: string) =>
  invoke<string>('conv_save_attachment', bytes, { headers: { name: encodeURIComponent(name) } })

// ---- ricerca unica ----
/** Tutti i file del progetto della finestra (percorsi relativi; con il nome della cartella davanti se le cartelle sono più d'una). */
export const fsAllFiles = () => invoke<string[]>('fs_all_files')
export type ConvSearchHit = { sessionId: string; snippet: string }
/** Cerca nel testo dei messaggi delle conversazioni del progetto (anche archiviate); al massimo 30, una per sessione. */
export const convSearch = (query: string) => invoke<ConvSearchHit[]>('conv_search', { query })

// ---- ricerca nel progetto ----
import type { ReplaceOutcome, SearchQuery } from './types'
/** Avvia la ricerca (annulla la precedente della finestra); risultati sugli eventi `search:hits` / `search:done` con questo id. */
export const searchStart = (query: SearchQuery) => invoke<number>('search_start', { query })
export const searchCancel = (id: number) => invoke<void>('search_cancel', { id })
/** Sostituisce nei file indicati dopo una conferma NATIVA del core; solo progetto fidato. Le corrispondenze si ricalcolano sul disco. */
export const searchReplace = (query: SearchQuery, replacement: string, paths: string[]) =>
  invoke<ReplaceOutcome>('search_replace', { query, replacement, paths })

// ---- git ----
import type { GitBranch, GitDiffText, GitRemoteOp, GitRepoStatus, MergeOutcome } from './types'
/** Cartelle del progetto che sono radici di repository (solo progetto fidato). */
export const gitRepos = () => invoke<string[]>('git_repos')
export const gitStatus = (repo: string) => invoke<GitRepoStatus>('git_status', { repo })
export const gitDiff = (repo: string, path: string, origPath: string | null, staged: boolean) =>
  invoke<GitDiffText>('git_diff', { repo, path, origPath, staged })
export const gitBranches = (repo: string) => invoke<GitBranch[]>('git_branches', { repo })
export const gitStage = (repo: string, paths: string[]) => invoke<void>('git_stage', { repo, paths })
export const gitUnstage = (repo: string, paths: string[]) => invoke<void>('git_unstage', { repo, paths })
/** Scarta le modifiche non in stage (i file non tracciati vanno nel Cestino) dopo una conferma NATIVA; `false` = annullato. */
export const gitDiscard = (repo: string, paths: string[]) => invoke<boolean>('git_discard', { repo, paths })
/** Riporta i file all'ultimo commit, anche se in stage; i nuovi nel Cestino. `false` = annullato dall'utente. */
export const gitRevert = (repo: string, paths: string[]) => invoke<boolean>('git_revert', { repo, paths })
/** Ritorna l'hash breve del nuovo commit. */
export const gitCommit = (repo: string, message: string, amend: boolean) => invoke<string>('git_commit', { repo, message, amend })
export const gitCheckout = (repo: string, branch: string) => invoke<void>('git_checkout', { repo, branch })
export const gitCreateBranch = (repo: string, name: string, from: string | null, checkout: boolean) =>
  invoke<void>('git_create_branch', { repo, name, from, checkout })
export const gitMerge = (repo: string, branch: string) => invoke<MergeOutcome>('git_merge', { repo, branch })
export const gitMergeAbort = (repo: string) => invoke<void>('git_merge_abort', { repo })
export const gitInit = (folder: string) => invoke<void>('git_init', { folder })
/** Avvia fetch/pull/push: ritorna l'id; avanzamento su `git:progress`, fine su `git:op_done`. */
export const gitRemoteOp = (repo: string, op: GitRemoteOp) => invoke<number>('git_remote_op', { repo, op })
export const gitCancel = (id: number) => invoke<void>('git_cancel', { id })
export const gitLog = (repo: string, limit: number) => invoke<GitCommit[]>('git_log', { repo, limit })

// ---- GitHub (`gh`) ----
import type { GhAccount, GhRemote, GitCommit, MergeMethod, Pr, PrCheck, PrState, RemoteRepo } from './types'

export const projectSettingGet = (key: string) => invoke<string | null>('project_setting_get', { key })
export const projectSettingSet = (key: string, value: string) => invoke<void>('project_setting_set', { key, value })
export const ghAccounts = () => invoke<GhAccount[]>('gh_accounts')
/** `account` vuoto = account attivo di `gh`. */
export const ghRepoList = (account: string, limit: number) => invoke<RemoteRepo[]>('gh_repo_list', { account, limit })
/** Il core chiede dove clonare (selettore nativo) e apre il progetto in una nuova finestra; `false` = selettore annullato. */
export const ghClone = (nameWithOwner: string, account: string) => invoke<boolean>('gh_clone', { nameWithOwner, account })
export const ghRemote = (repo: string) => invoke<GhRemote>('gh_remote', { repo })
export const ghRepoCreate = (repo: string, name: string, priv: boolean, description: string) =>
  invoke<string>('gh_repo_create', { repo, name, private: priv, description })
export const ghPrList = (repo: string, state: PrState) => invoke<Pr[]>('gh_pr_list', { repo, state })
export const ghPrChecks = (repo: string, number: number) => invoke<PrCheck[]>('gh_pr_checks', { repo, number })
export const ghPrCreate = (repo: string, title: string, body: string, base: string, draft: boolean) =>
  invoke<Pr>('gh_pr_create', { repo, title, body, base, draft })
/** `false` = annullato nella conferma nativa. */
export const ghPrMerge = (repo: string, number: number, method: MergeMethod, deleteBranch: boolean) =>
  invoke<boolean>('gh_pr_merge', { repo, number, method, deleteBranch })

// ---- language server (il core avvia un server per progetto e linguaggio; i messaggi sono JSON-RPC in stringa) ----
export const lspStart = (lang: string) => invoke<{ id: number; rootUri: string }>('lsp_start', { lang })
export const lspSend = (id: number, message: string) => invoke<void>('lsp_send', { id, message })
export const lspStop = (id: number) => invoke<void>('lsp_stop', { id })

import type { Server, ServerInput } from './types'
export const sshServers = () => invoke<Server[]>('ssh_servers')
export const sshServerSave = (input: ServerInput) => invoke<Server>('ssh_server_save', { input })
export const sshServerDelete = (id: string) => invoke<void>('ssh_server_delete', { id })
/** La password va solo nel Portachiavi del Mac (il core non la restituisce mai); `hasPassword` dice se c'è. */
export const sshPasswordSet = (id: string, password: string) => invoke<void>('ssh_password_set', { id, password })
export const sshPasswordClear = (id: string) => invoke<void>('ssh_password_clear', { id })
import type { SshStateEvent } from './types'
/** Connessione condivisa (una per server, per tutte le finestre). Server nuovo: il core mostra le impronte della sua
 *  chiave in un dialogo nativo. Errore `'auth'` = serve una password (`sshPasswordSet`, poi di nuovo `sshConnect`).
 *  Gli aggiornamenti arrivano con l'evento `ssh:state` (vedi `listenSshState`). */
export const sshConnect = (id: string) => invoke<void>('ssh_connect', { id })
export const sshDisconnect = (id: string) => invoke<void>('ssh_disconnect', { id })
/** Stato delle connessioni note in questo avvio; un server assente è `disconnected`. */
export const sshStates = () => invoke<SshStateEvent[]>('ssh_states')

import type { RemoteListing, RemoteContent } from './types'
/** File sul server (via SSH). I percorsi sono assoluti sul server; `~` e `~/…` li risolve il core. Errori: `FsError`
 *  (`conflict`, `too_large`, `not_text`, `io`). */
export const sshHome = (id: string) => invoke<string>('ssh_home', { id })
export const sshList = (id: string, dir: string) => invoke<RemoteListing>('ssh_list', { id, dir })
export const sshRead = (id: string, path: string) => invoke<RemoteContent>('ssh_read', { id, path })
/** `version` = quella di `sshRead`; stringa vuota = crea un file nuovo. Restituisce la nuova versione. */
export const sshWrite = (id: string, path: string, text: string, version: string) =>
  invoke<string>('ssh_write', { id, path, text, version })
export const sshMkdir = (id: string, path: string) => invoke<void>('ssh_mkdir', { id, path })
export const sshRename = (id: string, from: string, to: string) => invoke<void>('ssh_rename', { id, from, to })
/** Il core chiede la conferma con un dialogo nativo («Elimina sul server»); annullata = errore `io`. */
export const sshDelete = (id: string, paths: string[]) => invoke<void>('ssh_delete', { id, paths })
export const sshClipboardWrite = (id: string, paths: string[], cut: boolean) => invoke<void>('ssh_clipboard_write', { id, paths, cut })
export const sshClipboardState = () => invoke<RemoteClipState>('ssh_clipboard_state')
export const sshPaste = (id: string, dir: string) => invoke<FsPlaceResult>('ssh_paste', { id, dir })
export const sshDuplicate = (id: string, paths: string[]) => invoke<FsPlaceResult>('ssh_duplicate', { id, paths })

/** Trasferimenti: ritornano l'id; avanzamento su `ssh:transfer` (vedi `listenProject`). I percorsi locali devono stare
 *  dentro il progetto. Una destinazione che esiste non si sovrascrive mai: è un errore di quella voce. */
export const sshUpload = (id: string, localPaths: string[], remoteDir: string) =>
  invoke<string>('ssh_upload', { id, localPaths, remoteDir })
export const sshDownload = (id: string, remotePaths: string[], localDir: string) =>
  invoke<string>('ssh_download', { id, remotePaths, localDir })
export const sshTransferCancel = (transferId: string) => invoke<void>('ssh_transfer_cancel', { transferId })

// ---- Database: connessioni salvate (le password stanno solo nel Portachiavi e non tornano mai qui) ----
export const dbConnections = () => invoke<DbConnection[]>('db_connections')
export const dbConnectionSave = (input: DbConnectionInput) => invoke<DbConnection>('db_connection_save', { input })
export const dbConnectionDelete = (id: string) => invoke<void>('db_connection_delete', { id })
export const dbPasswordSet = (id: string, password: string) => invoke<void>('db_password_set', { id, password })
export const dbPasswordClear = (id: string) => invoke<void>('db_password_clear', { id })
/** Dalla più recente; al massimo 200 voci. */
export const dbHistory = (id: string) => invoke<DbHistoryEntry[]>('db_history', { id })
/** Testo ≤ 100 KB; uguale alla voce più recente = non ripetuto. */
export const dbHistoryAdd = (id: string, text: string) => invoke<void>('db_history_add', { id, text })

/** Oracle Instant Client: stato (prova a caricare la cartella impostata), selettore nativo (`null` = annullato), unico modo di scegliere la cartella. */
export const dbOracleClientStatus = () => invoke<OracleClientStatus>('db_oracle_client_status')
/** Selettore nativo; `start` (una delle cartelle rilevate) è solo il punto di partenza: la scelta la conferma l'utente. */
export const dbOracleClientPick = (start?: string) => invoke<OracleClientStatus | null>('db_oracle_client_pick', { start: start ?? null })

// ---- Database: sessioni (evento `db:state` a tutte le finestre; `Err('auth')` = serve la password) ----
export const dbConnect = (id: string) => invoke<void>('db_connect', { id })
export const dbDisconnect = (id: string) => invoke<void>('db_disconnect', { id })
export const dbStates = () => invoke<DbStateEvent[]>('db_states')

// ---- Database: Postgres (albero e query; `Err('annullato')` = conferma rifiutata, `Err('risultato scaduto…')` = riesegui) ----
export const dbPgTree = (id: string) => invoke<PgTree>('db_pg_tree', { id })
export const dbPgColumns = (id: string, schema: string, table: string) => invoke<PgColumn[]>('db_pg_columns', { id, schema, table })
/** Anteprima SQL leggibile delle modifiche (mai eseguita). */
export const dbPgPreviewEdits = (id: string, schema: string, table: string, edits: PgRowEdit[]) =>
  invoke<string[]>('db_pg_preview_edits', { id, schema, table, edits })
/** Conferma nativa, poi una transazione; `Err('annullato')` = rifiutata. Ogni UPDATE/DELETE deve toccare una sola riga. */
export const dbPgApplyEdits = (id: string, schema: string, table: string, edits: PgRowEdit[]) =>
  invoke<{ affected: number }>('db_pg_apply_edits', { id, schema, table, edits })
/** MongoDB: filtro, ordinamento, proiezione e pipeline sono testo JSON esteso, analizzato nel core. */
// Oracle: stesse forme di Postgres (`schemas` = proprietari); `owner`/`table` come nel catalogo (maiuscole comprese)
export const dbOraTree = (id: string) => invoke<PgTree>('db_ora_tree', { id })
export const dbOraColumns = (id: string, owner: string, table: string) => invoke<PgColumn[]>('db_ora_columns', { id, owner, table })
export const dbOraPreviewEdits = (id: string, owner: string, table: string, edits: PgRowEdit[]) =>
  invoke<string[]>('db_ora_preview_edits', { id, owner, table, edits })
export const dbOraApplyEdits = (id: string, owner: string, table: string, edits: PgRowEdit[]) =>
  invoke<{ affected: number }>('db_ora_apply_edits', { id, owner, table, edits })

export const dbMongoTree = (id: string) => invoke<MongoDb[]>('db_mongo_tree', { id })
export const dbMongoFind = (id: string, db: string, coll: string, filter: string, sort: string, projection: string) =>
  invoke<DbQueryResult>('db_mongo_find', { id, db, coll, filter, sort, projection })
export const dbMongoAggregate = (id: string, db: string, coll: string, pipeline: string) =>
  invoke<DbQueryResult>('db_mongo_aggregate', { id, db, coll, pipeline })
/** Conferma nativa del core; `idJson`/`docJson` sono JSON esteso. */
export const dbMongoReplace = (id: string, db: string, coll: string, idJson: string, docJson: string) =>
  invoke<void>('db_mongo_replace', { id, db, coll, idJson, docJson })
export const dbMongoInsert = (id: string, db: string, coll: string, docJson: string) =>
  invoke<string>('db_mongo_insert', { id, db, coll, docJson })
export const dbMongoDelete = (id: string, db: string, coll: string, idJson: string) =>
  invoke<void>('db_mongo_delete', { id, db, coll, idJson })
/** Una sola SELECT/WITH/VALUES/TABLE: cursore e pagine da 500; altrimenti tutto in una volta (`affected` per istruzione). */
export const dbQuery = (id: string, text: string) => invoke<DbQueryResult>('db_query', { id, text })
export const dbQueryMore = (resultId: number) => invoke<DbQueryPage>('db_query_more', { resultId })
export const dbQueryClose = (resultId: number) => invoke<void>('db_query_close', { resultId })
export const dbExport = (resultId: number, format: 'csv' | 'json') => invoke<DbExported | null>('db_export', { resultId, format })
export const dbQueryCancel = (id: string) => invoke<void>('db_query_cancel', { id })

// Browser interno (src-tauri/src/browser/commands.rs): schede WebKit della finestra di progetto
import type { BrowserTab } from './types'
export const browserCreate = (url: string) => invoke<BrowserTab>('browser_create', { url })
export const browserClose = (id: string) => invoke<void>('browser_close', { id })
/** Posizione e dimensione in punti CSS della pagina dell'app (che occupa tutta la finestra). */
export const browserSetBounds = (id: string, x: number, y: number, w: number, h: number) => invoke<void>('browser_set_bounds', { id, x, y, w, h })
export const browserSetVisible = (id: string, visible: boolean) => invoke<void>('browser_set_visible', { id, visible })
export const browserActivate = (id: string | null) => invoke<void>('browser_activate', { id })
/** `back`, `forward`, `reload`, `stop` o un URL http(s). */
export const browserGo = (id: string, target: string) => invoke<void>('browser_go', { id, target })
export const browserFocusPage = (id: string) => invoke<void>('browser_focus_page', { id })
export const browserSnapshot = async (id: string) => new Uint8Array(await invoke<ArrayBuffer>('browser_snapshot', { id }))
export const browserTabs = () => invoke<BrowserTab[]>('browser_tabs')

// ---- soglie dei limiti d'uso (src-tauri/src/limits/) ----
import type { LimitsState } from './types'
export const limitsState = (sessionId: string) => invoke<LimitsState>('limits_state', { sessionId })
export const limitsRuleClear = (sessionId: string) => invoke<void>('limits_rule_clear', { sessionId })
/** «Riprendi ora» sul banner di pausa: sospende la regola fino all'azzeramento e dice a Claude di continuare. */
export const limitsResume = (sessionId: string) => invoke<void>('limits_resume', { sessionId })
