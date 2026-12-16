# Operazioni sull'albero dei file — design e piano

Data: 2026-12-16. Richiesta: «sui file della cartella aperta le normali operazioni di un IDE o di un file explorer:
copia, taglia, incolla, revert sul file selezionato ecc.». Design approvato dall'utente.

## Comportamento

- **Menu** (tasto destro): Apri, Vedi modifiche, Nuovo file, Nuova cartella, Taglia ⌘X, Copia ⌘C, Incolla ⌘V,
  Duplica ⌘D, Copia percorso ⌥⌘C, Copia percorso relativo ⇧⌥⌘C, Annulla modifiche (Git)…, Rinomina F2, Sposta nel
  Cestino ⌘⌫, Mostra nel Finder, Apri terminale qui. Le scorciatoie valgono solo con il fuoco nell'albero.
- **Selezione multipla**: ⌘-clic, ⇧-clic, frecce (⇧ estende). Taglia, copia, duplica, Cestino, revert e trascinamento
  agiscono su tutta la selezione; una cartella selezionata assorbe ciò che contiene.
- **Appunti del Finder** nei due sensi. Dopo «Taglia» i file sono sbiaditi finché gli appunti non cambiano.
- **Mai sovrascrivere**: «nome copia.ts», «nome copia 2.ts». Lo spostamento con le schede aperte le fa seguire.
- **Annulla modifiche**: i file tornano come nell'ultimo commit (anche se in stage), con conferma nativa; quelli nuovi
  vanno nel Cestino. Mai file ignorati né in conflitto.
- **Cartelle non fidate**: solo copia, percorsi, Finder. La cartella del progetto non si taglia, duplica, rinomina né
  va nel Cestino.

## Approcci

1. **Estendere l'albero attuale e aggiungere i comandi mancanti** — scelto.
2. Libreria per l'albero — scartata: andrebbero rifatti trascinamento verso chat e SSH e controlli di sicurezza.
3. Appunti solo interni — scartato: niente scambio con il Finder.

## Sicurezza

La pagina non passa mai percorsi esterni: `fs_paste` riceve solo la cartella di arrivo, le sorgenti le legge il core
dagli appunti. Il «taglia» vive nel core con il `changeCount` degli appunti: se cambiano, si copia. I comandi agiscono
sulla voce dell'albero, non sulla destinazione di un link simbolico.

## Piano (TDD, ramo `albero-file`)

1. `src-tauri/src/fs_ops.rs`: nomi liberi, copia ricorsiva, spostamento, appunti (`FileClipboard`), comandi
   `fs_clipboard_write`, `fs_clipboard_state`, `fs_paste`, `fs_duplicate`, `fs_reveal`.
2. `git::write::revert` + `git_revert`: HEAD per i file nel commit, Cestino per i nuovi.
3. `src/lib/filetree.ts`: righe visibili, intervallo, selezione senza discendenti, voci Git sotto una selezione.
4. `FileTree.svelte`: selezione, tastiera, menu, trascinamento multiplo.
5. `docs/sicurezza.md`, verifiche, revisione indipendente, build, merge in `develop`.

## Fuori

⌘Z di uno spostamento, confronto tra due file, cronologia Git di un file.
