# Ricerca con ⌘F nel riquadro aperto — design breve

Approvato il 2026-12-17.

## Perché

Cercare una parola nel terminale, nel documento o nella conversazione con Claude che si ha davanti, come in qualsiasi IDE.

## Comportamento

- ⌘F apre una barra in alto a destra del riquadro con il fuoco (o dell'ultimo cliccato): campo, «Aa» (maiuscole/minuscole),
  contatore «3 di 12», ↑ ↓, ✕. Si cerca mentre si scrive; Invio / ↓ = successiva, ⇧Invio / ↑ = precedente; Esc chiude e
  toglie le evidenziazioni. ⌘F con la barra già aperta riseleziona il testo del campo.
- **Terminale**: la scheda attiva, storico compreso (`@xterm/addon-search`, decorazioni e contatore dell'estensione).
- **Documenti**: nei file di testo resta la ricerca di Monaco (⌘F con il fuoco nell'editor non viene toccato). Anteprima
  `.md`: la barra comune, evidenziazione nella pagina.
- **Chat**: la conversazione aperta — messaggi dell'utente, risposte di Claude, domande/permessi e avvisi. Le righe
  corrispondenti si trovano sui dati (anche quelle non disegnate per la virtualizzazione); si scorre alla riga e lì si
  evidenziano le occorrenze nella pagina.

## Fuori

Ricerca in tutte le chat / tutti i documenti / tutti i terminali insieme; sostituisci; PDF, immagini, database, pagine del
browser interno; output degli strumenti e ragionamento nella chat.

## Approcci

1. **Barra comune + motore per riquadro** (scelto): una `FindBar` e un instradatore di ⌘F; ogni riquadro collega il suo motore.
2. Ricerca di sistema di WebKit (`window.find`): non vede le righe virtualizzate né il buffer di xterm (canvas). Scartato.
3. Barra diversa per ogni riquadro: comportamento e tasti incoerenti. Scartato.

## Come

- `src/lib/find/text.ts`: occorrenze in una stringa; intervalli DOM (`Range`) delle occorrenze dentro un nodo, anche a
  cavallo di più nodi di testo (grassetto, codice in linea).
- `src/lib/find/highlight.ts`: CSS Custom Highlight API (`CSS.highlights`, nomi `ca-find` e `ca-find-active`); senza API
  (test) non fa nulla.
- `src/lib/find/zones.ts`: azione `findZone` che registra un riquadro; ⌘F (finestra) → zona dell'elemento con il fuoco,
  altrimenti dell'ultimo `pointerdown`; dentro `.monaco-editor` non interviene.
- Chat: il conteggio viene dal testo dei dati; nella riga attiva l'occorrenza n-esima è presa dalla pagina (se la pagina ne
  mostra meno, per esempio l'indirizzo di un link, si usa l'ultima).

Scelte mie: niente espressioni regolari né parola intera (non richiesti); il limite di evidenziazioni di xterm resta quello
predefinito (1000).
