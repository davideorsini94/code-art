# Artifact della conversazione — design breve

Data: 2026-12-04. Richiesta dell'utente: «mostrare la lista di artifact della scheda così da poterli aprire in modo
rapido». Scelta dell'utente: **solo gli artifact pubblicati su claude.ai** (non i file del progetto).

## Comportamento

- Nell'intestazione della conversazione, un pulsante «Artifact · N», visibile solo con almeno un artifact.
- Il clic apre un elenco: un artifact per riga, senza doppioni, il più recente in alto; titolo (o «Artifact» +
  inizio dell'id) e id abbreviato.
- Clic su una riga: apre l'artifact nel browser interno; se una scheda del browser lo mostra già, va in primo piano
  quella. ⌘-clic: browser di sistema (come i link della chat).
- Funziona anche sulle conversazioni rilette dal file (la storia contiene gli stessi elementi).

## Da dove vengono (verificato su sessioni reali)

- Risultati degli strumenti di pubblicazione: «Created a new Artifact at https://claude.ai/artifact/<id> …» e
  «Updated the Artifact at https://claude.ai/artifact/<id> …»; titolo dall'input `title` dello strumento.
- Link `https://claude.ai/artifact/<id>` nel testo di Claude; titolo dal testo del link markdown `[Titolo](url)`.
- **Esclusi:** gli altri link nei risultati degli strumenti (es. `type_url` dei tipi di artifact: modelli, non tuoi).

## Approcci

1. **Solo interfaccia, dagli elementi già caricati della chat** — scelto: nessun comando nuovo, si aggiorna da solo
   mentre Claude lavora.
2. Indice nel core (database) — scartato: duplica la storia e serve solo a questa vista.
