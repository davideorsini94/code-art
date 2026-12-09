# Soglie dei limiti d'uso — design

Data: 2026-12-04. Progetto fuori dalle tappe.

## Perché

Richiesta dell'utente: Claude, nelle conversazioni di Code Art, deve sapere a che punto è dei limiti d'uso
dell'account (finestra di 5 ore e settimanale), perché l'utente vuole poter dire di lavorare **fino a una certa
percentuale** di quei limiti. Scelte dell'utente:

- alla soglia il lavoro lo fermano **sia Claude** (chiude da sé, in modo pulito) **sia Code Art** (rete di sicurezza);
- la soglia **si dice a Claude in chat**, per ogni conversazione (es. «lavora fino all'80% del settimanale»);
- quando il limite si azzera Claude **riprende da solo solo se gliel'hai detto** («…e poi riprendi da solo»);
  altrimenti aspetta che l'utente scriva di riprendere.

## Obiettivi

- Claude legge in ogni momento la percentuale usata dei due limiti, quando si azzerano e la regola della conversazione.
- L'utente detta la regola in linguaggio naturale; Claude la registra con uno strumento; Code Art la fa rispettare.
- Vicino alla soglia Claude riceve un avviso nella conversazione e chiude il lavoro in corso.
- Alla soglia Code Art interrompe il turno della conversazione e la mette **in pausa per limite**.
- All'azzeramento: con «riprendi da solo» Code Art gli dice di continuare; senza, la conversazione resta in pausa
  finché l'utente non scrive.
- La regola si vede nella conversazione e si può togliere.

## Non obiettivi

- Nessuna soglia globale in Impostazioni (si può aggiungere dopo come valore predefinito).
- Nessun limite sui costi in denaro o sui token di una singola conversazione.
- Nessuna previsione del consumo («quanto manca»): solo la percentuale che la CLI riporta.

## Anti-obiettivi

- Code Art che interrompe o fa ripartire una conversazione **senza** che l'utente l'abbia chiesto per quella
  conversazione.
- Un riavvio automatico che non avviene perché l'app è stata riavviata nel frattempo (la pausa e il riavvio
  programmato devono sopravvivere al riavvio dell'app).
- Un ciclo «riparte → supera subito la soglia → riparte» senza fine.

## Approcci considerati

1. **Regole e controllo nel core Rust (engine)** — scelto. L'engine vede gli eventi `rate_limit_event` di tutte le
   conversazioni (anche con la finestra chiusa e nei turni in sottofondo), può interrompere e inviare, e un timer nel
   core riprende all'azzeramento anche con la finestra chiusa.
2. Controllo nella pagina dell'app (store `usage`) — scartato: con la finestra chiusa i turni continuano in sottofondo
   senza controllo, e con più finestre lo stesso limite verrebbe gestito due volte.
3. Soglia solo nel prompt di sistema, senza strumenti — scartato: Claude non saprebbe la percentuale attuale e nessuno
   lo fermerebbe se non ci fa caso (l'utente ha chiesto anche la rete di sicurezza).

## Dati sui limiti (verificato con la CLI 2.1.335, 2026-12-04)

- La CLI manda `rate_limit_event` (`ClaudeEvent::RateLimit { windows }`: `five_hour`, `seven_day`, …, `utilization`
  0–1, `resets_at`) **una sola volta per processo**, dopo la prima risposta: in tre turni con molte chiamate è
  arrivato un solo evento. Da solo non basta a fermare un lavoro lungo.
- `claude -p /usage --no-session-persistence` risponde con i dati aggiornati **senza consumare** (comando locale:
  `num_turns: 0`, costo 0), in testo:
  `Current session: 27% used · resets Dec 4 at 8:29pm (Europe/Rome)`,
  `Current week (all models): 88% used · resets …`, `Current week (Fable): 29% used · resets …`.
- Fonte dei dati quindi: **interrogazione periodica di `/usage`** dal core (processo a parte, nessuna sessione),
  ogni 3 minuti mentre lavora almeno una conversazione con una regola, e al bisogno per `usage_limits` se il dato ha
  più di un minuto; più ogni `rate_limit_event` che arriva. Il testo di `/usage` si legge con un parser tollerante
  (righe `Current session` / `Current week (...)`, percentuale e ora di azzeramento); se il formato non si riconosce,
  restano gli eventi e lo strumento lo dice («dato non disponibile»).
- **«Settimanale» = il limite settimanale di tutti i modelli** (`Current week (all models)`, `seven_day`): quello
  della barra dei limiti di Code Art. I limiti settimanali per modello non contano per la regola. (Corretto il 9 dic
  su indicazione dell'utente: prima era «il più alto», e con Fable al 27% contro il 22% di tutti i modelli Claude
  riportava un valore diverso dalla barra.)
  Avvisi e banner dicono quale («settimana, tutti i modelli»).
- I limiti sono dell'account: l'ultimo dato vale per tutte le conversazioni.
- Il server MCP `codeart` (browser interno) esiste già: si aggiungono strumenti lì.

## Comportamento

### Strumenti di Claude (server MCP `codeart`)

| Strumento | Cosa fa |
|---|---|
| `usage_limits` | percentuale usata di 5 ore e settimanale, ora di azzeramento, età del dato («aggiornato 2 min fa»), e la regola della conversazione con il suo stato (attiva, in pausa, sospesa) |
| `usage_rule_set` | registra la regola della conversazione: `five_hour_pct?`, `weekly_pct?` (1–100, almeno una), `auto_resume` (bool) |
| `usage_rule_clear` | toglie la regola della conversazione |

Le descrizioni dicono a Claude di usare `usage_rule_set` quando l'utente indica un limite d'uso fino a cui lavorare,
con `auto_resume: true` solo se l'utente ha detto di riprendere da solo, e di rispondere confermando la regola.
I permessi passano come per ogni strumento.

### Avviso vicino alla soglia

Quando un dato nuovo porta una percentuale ≥ soglia − 5 punti (per un limite della regola) e la conversazione lavora,
Code Art le manda un messaggio (in coda, entra fra un passo e l'altro), una volta per finestra:
«[Code Art] Limite settimanale al 76% (soglia 80%): chiudi il lavoro in corso — completa la modifica, verifica e
fermati.» Nella chat compare come avviso di Code Art (non come messaggio dell'utente).

### Pausa alla soglia

Ogni dato nuovo si controlla per **tutte** le conversazioni con una regola (scelte di Claude):

- conversazione che lavora, percentuale ≥ soglia → Code Art interrompe il turno e la mette **in pausa per limite**;
- conversazione ferma → passa in pausa senza interrompere nulla (banner e, con `auto_resume`, ripresa programmata);
- regola registrata quando la percentuale è già sopra soglia → lo strumento lo dice a Claude, e la pausa scatta a
  fine del turno in corso (il turno che ha confermato la regola non si interrompe).

La conversazione in pausa per limite tiene (limite superato, ora di azzeramento, `auto_resume`). Un banner nella
conversazione lo dice: «In pausa al 81% del limite settimanale. Riprende da sola alle 14:00» oppure «…Scrivi per
riprendere». Mentre è in pausa, un turno che parte da solo (es. messaggi già in coda nella CLI) viene interrotto.

### Ripresa

- **Automatica** (`auto_resume`): all'ora di azzeramento (+ 1 minuto di margine) Code Art toglie la pausa e manda:
  «[Code Art] Il limite settimanale si è azzerato: riprendi il lavoro da dove ti eri fermato.»
- **Dall'utente**: qualsiasi messaggio dell'utente in una conversazione in pausa, o sopra soglia anche se non
  ancora in pausa, toglie la pausa e **sospende la regola per quel limite fino al suo azzeramento** (l'utente ha deciso di andare oltre); il banner lo dice e
  la regola torna attiva alla finestra successiva. Il banner ha anche un pulsante «Riprendi ora» con lo stesso effetto.
- Dopo una ripresa automatica, se il primo evento mostra ancora la percentuale sopra soglia (dato vecchio, finestra
  non ancora ripartita), la conversazione torna in pausa e il prossimo tentativo è all'azzeramento seguente: niente
  ciclo.

### Persistenza

Regola, pausa e ora di ripresa sono salvate nel database (per conversazione) e ripristinate all'avvio: le riprese
programmate ripartono con un timer; una ripresa scaduta mentre l'app era chiusa avviene all'avvio.

### Interfaccia

- Nella barra sotto il compositore, accanto ai limiti, un chip con la regola: «Fino all'80% sett. · riprende da sola»;
  ✕ per toglierla (equivale a `usage_rule_clear`).
- Banner di pausa sopra il compositore con «Riprendi ora».
- Gli avvisi di Code Art nella chat con un aspetto proprio (non bolle dell'utente).

## Cosa resta al costruttore

- Schema del database (colonne sulla conversazione o tabella a parte), forma esatta degli eventi verso la pagina.
- Testi esatti in italiano, aspetto di chip, banner e avvisi.
- Come mostrare l'avviso di Code Art nella chat (nuovo tipo di elemento o evento dedicato) e come il lettore della
  storia lo riconosce nel file di sessione (il testo inizia con `[Code Art]`).
- Formato del risultato di `usage_limits`.
