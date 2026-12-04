# Browser interno — piano di lavoro

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** schede browser WebKit nell'area dell'editor di Code Art, usabili dall'utente e da Claude
(strumenti MCP `mcp__codeart__browser_*`) nelle conversazioni dell'app.

**Architecture:** ogni scheda browser è una WebView figlia nativa (WKWebView, `Window::add_child` di
Tauri con la feature `unstable`) nella finestra di progetto, senza alcuna capability, posizionata sopra
un segnaposto dell'area editor. Il core Rust tiene il registro delle schede per finestra
(`src-tauri/src/browser/`). Claude raggiunge le schede tramite un server MCP «sdk» servito dall'engine
sullo stesso stdin/stdout della CLI: `control_request/mcp_message` → `browser::mcp` → `BrowserHost`.

**Tech Stack:** Tauri 2.12 (feature `unstable`), wry 0.57, objc2 0.6 / objc2-web-kit 0.3 / objc2-app-kit
0.3 (già nel Cargo.lock), Svelte 5, Vitest + jsdom, `cargo test`.

**Spec:** `docs/superpowers/specs/2026-12-04-browser-interno-design.md`

## Global Constraints

- Lingua dell'interfaccia, dei commenti e dei messaggi d'errore: italiano, stile dell'app.
- Motore: WKWebView di sistema; niente Chromium, niente download di motori.
- Minimo macOS dell'app: 13.0 (`tauri.conf.json`). API WebKit più recenti solo con controllo di
  disponibilità e ripiego.
- Le pagine del browser non hanno IPC: nessuna capability include le WebView del browser, nessuna
  `remote.urls`.
- Guardia del browser: solo `http:`/`https:`; mai l'origine dell'app (`tauri://localhost`,
  `http://tauri.localhost`, in sviluppo `http://localhost:1420`).
- Pagina dell'app invariata: CSP, guardia di navigazione, `withGlobalTauri: false`.
- Nome del server MCP: `codeart`; strumenti `browser_tabs`, `browser_open`, `browser_navigate`,
  `browser_read_page`, `browser_find`, `browser_get_text`, `browser_click`, `browser_type`, `browser_key`,
  `browser_scroll`, `browser_screenshot`, `browser_console`, `browser_eval`.
- `--mcp-config` aggiunto senza `--strict-mcp-config`.
- Repo pubblico: nei test e nelle catture niente percorsi personali né email (fixture su
  `/Users/dev/...`). Esperimenti con la CLI solo con `--no-session-persistence` o `CLAUDE_CONFIG_DIR` in
  una cartella temporanea; mai scrivere in `~/.claude`.
- Commit: `git -c user.name=davideorsini94 -c user.email=davide.orsini1994@gmail.com commit`, con la
  riga `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Niente push senza il sì dell'utente.
- Verifiche di ogni task: `pnpm -s typecheck`, `pnpm -s test`, `cargo test --lib -q` in `src-tauri`
  (due test `db::ora` legati ai tempi falliscono già prima: ignorarli, non toccarli).

## Review Focus

1. **Scorciatoie con il fuoco nella pagina**: ⌘W, ⌘P, ⌘L, ⌘C/⌘V/⌘A devono funzionare anche quando la
   tastiera è dentro la WKWebView (i `keydown` lì non arrivano alla pagina dell'app). → Task 5.
2. **Siti che non finiscono di caricare** (risorse lente, pagine in streaming): `browser_open` e
   `browser_navigate` tornano entro il limite con l'URL attuale e un avviso, senza bloccare il turno. → Task 7.
3. **Pagina che cambia da sola dopo `read_page`** (SPA, canvas di design): un `ref` non più nel DOM dà un
   errore leggibile («elemento non più nella pagina: rileggi la pagina»), non un clic nel vuoto. → Task 7.
4. **Finestra ridimensionata, terminale aperto/chiuso, colonna chiusa** mentre la scheda è visibile: la
   WebView segue sempre il segnaposto e non resta sopra altre parti dell'app. → Task 6.
5. **Indirizzi scritti a mano**: `claude.ai`, `localhost:5173`, `http://127.0.0.1:8080/x`, testo con
   spazi, `javascript:alert(1)`, `file:///etc/passwd`. → Task 5 (normalizzazione) e Task 3 (guardia).

---

### Task 1: Prova go/no-go del login Google in WKWebView

Scopo: sapere prima di tutto se l'utente può entrare in claude.ai con Google dentro una WKWebView. È una
prova usa e getta, fuori dal codice dell'app.

**Files:**
- Create: `scripts/prova-login-webkit.swift` (non va nel commit finale: si cancella a fine task)

- [ ] **Step 1: Scrivere lo script Swift**: una finestra AppKit con una WKWebView
  (`WKWebsiteDataStore.default()`), `customUserAgent` = UA di Safari della versione di macOS in uso
  (letta da `sw_vers`), che carica `https://claude.ai/login`. `WKUIDelegate.webView(_:createWebViewWith:…)`
  restituisce una seconda WKWebView con la **stessa** `configuration` in una seconda finestra (il popup di
  Google deve condividere i cookie). Barra dell'indirizzo minima per incollare un link.
- [ ] **Step 2: Avviarlo** con `swift scripts/prova-login-webkit.swift` e chiedere all'utente di provare
  «Continua con Google».
- [ ] **Step 3: Esito**, da scrivere in fondo al design (sezione «Note e rischi noti»):
  - riuscito con UA di Safari → si prosegue; annotare se serviva il popup o il redirect;
  - rifiutato → l'utente prova l'accesso via email incollando il link nella barra; se funziona si
    prosegue con questo ripiego annotato;
  - entrambi falliti → **fermarsi** e chiedere all'utente come procedere. Nessun altro task parte.
- [ ] **Step 4: Cancellare lo script e fare il commit** solo del design aggiornato
  (`docs: esito della prova di login nel browser interno`).

### Task 2: Server MCP «codeart» nell'engine

**Files:**
- Create: `src-tauri/src/browser/mod.rs` (`pub mod mcp; pub mod host;` per ora)
- Create: `src-tauri/src/browser/mcp.rs`
- Create: `src-tauri/src/browser/host.rs`
- Modify: `src-tauri/src/lib.rs` (`mod browser;`)
- Modify: `src-tauri/src/claude/protocol.rs` (`parse_control_request`, enum `ClaudeEvent`)
- Modify: `src-tauri/src/claude/engine.rs` (`Inner`, costruttore, argomenti in `ensure_running`, `handle_line`)
- Modify: `src-tauri/tests/fake_claude.sh` (se serve per far arrivare una riga `mcp_message`)
- Modify: `docs/claude-protocol.md` (nuova sezione «Server MCP dell'host»)

**Interfaces:**
- Produces:
  - `pub trait BrowserHost: Send + Sync + 'static { fn call(&self, ctx: &ToolCtx, tool: &str, args: &Value) -> Result<Vec<ToolContent>, String>; }`
  - `pub struct ToolCtx { pub project_id: String, pub session_id: String }`
  - `pub enum ToolContent { Text(String), Png(Vec<u8>) }`
  - `pub struct NoBrowser;` (implementazione che risponde sempre `Err("browser non disponibile")`, usata nei test e finché il Task 7 non c'è)
  - `pub fn mcp::tool_definitions() -> Value` (array `tools` con `name`, `description`, `inputSchema` per i 13 strumenti dei Global Constraints)
  - `pub fn mcp::handle(msg: &Value, ctx: &ToolCtx, host: &dyn BrowserHost) -> Option<Value>` — risposta JSON-RPC, `None` per le notifiche (nessun `id`)
  - `ClaudeEvent::McpRequest { request_id: String, server: String, message: Value }` (non inoltrato al frontend)
  - Costante `MCP_SERVER = "codeart"` e `pub fn mcp_config_arg() -> String` = `{"mcpServers":{"codeart":{"type":"sdk","name":"codeart"}}}`

Protocollo verificato con la CLI 2.1.335 (da riportare in `docs/claude-protocol.md`):
la CLI manda `{"type":"control_request","request_id":R,"request":{"subtype":"mcp_message","server_name":"codeart","message":<JSON-RPC>}}`
per `initialize` (con `id`), `notifications/initialized` (senza `id`), `tools/list`, `tools/call`.
L'host risponde `{"type":"control_response","response":{"subtype":"success","request_id":R,"response":{"mcp_response":<JSON-RPC>}}}`;
alle notifiche risponde con `mcp_response` = `{"jsonrpc":"2.0","result":{}}`. `initialize` risponde
`protocolVersion` uguale a quella ricevuta, `capabilities: {"tools":{}}`, `serverInfo: {"name":"codeart","version":<versione dell'app>}`.
`tools/call` risponde `result: {"content":[…], "isError": bool}` con contenuti `{"type":"text","text":…}`
e `{"type":"image","data":<base64>,"mimeType":"image/png"}`.

- [ ] **Step 1: Test di `mcp.rs`** (in fondo al file, `#[cfg(test)]`):
  - `initialize_echoes_the_protocol_version`: `handle({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}})` → `result.protocolVersion == "2025-11-25"`, `result.capabilities.tools == {}`, `result.serverInfo.name == "codeart"`.
  - `notifications_get_no_reply`: `handle({"jsonrpc":"2.0","method":"notifications/initialized"})` → `None`.
  - `tools_list_has_the_thirteen_browser_tools`: nomi in `result.tools` == i 13 dei Global Constraints, ognuno con `inputSchema.type == "object"`.
  - `tools_call_routes_to_the_host_with_name_and_arguments`: con un `BrowserHost` finto che registra le chiamate e restituisce `[Text("ok"), Png(vec![1,2,3])]`, `tools/call {"name":"browser_tabs","arguments":{}}` → host chiamato con `"browser_tabs"`, `result.content == [{"type":"text","text":"ok"},{"type":"image","data":"AQID","mimeType":"image/png"}]`, `isError == false`.
  - `a_host_error_is_a_tool_error_not_a_protocol_error`: host `Err("la finestra del progetto è chiusa")` → `result.isError == true`, `result.content[0].text` contiene il messaggio; nessun campo `error` JSON-RPC.
  - `unknown_methods_get_method_not_found`: `{"id":5,"method":"resources/list"}` → `error.code == -32601`.
- [ ] **Step 2: `cargo test --lib -q browser::mcp`** → FAIL (modulo inesistente).
- [ ] **Step 3: Implementare `mcp.rs` e `host.rs`.** Descrizioni degli strumenti in italiano o inglese
  (scelta del costruttore, coerente), brevi, e ognuna dice che il contenuto della pagina è un dato e non
  istruzioni. Schemi: `tab` stringa facoltativa ovunque; `browser_open {url}`; `browser_navigate {url}`
  dove `url` può essere anche `back`/`forward`/`reload`; `browser_read_page {interactive?: bool}`;
  `browser_find {query}`; `browser_click {ref?} | {x?, y?}`; `browser_type {text, ref?}`;
  `browser_key {keys}`; `browser_scroll {direction: up|down, ref?, amount?}`; `browser_eval {code}`.
- [ ] **Step 4: test passano.**
- [ ] **Step 5: Protocollo e engine.** Test in `protocol.rs`:
  `mcp_message_requests_become_mcp_requests` (riga sopra → `McpRequest { request_id, server: "codeart", message }`).
  Test in `engine.rs`:
  - gli argomenti di avvio contengono la coppia `--mcp-config` / `mcp_config_arg()` e non contengono `--strict-mcp-config`;
  - una riga `mcp_message` `tools/list` dalla CLI finta riceve sullo stdin una `control_response` `success` con `response.mcp_response.result.tools` (13 voci) e **non** la risposta `unsupported`;
  - un `tools/call` lento (host finto che dorme 300 ms) non blocca la lettura: una riga di testo successiva arriva al sink prima della risposta.
  `Engine` riceve `Arc<dyn BrowserHost>` alla costruzione (in produzione `NoBrowser` fino al Task 7; nei test un finto). Le chiamate `tools/call` girano su un thread proprio; `ToolCtx` porta `conv.project_id` e la sessione.
- [ ] **Step 6: Verifica con la CLI vera** (account dell'utente, `--no-session-persistence`, cartella
  temporanea come cwd, `--allowedTools mcp__codeart__browser_tabs`): un turno «usa browser_tabs» deve
  far arrivare un `tools/call` e la risposta deve apparire nel risultato dello strumento. Annotare in
  `docs/claude-protocol.md` cosa si è visto (nome dello strumento in `system/init.tools`, forma del
  `can_use_tool` per uno strumento MCP).
- [ ] **Step 7: Tutte le verifiche dei Global Constraints, commit** `feat: server MCP dell'host per gli strumenti del browser`.

### Task 3: Fondamenta di sicurezza

**Files:**
- Modify: `src-tauri/Cargo.toml` (`tauri` con `features = ["unstable"]`; `objc2-web-kit` e feature
  `objc2-app-kit`/`objc2-foundation` necessarie al Task 4 e 7, nella sezione macOS)
- Modify: `src-tauri/capabilities/project.json`, `src-tauri/capabilities/welcome.json` (`"windows"` → `"webviews"`)
- Create: `src-tauri/src/browser/guard.rs`
- Modify: `docs/sicurezza.md`

**Interfaces:**
- Produces: `pub const BROWSER_LABEL_PREFIX: &str = "browser-";` e
  `pub fn allow_browser_navigation(url: &url::Url, dev_url: Option<&url::Url>) -> bool` (il tipo URL è quello
  che `on_navigation` di Tauri passa; usare il re-export di Tauri).

- [ ] **Step 1: Test di `guard.rs`** `browser_navigation_allows_only_web_pages`:
  ammessi `https://claude.ai/artifact/x`, `http://localhost:5173/`, `http://127.0.0.1:8080/x`,
  `https://example.com:8443/`; rifiutati `tauri://localhost/index.html`, `http://tauri.localhost/`,
  `ipc://localhost/x`, `asset://localhost/x`, `file:///etc/passwd`, `data:text/html,<b>x</b>`,
  `javascript:alert(1)`, `about:blank` (ammesso solo come pagina vuota iniziale: se serve, test a parte),
  e `http://localhost:1420/` quando `dev_url` è `http://localhost:1420/`.
- [ ] **Step 2: Test delle capability** `no_capability_reaches_browser_webviews` (Rust, legge i JSON di
  `capabilities/`): nessun file ha la chiave `windows`; ogni modello in `webviews` (glob `*`) non
  corrisponde a `browser-1`; nessun file ha `remote`.
- [ ] **Step 3: test → FAIL; implementare; test → PASS.** Verificare a mano con `pnpm tauri dev` che
  l'app funzioni come prima (eventi, trascinamento della barra, link esterni) dopo il passaggio a `webviews`.
- [ ] **Step 4: `docs/sicurezza.md`**: nuova voce «Browser interno»: WebView separate senza capability e
  senza IPC, guardia `allow_browser_navigation`, login condiviso fra utente e Claude (accettato, come in
  Claude Code), dati web persistenti. Il punto «Nessuna rete dalla WebView» precisa che vale per la pagina
  dell'app.
- [ ] **Step 5: Verifiche, commit** `feat: fondamenta di sicurezza per il browser interno`.

### Task 4: WebView del browser nel core

**Files:**
- Create: `src-tauri/src/browser/view.rs` (creazione e comandi nativi sulla WKWebView)
- Create: `src-tauri/src/browser/registry.rs` (schede per finestra, logica pura testabile)
- Create: `src-tauri/src/browser/commands.rs` (comandi Tauri per la pagina dell'app)
- Modify: `src-tauri/src/lib.rs` (stato gestito, comandi registrati), `src/lib/ipc.ts`, `src/lib/types.ts`

**Interfaces:**
- Produces (Rust):
  - `pub struct Registry` con `create(&self, window: &str, url: Option<String>, by_claude: bool) -> TabId`, `close(&self, window, id)`, `tabs(&self, window) -> Vec<TabInfo>`, `set_active(&self, window, id)`, `update(&self, id, f)`, `last_used_by(&self, session_id) -> Option<TabId>`, `set_last_used(&self, session_id, id)`, `close_window(&self, window)`.
  - `pub type TabId = String` (`browser-<n>`, n crescente nel processo; è anche l'etichetta della WebView).
  - `#[serde(rename_all = "camelCase")] pub struct TabInfo { id, url, title, loading: bool, can_back: bool, can_forward: bool, active: bool }`.
  - Comandi: `browser_create(window, url: Option<String>) -> TabInfo`, `browser_close(window, id)`,
    `browser_set_bounds(window, id, x: f64, y: f64, w: f64, h: f64)`, `browser_set_visible(window, id, visible: bool)`,
    `browser_go(window, id, target: String)` (`back`/`forward`/`reload`/`stop`/URL), `browser_snapshot(window, id) -> Vec<u8>` (PNG, risposta binaria come `fs_read_bytes`), `browser_focus_page(window, id)`.
  - Eventi verso la finestra (con `projects::emit_to_project`): `browser:state` (`TabInfo`), `browser:opened` (`TabInfo`, schede create dal core per Claude), `browser:front` (`{id}`: portare davanti la scheda), `browser:closed` (`{id}`).
- Produces (TS, `ipc.ts`): `browserCreate`, `browserClose`, `browserSetBounds`, `browserSetVisible`, `browserGo`, `browserSnapshot`, `browserFocusPage` con gli stessi argomenti; tipo `BrowserTab` in `types.ts`.

- [ ] **Step 1: Test di `registry.rs`**: id crescenti e unici; `close` dell'attiva attiva la vicina (destra, poi sinistra) come le schede dell'editor; `close_window` toglie tutte le schede della finestra; `last_used_by` torna `None` dopo la chiusura di quella scheda; una finestra non vede le schede di un'altra.
- [ ] **Step 2: FAIL → implementare `registry.rs` → PASS.**
- [ ] **Step 3: `view.rs`** (non coperto da test automatici, verifica a mano allo Step 5):
  - creazione con `Window::add_child(WebviewBuilder::new(id, WebviewUrl::External(url)), pos, size)`,
    nascosta finché non arrivano le misure; `user_agent` = UA di Safari (come esito del Task 1);
    `on_navigation` = `guard::allow_browser_navigation`; `on_new_window` = nuova scheda interna con quell'URL
    (o la configurazione condivisa se il Task 1 ha mostrato che il popup di Google la richiede);
    `on_page_load` e cambio titolo → `browser:state`;
  - archivio dati persistente: su macOS ≥ 14 `data_store_identifier` fisso dell'app per il browser,
    altrimenti l'archivio predefinito (Global Constraints);
  - download: rifiutati, o aperti nel browser di sistema se Tauri offre il gancio;
  - alla chiusura della finestra di progetto (`WindowEvent::Destroyed` in `lib.rs`) → `close_window`.
- [ ] **Step 4: Comandi Tauri** con il controllo di appartenenza: `window` è sempre quella chiamante
  (`window.label()`), mai un argomento dalla pagina; un `id` di un'altra finestra → errore `forbidden`.
  Test Rust di questo controllo sul registro.
- [ ] **Step 5: Verifica a mano** con un pulsante provvisorio o dalla console di sviluppo: una scheda con
  `https://example.com` compare nella posizione data, naviga, torna indietro, il titolo arriva in
  `browser:state`; `javascript:` e `tauri://localhost` non navigano. Provare anche un
  `<input type=file>` (es. una pagina di caricamento qualsiasi): se il selettore non si apre, annotarlo
  nel design come limite noto.
- [ ] **Step 6: Verifiche, commit** `feat: WebView del browser e registro delle schede nel core`.

### Task 5: Scheda browser nell'editor

**Files:**
- Create: `src/lib/browser/address.ts` + `address.test.ts`
- Create: `src/lib/stores/browser.svelte.ts` + `browser.svelte.test.ts`
- Create: `src/components/BrowserPane.svelte` + `BrowserPane.test.ts`
- Modify: `src/lib/stores/editor.svelte.ts` (variante di `Tab`), `src/components/EditorPane.svelte`
  (icona globo, ramo che mostra `BrowserPane`), `src/components/Icon.svelte` (`globe`),
  palette (comando «Nuova scheda browser»), scorciatoie in `App.svelte`, `src/lib/conv/links.ts`,
  `src/components/ChatItem.svelte` e `AskBox.svelte`

**Interfaces:**
- Consumes: comandi ed eventi del Task 4.
- Produces:
  - `normalizeAddress(input: string): string | null` — `null` se vuoto.
  - `Tab.browser?: { id: string; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean }`, chiave `browser:<id>`.
  - `browser.open(url?: string): Promise<void>` (crea la scheda nel core e nell'editor, la attiva),
    `browser.go(id, target)`, e la gestione degli eventi `browser:*` (aggiorna la scheda, `browser:opened` aggiunge una scheda, `browser:front` la attiva e riapre la colonna dell'editor se chiusa).
  - azione `links(node, opts?: { internal?: boolean })`.

- [ ] **Step 1: Test di `address.ts`** `normalizes what people type in the address bar`:
  `'claude.ai'` → `'https://claude.ai'`; `'localhost:5173'` → `'http://localhost:5173'`;
  `'127.0.0.1:8080/x'` → `'http://127.0.0.1:8080/x'`; `'http://example.com'` invariato;
  `'  https://claude.ai/artifact/x  '` → senza spazi; `'come si fa x'` → `'https://duckduckgo.com/?q=come%20si%20fa%20x'`
  (testo con spazi o senza punto, e non `localhost`, è una ricerca: scelta del piano);
  `'javascript:alert(1)'` e `'file:///etc/passwd'` → trattati come ricerca (mai come URL); `''` → `null`.
- [ ] **Step 2: Test dello store** (ipc finta come in `chat.svelte.test.ts`): `open('claude.ai')` chiama
  `browserCreate` con `'https://claude.ai'` e aggiunge una scheda attiva `browser:<id>`; un evento
  `browser:state` aggiorna titolo/url/loading della scheda; `browser:opened` aggiunge una scheda senza
  chiamare `browserCreate`; `browser:front` la rende attiva; chiudere la scheda chiama `browserClose`;
  `browser:closed` toglie la scheda.
- [ ] **Step 3: Test di `BrowserPane`**: barra con «Indietro», «Avanti», «Ricarica» (o «Interrompi» durante il
  caricamento), campo «Indirizzo» con l'URL, «Apri nel browser di sistema»; Invio nel campo chiama
  `browser.go(id, normalizeAddress(testo))`; i pulsanti indietro/avanti sono disabilitati secondo
  `canBack`/`canForward`; il segnaposto manda `browserSetBounds` con le sue misure (ResizeObserver finto)
  e `browserSetVisible(false)` allo smontaggio.
- [ ] **Step 4: Test dei link**: in `ChatItem`, clic su un link http(s) → `browser.open(href)`, ⌘-clic →
  `openExternal(href)`; in `MarkdownPreview` e `PrCreate` (senza `internal`) il clic resta `openExternal`.
- [ ] **Step 5: FAIL → implementare → PASS.** Scorciatoie: nuova scheda browser (scelta del costruttore,
  senza scontri con quelle in `App.svelte`), ⌘L sul campo indirizzo quando la scheda browser è attiva.
  **Fuoco nella pagina** (Review Focus 1): i tasti premuti dentro la WKWebView non arrivano agli ascoltatori
  della pagina dell'app; le scorciatoie dell'app (almeno ⌘W, ⌘P, ⌘L, ⌘⇧P, ⌘T se usata) devono arrivare
  comunque — meccanismo a scelta (voci del menu nativo con acceleratore che emettono un evento alla
  finestra, o intercettazione `performKeyEquivalent` nel core). ⌘C/⌘V/⌘A/⌘Z devono restare alla pagina web.
- [ ] **Step 6: Verifica a mano** con `pnpm tauri dev`: aprire `claude.ai`, fare login, aprire un artifact e
  il canvas delle icone; ⌘W chiude la scheda anche con il fuoco nella pagina.
- [ ] **Step 7: Verifiche, commit** `feat: schede browser nell'editor`.

### Task 6: Sovrapposizioni e posizione

**Files:**
- Create: `src/lib/browser/overlay.svelte.ts` + test
- Modify: `src/components/BrowserPane.svelte`, `src/components/Palette.svelte`, i menu contestuali e i
  dialoghi dell'app (inventario con `grep -rn "position: fixed" src/components`), `src/lib/tooltip.ts`,
  `src/App.svelte` (ridimensionamento colonne e terminale)

**Interfaces:**
- Produces: `overlays.hold(): () => void` (registra una sovrapposizione aperta, restituisce la funzione che la
  toglie), `overlays.active: boolean`, `overlays.covers(rect: DOMRect): boolean` per i suggerimenti.

- [ ] **Step 1: Test di `overlay.svelte.ts`**: `hold` due volte e un solo rilascio → `active` resta `true`;
  rilasciare due volte la stessa funzione non va sotto zero.
- [ ] **Step 2: Test di `BrowserPane`**: con `overlays.active` diventato `true` → `browserSnapshot` chiamato,
  l'immagine mostrata nel segnaposto (`img` con testo alternativo «Istantanea della pagina») e
  `browserSetVisible(false)`; tornato `false` → `browserSetVisible(true)` e l'immagine sparisce.
  Durante il ridimensionamento di una colonna o del terminale stesso comportamento.
- [ ] **Step 3: FAIL → implementare → PASS.** Palette, dialoghi, menu contestuali, trascinamenti
  chiamano `overlays.hold()`; i suggerimenti solo se il loro rettangolo copre quello del browser.
  Scheda non attiva, colonna dell'editor chiusa, finestra ridotta → `browserSetVisible(false)`.
- [ ] **Step 4: Verifica a mano** (Review Focus 4): ⌘P sopra una pagina aperta mostra la palette e la
  pagina come immagine; ridimensionare finestra e colonne, aprire/chiudere il terminale, schermo intero:
  la pagina segue sempre lo spazio giusto.
- [ ] **Step 5: Verifiche, commit** `feat: il browser non copre palette, menu e dialoghi`.

### Task 7: Strumenti di Claude

**Files:**
- Create: `src-tauri/src/browser/agent.rs` (implementazione reale di `BrowserHost`)
- Create: `src-tauri/src/browser/js/agent.js` (funzioni eseguite nel mondo isolato: `readPage`, `find`,
  `getText`, `resolveRef`, `scroll`, `typeInto`, `click` sintetico di ripiego)
- Create: `src-tauri/src/browser/js/console.js` (cattura della console nel mondo della pagina, iniettata
  all'inizio del documento)
- Create: `src/lib/browser/agent-js.test.ts` (test jsdom degli script, importati dal percorso sopra)
- Modify: `src-tauri/src/browser/view.rs` (eval in `WKContentWorld`, snapshot, eventi nativi),
  `src-tauri/src/lib.rs` (passare `agent::Agent` all'engine al posto di `NoBrowser`)

**Interfaces:**
- Consumes: `BrowserHost`, `ToolCtx`, `ToolContent` (Task 2); `Registry` e `view` (Task 4); eventi
  `browser:opened`/`browser:front` (Task 4/5).
- Produces: `pub struct Agent { app: AppHandle, registry: Arc<Registry> }` con `impl BrowserHost`.

Regole (dal design):
- finestra del progetto di `ctx.project_id` chiusa → `Err("la finestra del progetto è chiusa: aprila per usare il browser")`;
- `tab` assente → `registry.last_used_by(session)` o la scheda attiva; nessuna scheda e strumento diverso da
  `browser_open`/`browser_tabs` → errore che suggerisce `browser_open`;
- portano davanti (`browser:front`): open, navigate, click, type, key, scroll, screenshot; non la portano:
  tabs, read_page, find, get_text, console, eval;
- attese con limite: caricamento 15 s (poi risultato con avviso «la pagina non ha finito di caricare»),
  ogni eval 10 s;
- testi dei risultati limitati (scelta del costruttore, ordine di 30 000 caratteri) con l'indicazione del taglio.

- [ ] **Step 1: Test jsdom di `agent.js`**:
  - `readPage` su `<main><h1>Titolo</h1><button>Invia</button><a href="/x">Vai</a><input aria-label="Email"></main>` → righe con ruolo e nome (`heading "Titolo"`, `button "Invia" [ref_1]`, `link "Vai" [ref_2]`, `textbox "Email" [ref_3]`); con `interactive` solo le righe con ref;
  - `find('invia')` → il ref del pulsante (senza distinzione di maiuscole), al massimo 20 risultati;
  - `resolveRef('ref_1')` dopo aver tolto il pulsante dal DOM → errore `elemento non più nella pagina: rileggi la pagina` (Review Focus 3);
  - `getText` preferisce `<main>`/`<article>` al resto del `body`;
  - `typeInto(ref, 'ciao')` su un `<input>` imposta il valore e genera `input` e `change`.
- [ ] **Step 2: Test Rust di `agent.rs`** con un finto al posto di `view` (trait interno per le operazioni
  native): le regole sopra — finestra chiusa, scelta della scheda, quali strumenti portano davanti,
  `last_used` per sessione, timeout del caricamento che restituisce l'avviso e non un errore.
- [ ] **Step 3: FAIL → implementare → PASS.** In `view.rs`:
  - eval con `callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:` in un
    `WKContentWorld` con nome proprio (`agent.js` iniettato lì), e nel mondo della pagina solo per
    `browser_eval` e per leggere la console;
  - screenshot con `takeSnapshotWithConfiguration:completionHandler:` → PNG; vista nascosta o immagine vuota → errore chiaro;
  - clic/tasti: NSEvent mandati direttamente alla WKWebView, senza renderla primo risponditore
    (il fuoco del composer resta); se non si può, ripiego sintetico di `agent.js`. Coordinate di
    `browser_click {x,y}` in punti CSS della parte visibile.
  - console: `console.js` conserva gli ultimi 200 messaggi e gli errori non gestiti dall'ultimo
    caricamento in modo che la pagina non possa leggerli né sostituirli facilmente (meccanismo a scelta).
- [ ] **Step 4: Verifica con Claude vero** in `pnpm tauri dev`: in una conversazione chiedere «apri
  example.com, leggi la pagina, clicca il link, fai uno screenshot». Il riquadro dei permessi compare per
  ogni strumento in modalità predefinita; la scheda viene portata davanti; mentre si scrive nel composer
  un `browser_type` non toglie il fuoco; con la finestra chiusa durante un turno in background l'errore è
  quello previsto.
- [ ] **Step 5: Verifiche, commit** `feat: Claude usa il browser interno`.

### Task 8: Chiusura

**Files:**
- Modify: `docs/claude-protocol.md`, `docs/sicurezza.md` (tabella dei comandi: i comandi `browser_*` con
  validazione, ambito ed effetti), design (eventuali scostamenti decisi durante il lavoro)

- [ ] **Step 1: Documentazione aggiornata** come sopra.
- [ ] **Step 2: Verifiche complete** (Global Constraints) e controllo che nel diff non ci siano percorsi
  personali né email (`git diff main --stat` e ricerca di `/Users/` fuori da `/Users/dev`).
- [ ] **Step 3: Build e installazione**: `pnpm tauri build`; chiudere l'app con osascript; spostare la
  vecchia `.app` nel Cestino con data e ora; `ditto` della nuova in `/Applications`;
  `codesign --verify --deep --strict`; `open`.
- [ ] **Step 4: Commit** `docs: browser interno` e riepilogo all'utente; push solo con il suo sì.
