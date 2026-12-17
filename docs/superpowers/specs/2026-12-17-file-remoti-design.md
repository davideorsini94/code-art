# Operazioni sui file del server SSH — design breve

Approvato il 2026-12-17 (con la copia tra server diversi).

## Perché

Sfogliando un server dopo il collegamento SSH si vogliono le stesse operazioni dell'albero del progetto: copia, taglia,
incolla, duplica, selezione multipla, tasti.

## Comportamento

- **Selezione multipla** nell'albero del server: ⌘clic aggiunge/toglie, ⇧clic estende (come nell'albero del progetto).
- **Copia / Taglia** (⌘C / ⌘X): gli elementi del server vanno negli «appunti remoti» del core; negli appunti di sistema
  finiscono i loro percorsi come testo (così una copia fatta dopo, nel Finder o altrove, ha la precedenza: vale l'ultima).
  Gli elementi tagliati sono sbiaditi finché non si incollano.
- **Incolla** (⌘V) in una cartella del server:
  - dallo stesso server: copia (`cp -R`, i link restano link) o spostamento (`mv`) fatti sul server;
  - da un altro server: trasferimento passando dal Mac (scarica in una cartella temporanea privata, poi carica);
  - file del progetto o del Finder negli appunti di sistema: caricamento.
- **Incolla nell'albero del progetto** di elementi copiati dal server: scaricamento in quella cartella.
- **Mai sovrascrivere**: un nome già preso diventa «nome copia», «nome copia 2»… (stessa regola dell'albero locale),
  anche nei trasferimenti avviati da «Incolla».
- **Taglia + Incolla altrove** (altro server, Mac, o dal Mac al server) = spostamento: l'originale si toglie solo se il
  trasferimento è finito senza errori né annullamenti. Sul server si cancella (non c'è Cestino), sul Mac va nel Cestino.
- **Duplica** (⌘D): copia accanto all'originale. **Copia percorso** (⌥⌘C). **Rinomina** (F2).
- **Elimina** (⌘⌫) anche di più elementi, con una sola conferma nativa.
- I trasferimenti compaiono nell'elenco dei trasferimenti esistente, con avanzamento e annullamento.

## Fuori

«Annulla modifiche» Git sul server; Cestino sul server; trascinare tra due server.

## Approcci

1. **Appunti remoti nel core + operazioni sul server** (scelto): copie e spostamenti sullo stesso server sono comandi
   sul server (veloci, niente byte che passano dal Mac); il resto riusa i trasferimenti esistenti.
2. Tutto come trasferimento dal Mac: anche una copia sullo stesso server scaricherebbe e ricaricherebbe tutto. Scartato.
3. Appunti remoti nella pagina: la priorità rispetto agli appunti di sistema (l'ultima copia vince) si decide meglio nel
   core, che conosce il `changeCount`. Scartato.

## Sicurezza

- Script costanti, percorsi solo come argomenti (come gli script esistenti), su una riga e senza `!`.
- Il caricamento dagli appunti di sistema legge i file nel core (la pagina non passa percorsi locali); la pagina può
  solo chiedere di incollare ciò che l'utente ha copiato. Riportato in `docs/sicurezza.md`.
- Cancellazione dell'originale dopo uno spostamento senza conferma, come lo spostamento locale; mai `/` né la home.

## Scelte mie

- Gli appunti remoti valgono nella finestra (progetto) in cui sono stati copiati.
- Spostamento sullo stesso server nella stessa cartella = niente da fare.
- Nomi liberi cercati fino a «copia 50»; oltre, errore.
- Cartella temporanea del passaggio tra server nella cartella dati dell'app, privata (0700), tolta alla fine.
