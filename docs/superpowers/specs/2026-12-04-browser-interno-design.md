# Browser interno — design

Data: 2026-12-04. Progetto fuori dalle tappe.

## Perché

Richiesta dell'utente: un browser dentro Code Art "come Claude Code", leggero, per vedere gli artifact
di claude.ai (anche i canvas di design), pagine web e i siti in sviluppo, senza passare a Chrome. Alla
domanda «solo per te o anche per Claude?» ha risposto: **anche Claude deve poterlo usare** — aprire
pagine, leggerle, cliccare, scrivere, fare screenshot — per controllare il proprio lavoro, come fa il
riquadro Browser di Claude Code.

## Obiettivi

- Schede browser nell'area dell'editor, accanto ai file, con barra dell'indirizzo, indietro/avanti,
  ricarica, indicatore di caricamento e «Apri nel browser di sistema».
- Motore: **WebKit di macOS** (WKWebView, lo stesso di Safari) — scelta dell'utente fra tre approcci.
  Niente da scaricare.
- Login persistente: si accede a claude.ai una volta, i cookie restano fra un avvio e l'altro.
- Claude, nelle conversazioni di Code Art, ha strumenti per usare le schede browser della sua finestra.
- La sicurezza di oggi resta intatta: la pagina dell'app non carica mai contenuti remoti e le pagine del
  browser non possono chiamare nessun comando dell'app.

## Non obiettivi

- Niente estensioni, segnalibri, cronologia consultabile, gestione password, download (un download si
  apre nel browser di sistema o viene rifiutato).
- Niente strumenti per sviluppatori per l'utente nella prima versione (l'ispettore WebKit si può
  aggiungere dopo).
- Niente regole per sito sui permessi di Claude: valgono i permessi normali degli strumenti (sotto).
- Niente browser in una finestra separata, niente Chromium.

## Anti-obiettivi (sarebbe un fallimento anche se funziona)

- Una pagina web che riesce a chiamare un comando Tauri, leggere file del progetto o far navigare la
  pagina dell'app.
- Il browser che copre e rende inutilizzabili palette, menu, dialoghi o suggerimenti dell'app.
- Un'app sensibilmente più pesante o lenta all'avvio quando il browser non è aperto.

## Approcci considerati

1. **WebKit in un riquadro dell'app** — scelto dall'utente. Una seconda WebView nativa dentro la
   finestra di progetto, posizionata sopra lo spazio dell'area editor. Leggero, motore già presente.
   Contro: la vista nativa sta sopra l'HTML dell'app (va gestita la sovrapposizione); input simulati
   possono essere ignorati da qualche sito (mitigato con eventi nativi, sotto).
2. Chromium comandato via DevTools Protocol, come Playwright — scartato: ~150 MB da scaricare, pagina
   mostrata come flusso di immagini, non leggero.
3. WebKit in una finestra separata — scartato: più semplice, ma non sta affiancato alla chat come in
   Claude Code.

Canale per gli strumenti di Claude (scelta di Claude, verificata): **server MCP «sdk» servito da Code
Art sullo stesso stdin/stdout della conversazione**. Con
`--mcp-config '{"mcpServers":{"codeart":{"type":"sdk","name":"codeart"}}}'` la CLI (2.1.335,
provata) manda `control_request` con `subtype: "mcp_message"`, `server_name` e un messaggio JSON-RPC
(`initialize`, poi `tools/list`, `tools/call`). Nessun processo in più, nessuna porta di rete.
Scartati: server MCP HTTP su 127.0.0.1 (porta aperta, serve un token) e binario MCP separato che parla
con l'app via socket (più pezzi da mantenere).

## Come appare

```
┌ barra ┬ conversazione ─────────┬ main.rs │ 🌐 claude.ai/artifact/… × │ ＋ ─────────┐
│       │                        │ ← → ⟳  [ https://claude.ai/artifact/5Rf…  ] ↗     │
│       │  Claude: apro la       │                                                  │
│       │  pagina e controllo…   │            (pagina web, WKWebView)               │
│       │  ▸ browser_navigate    │                                                  │
│       │  ▸ browser_screenshot  │                                                  │
│       │                        ├──────────────────────────────────────────────────┤
│       │ [ composer ]           │ terminale (se aperto)                            │
└───────┴────────────────────────┴──────────────────────────────────────────────────┘
```

- La scheda browser è una scheda dell'editor come le altre (icona globo, titolo della pagina, ×).
  Più schede browser insieme sono ammesse; ognuna ha la sua WebView, visibile solo quando è attiva.
- Nuova scheda browser: dalla palette («Nuova scheda browser») e da una scorciatoia (scelta del
  costruttore, senza scontrarsi con quelle esistenti). La scheda vuota mostra la barra dell'indirizzo a
  fuoco; testo senza schema → `https://`; `localhost:3000` → `http://localhost:3000`.
- **Link nella chat** (proposta di Claude, confermata dall'utente): i link http(s) nei messaggi aprono
  una scheda nel browser interno; ⌘-clic li apre nel browser di sistema. Link nel terminale e in Monaco
  restano al browser di sistema come oggi.
- `target=_blank` / `window.open` in una pagina → nuova scheda browser interna.

## Strumenti di Claude

Server MCP `codeart`; nomi visti dalla CLI: `mcp__codeart__<nome>`. Agiscono sulle schede browser della
finestra di progetto della conversazione. `tab` è facoltativo: senza, la scheda browser attiva (o
l'ultima usata da Claude).

| Strumento | Cosa fa |
|---|---|
| `browser_tabs` | elenca le schede browser (id, url, titolo, attiva) |
| `browser_open` | apre `url` in una nuova scheda e la porta davanti; attende il caricamento |
| `browser_navigate` | `url`, oppure `back` / `forward` / `reload`; attende il caricamento |
| `browser_read_page` | albero di accessibilità semplificato con riferimenti `ref_N` agli elementi; opzione `interactive` per i soli elementi cliccabili/scrivibili; troncato oltre un limite |
| `browser_find` | elementi il cui ruolo/nome/testo contiene `query` (max 20 `ref_N`) |
| `browser_get_text` | testo visibile della pagina (contenuto principale prima), con limite |
| `browser_click` | clic su `ref` o su coordinate `x,y` (della pagina visibile) |
| `browser_type` | scrive `text` nell'elemento a fuoco o in `ref` |
| `browser_key` | tasti (`Enter`, `Tab`, `Escape`, frecce, `cmd+a`…) |
| `browser_scroll` | scorre la pagina o un elemento (`ref`), su/giù |
| `browser_screenshot` | immagine PNG della parte visibile (contenuto MCP `image`) |
| `browser_console` | messaggi della console (log/warn/error ed errori non gestiti) dall'ultimo caricamento |
| `browser_eval` | esegue JavaScript nella pagina e restituisce il risultato serializzato (per ispezione) |

- I risultati sono dati non fidati della pagina: niente nelle descrizioni degli strumenti li presenta
  come istruzioni.
- Gli script degli strumenti girano in un **mondo JavaScript isolato** (`WKContentWorld`), così la
  pagina non può alterarli; solo `browser_eval` e la cattura della console lavorano nel mondo della
  pagina.
- Clic, tasti e scrittura: preferire **eventi nativi** mandati alla WKWebView (NSEvent mouse/tastiera,
  `insertText:`), che la pagina vede come veri (`isTrusted`); l'evento sintetico in JavaScript è il
  ripiego dove quello nativo non si può.
- Permessi: le chiamate passano dal percorso di permesso che Code Art usa già per tutti gli strumenti
  (`--permission-prompt-tool stdio` → riquadro di permesso nella chat), secondo la modalità della
  conversazione. Nessuna regola in più.
- Gli strumenti esistono in ogni conversazione di Code Art, anche senza schede browser aperte
  (`browser_open` ne crea una). Il `--mcp-config` si aggiunge senza `--strict-mcp-config`: i server
  MCP dell'utente restano.
- Una chiamata a un sito che non risponde non blocca la conversazione: attese con limite di tempo,
  errore leggibile («la pagina non ha finito di caricare entro …»).
- Scheda attiva (scelta di Claude): apertura, navigazione, clic, tasti, scrittura, scorrimento e
  screenshot portano davanti la scheda su cui agiscono (l'utente vede cosa fa Claude, come in Claude
  Code; e WebKit disegna e riceve input in modo affidabile solo nella vista visibile). Lettura, ricerca,
  testo, console ed eval non cambiano la scheda attiva.
- Fuoco della tastiera (scelta di Claude): gli eventi nativi si mandano direttamente alla WKWebView senza
  renderla il primo risponditore della finestra, così chi sta scrivendo nel composer non perde il fuoco.
  Se l'evento nativo non è possibile (vista nascosta, istantanea al suo posto perché è aperta una
  palette o un menu), si ripiega sull'evento sintetico in JavaScript.
- Finestra e colonne (scelta di Claude): lo stato delle schede browser vive nella finestra di progetto.
  Se la finestra del progetto è chiusa (un turno in background continua anche così), gli strumenti
  rispondono con un errore leggibile e non riaprono nulla. Se la colonna dell'editor è chiusa, uno
  strumento che porta davanti una scheda la riapre. Una finestra ridotta a icona non viene ripristinata:
  se uno screenshot esce vuoto, l'errore lo dice.
- Più conversazioni nella stessa finestra condividono le schede; «l'ultima scheda usata da Claude» si
  ricorda per conversazione. Nessun blocco fra conversazioni sulla stessa scheda.

## Sicurezza (vincoli per il costruttore)

- **Nessuna IPC per le pagine del browser.** Le capability di oggi (`capabilities/project.json`) sono
  legate alle finestre `proj-*`: in Tauri 2 una capability per finestra vale per **tutte** le WebView
  della finestra. Vanno legate alle WebView dell'app (`webviews`), e le WebView del browser hanno
  un'etichetta che nessuna capability include. Le pagine remote non hanno `remote.urls` in nessuna
  capability. Test che lo dimostrano.
- **Guardia di navigazione del browser**: solo `http:` e `https:`; rifiutati `tauri:`, `ipc:`,
  `asset:`, `file:`, `data:` di primo livello, `javascript:` e l'origine dell'app stessa (anche
  `http://localhost:1420` in sviluppo). `localhost` e `127.0.0.1` su altre porte sono ammessi (siti in
  sviluppo). Test.
- La pagina dell'app resta com'è: CSP invariata, nessun contenuto remoto, la sua guardia di navigazione
  invariata.
- Archivio dei dati web: persistente (cookie e login restano). Se WebKit lo consente con il minimo
  macOS dell'app (13.0), un archivio separato da quello della pagina dell'app; altrimenti quello
  predefinito, che resta comunque separato per origine.
- Il login del browser è condiviso fra utente e Claude: Claude vede ciò che vede l'utente (anche
  claude.ai). È accettato, come in Claude Code; va scritto in `docs/sicurezza.md`.
- `docs/sicurezza.md` aggiornato: nuova WebView, cosa può e non può fare, comandi nuovi nella tabella.

## Sovrapposizione con l'HTML dell'app

La WebView nativa sta sopra la pagina dell'app. Quando qualcosa dell'app deve comparire sopra l'area del
browser (palette, menu, dialoghi, suggerimenti, trascinamenti, ridimensionamento delle colonne), il
browser va nascosto e al suo posto si mostra un'istantanea statica della pagina, così l'utente non vede
un buco. Quando la scheda browser non è attiva, la finestra si rimpicciolisce o la colonna dell'editor
si chiude, la WebView è nascosta. La posizione e la dimensione seguono lo spazio dell'area editor
(ridimensionamenti, terminale aperto/chiuso, schermo intero).

## Note e rischi noti

- **Login Google — da verificare per primo.** L'utente entra in claude.ai **con Google**, e Google
  rifiuta spesso l'accesso dalle WebView incorporate (`disallowed_useragent`). Il primo passo del piano è
  una prova go/no-go del login nella WKWebView, prima di tutto il resto:
  1. user agent di Safari (della versione di macOS in uso) sulla WebView del browser;
  2. il popup di Google (`window.open`) deve restare nella stessa WebView/scheda o in una scheda interna
     che condivide i cookie, non finire nel browser di sistema;
  3. ripiego se Google rifiuta comunque: accesso a claude.ai con l'email dell'account; se il link
     arriva nel client di posta, l'utente lo incolla nella barra dell'indirizzo del browser interno.
  Se nessuna delle tre funziona, ci si ferma e si decide con l'utente prima di costruire il resto.

  **Esito della prova (2026-12-04): riuscito.** Una WKWebView con user agent di Safari
  (`… Version/<versione di Safari> Safari/605.1.15`, macOS 27.2) e il popup creato con la **stessa**
  `WKWebViewConfiguration` (`createWebViewWith`) bastano: claude.ai apre Google in un popup
  (`accounts.google.com/o/oauth2/v2/auth?…display=popup`), Google non rifiuta, e dopo il consenso il popup
  si chiude e claude.ai entra senza ricaricare la pagina. Quindi nel browser di Code Art `window.open`
  deve creare una WebView che condivide la configurazione della scheda d'origine (non una nuova scheda
  indipendente) e chiudersi quando la pagina chiama `window.close()`.
- `<input type=file>` nelle pagine: wry potrebbe non mostrare il selettore; accettabile nella prima
  versione, ma va verificato e annotato.
- Screenshot di una scheda nascosta: WebKit può restituire un'immagine vuota; `browser_screenshot`
  deve portare davanti la scheda o dirlo nell'errore.
- La funzione Tauri per più WebView in una finestra (`Window::add_child`) richiede la feature
  `unstable` di `tauri`.

## Cosa resta al costruttore

- La scorciatoia per la nuova scheda, l'icona, i testi esatti (in italiano, stile dell'app).
- Il formato esatto dell'albero di `browser_read_page` e i limiti di dimensione dei risultati.
- Come catturare la console senza che la pagina possa leggere o falsificare il canale.
- Se e come ripristinare le schede browser al riavvio, seguendo quello che l'editor fa per i file.
- La forma esatta della `control_response` a `mcp_message` (da verificare con la CLI vera e scrivere in
  `docs/claude-protocol.md`, come le altre parti del protocollo).

## Scostamenti decisi durante la costruzione (2026-12-04)

- **Input di Claude con eventi sintetici in JavaScript**, non con NSEvent nativi: un clic nativo può rendere la
  WKWebView primo risponditore e togliere il fuoco al composer. Enter (invio del modulo), Tab (fuoco successivo),
  Backspace e ⌘A hanno l'azione predefinita fatta dallo script. Limite: i siti che accettano solo eventi
  «veri» (popup aperti da un clic, selettori di file) possono non reagire.
- **Popup con dimensioni** (`window.open` con `width`/`height`, come il login Google) → finestra popup che
  condivide la configurazione della scheda d'origine; **`target=_blank` senza dimensioni** → nuova scheda interna.
- **Scorciatoie con il fuoco nella pagina web**: menu nativo «Vista» (⌘P, ⌘⇧P, ⌘K, ⌘T nuova scheda browser,
  ⌘L barra dell'indirizzo). ⌘W resta «Chiudi finestra» come nel resto dell'app.
- Testo nella barra dell'indirizzo che non è un indirizzo → ricerca DuckDuckGo.
- I comandi Tauri dell'app prendono la `Webview` chiamante e non più la `WebviewWindow`: con una WebView figlia
  Tauri non considera più la finestra una `WebviewWindow` e rifiuterebbe i comandi.
- Screenshot di Claude in JPEG.

