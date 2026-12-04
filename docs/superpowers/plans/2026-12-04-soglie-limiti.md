# Soglie dei limiti d'uso — piano di lavoro

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude sa a che punto sono i limiti di 5 ore e settimanale, registra la regola detta in chat («fino
all'80%… e riprendi da solo»), e Code Art avvisa, mette in pausa e fa riprendere secondo la regola.

**Architecture:** tutto nel core Rust: `src-tauri/src/limits/` con il lettore di `/usage` (testo → dati), le regole
salvate nel database, una funzione pura che decide le azioni, e un controllore che le esegue con l'`Engine`
(interrompe, invia, programma la ripresa) e avvisa la pagina dell'app. Gli strumenti `usage_*` si aggiungono al server
MCP `codeart`.

**Tech Stack:** Rust (Tauri 2, rusqlite, libc per l'ora locale), Svelte 5, Vitest, `cargo test`.

**Spec:** `docs/superpowers/specs/2026-12-04-soglie-limiti-design.md`

## Global Constraints

- Testi in italiano; i messaggi che Code Art manda a Claude iniziano con `[Code Art]`.
- Fonte dei dati: `claude -p /usage --no-session-persistence` (con l'ambiente di lancio dell'engine, cartella di lavoro
  temporanea dell'app) ogni 3 minuti mentre lavora una conversazione con regola, e quando `usage_limits` trova un dato
  più vecchio di 60 s; più ogni `ClaudeEvent::RateLimit`.
- «Settimanale» = il più alto fra le righe `Current week (...)`.
- Avviso a soglia − 5 punti, una volta per finestra (per ora di azzeramento).
- Ripresa automatica all'azzeramento + 60 s.
- Repo pubblico: fixture con percorsi `/Users/dev/...`; esperimenti CLI solo con `--no-session-persistence`.
- Commit con `git -c user.name=davideorsini94 -c user.email=davide.orsini1994@gmail.com`, riga
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; ramo `soglie-limiti`, a fine lavoro merge in `develop`.
- Verifiche: `pnpm -s typecheck`, `pnpm -s test`, `cargo test` in `src-tauri`.

## Review Focus

1. Formato di `/usage` diverso (righe mancanti, «resets 8pm» senza data, ore a cavallo della mezzanotte, anno nuovo):
   nessun panico, dato «non disponibile» per la riga che non si legge. → Task 1.
2. Riavvio dell'app con conversazioni in pausa e riprese già scadute: la ripresa avviene all'avvio, una volta. → Task 4.
3. Ripresa con dato vecchio ancora sopra soglia: torna in pausa fino all'azzeramento seguente, senza ciclo. → Task 3.
4. Conversazione eliminata o archiviata con una regola: regola tolta, nessun timer orfano. → Task 2/4.
5. Messaggi di Code Art nella storia riletta dal file: mostrati come avvisi, non come messaggi dell'utente. → Task 6.

---

### Task 1: Lettore di `/usage` e stato dei limiti

**Files:** Create `src-tauri/src/limits/mod.rs`, `src-tauri/src/limits/usage.rs`; Modify `src-tauri/src/lib.rs`.

**Interfaces — Produces:**
- `pub struct Window { pub pct: f64, pub resets_at: Option<i64>, pub label: String }` (pct 0–100, `resets_at` Unix s)
- `pub struct Usage { pub five_hour: Option<Window>, pub weekly: Option<Window>, pub at: i64 }`
- `pub fn parse_usage(text: &str, now: i64) -> Usage` — righe `Current session: N% used · resets <quando>` e
  `Current week (<etichetta>): N% used · resets <quando>`; settimanale = la riga con pct più alto.
  `<quando>`: `Dec 4 at 8:29pm`, `Dec 4 at 8pm`, `8:29pm`, `8pm` (+ `(Fuso)` ignorato: ora locale di sistema con
  `libc::mktime`); senza data = oggi, o domani se già passata; data già passata di oltre un giorno = anno successivo.
- `pub fn from_rate_windows(windows: &[RateWindow], now: i64) -> Usage` (five_hour, il più alto `seven_day*`).
- `pub struct UsageCache` con `get(&self) -> Option<Usage>`, `put(&self, u: Usage)` (tiene il più recente per `at`).
- `pub fn fetch_usage(launch: &Launch) -> Result<String, String>` — esegue la CLI, timeout 30 s, restituisce il campo
  `result` dell'output `--output-format json`.

- [ ] Test `parse_usage` con il testo reale (in `tests`, ore fisse): sessione 27 % con azzeramento il 4 dic alle 20:29
  locali, settimanale 88 % «all models» scelto rispetto a «Fable» 29 %; righe mancanti → `None`; `8pm` senza data.
- [ ] Test `from_rate_windows`: `seven_day_opus` più alto di `seven_day` vince; `utilization` mancante → `None`.
- [ ] FAIL → implementare → PASS; commit `feat: lettura dei limiti d'uso da /usage`.

### Task 2: Regole nel database

**Files:** Modify `src-tauri/src/store.rs`.

**Interfaces — Produces:** `pub struct UsageRule { session_id, five_hour_pct: Option<u8>, weekly_pct: Option<u8>,
auto_resume: bool, paused_window: Option<String> /* "five_hour"|"weekly" */, paused_until: Option<i64>,
pause_at_turn_end: bool, suspended_five_until: Option<i64>, suspended_weekly_until: Option<i64>,
warned_five_reset: Option<i64>, warned_weekly_reset: Option<i64> }`; `Store::usage_rule_get/set/delete/list`.
Tabella `usage_rules` (chiave `session_id`); `delete_conversation`/archiviazione tolgono la regola.

- [ ] Test di andata e ritorno, `list`, cancellazione con la conversazione. FAIL → PASS; commit.

### Task 3: Decisioni (funzione pura)

**Files:** Create `src-tauri/src/limits/rules.rs`.

**Interfaces — Produces:** `pub enum Action { Warn { window, pct, threshold, resets_at }, Interrupt, Pause { window,
until: Option<i64> }, PauseAtTurnEnd { window, until }, Resume, ClearSuspension { window } }` e
`pub fn decide(rule: &UsageRule, usage: &Usage, working: bool, now: i64) -> (UsageRule, Vec<Action>)`.

Regole (dal design): soglia − 5 → `Warn` una volta per `resets_at`; ≥ soglia e non sospesa → lavora: `Interrupt` +
`Pause`; ferma: `Pause`; regola appena registrata (flag dal chiamante) → `PauseAtTurnEnd`; sospensione scaduta
(`now ≥ suspended_*_until`) → `ClearSuspension`; pausa con `auto_resume` e `now ≥ until + 60` → `Resume`; dopo una
ripresa, un dato ancora ≥ soglia con lo stesso `resets_at` vecchio → nuova `Pause` fino al `resets_at` del dato.

- [ ] Test, uno per riga sopra, più: nessuna azione senza regola per quel limite; dato senza percentuale → nessuna
  azione. FAIL → PASS; commit.

### Task 4: Controllore nel core

**Files:** Create `src-tauri/src/limits/controller.rs`; Modify `src-tauri/src/claude/engine.rs` (gancio sugli eventi
`RateLimit`, `TurnEnd`, avvio turno, `send` dell'utente), `src-tauri/src/lib.rs`.

**Interfaces — Produces:** `pub struct Limits` con `on_usage(&self, u: Usage)`, `on_turn_end(&self, sid)`,
`on_turn_start(&self, sid)` (in pausa → interrompe), `on_user_send(&self, sid, usage)` (sopra soglia o in pausa →
sospende fino all'azzeramento, toglie la pausa), `set_rule`, `clear_rule`, `resume_now(sid)`; poller ogni 3 min
mentre lavora una conversazione con regola; timer di ripresa per conversazione; all'avvio rilegge le regole e
programma le riprese (quelle scadute subito). Eventi alla pagina: `limits:state` `{sessionId, rule, paused, until,
suspended}` e `limits:notice` `{sessionId, text}`. Messaggi a Claude con `Engine::send` (testo `[Code Art] …`).

- [ ] Test con un `Engine` di prova (CLI finta) e orologio iniettabile: avviso inviato una volta; pausa con interruzione;
  ripresa programmata che invia il messaggio; messaggio dell'utente in pausa che sospende; riavvio con ripresa scaduta.
- [ ] FAIL → PASS; commit.

### Task 5: Strumenti di Claude

**Files:** Modify `src-tauri/src/browser/mcp.rs` (definizioni `usage_limits`, `usage_rule_set {five_hour_pct?,
weekly_pct?, auto_resume}`, `usage_rule_clear`), un `host` composito che manda `browser_*` all'agente del browser e
`usage_*` a `Limits`.

- [ ] Test: `tools/list` con 16 strumenti; `usage_rule_set` senza percentuali → errore leggibile; risultato di
  `usage_limits` con percentuali, azzeramenti, età del dato e regola. FAIL → PASS; commit.

### Task 6: Interfaccia

**Files:** `src/lib/stores/limits.svelte.ts` (+ test), chip nella barra del compositore, banner di pausa con «Riprendi
ora», avvisi `[Code Art]` nella chat (dal vivo da `limits:notice`; dalla storia: messaggi utente che iniziano con
`[Code Art]` mostrati come avviso), comandi `limits_rule_clear`, `limits_resume` (in `docs/sicurezza.md`).

- [ ] Test dello store, del chip (✕ toglie la regola), del banner, del rendering degli avvisi. FAIL → PASS; commit.

### Task 7: Chiusura

- [ ] `docs/claude-protocol.md` (frequenza di `rate_limit_event`, `/usage`), verifiche complete, build, installazione,
  revisione finale indipendente, prova con l'utente, merge in `develop`.
