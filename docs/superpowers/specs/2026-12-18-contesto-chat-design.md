# Contesto delle chat nell'elenco e utilizzo nella colonna — design breve

Approvato il 2026-12-18 (scelta «B + 2» tra le proposte grafiche).

## Perché

Vedere a colpo d'occhio, dall'elenco, quanto contesto ha usato ogni conversazione; e togliere i limiti d'utilizzo dalla
riga del compositore, che è affollata.

## Comportamento

- **Schede delle chat (B, riempimento)**: lo sfondo della scheda si colora da sinistra fino alla percentuale di contesto
  usata; la percentuale è a destra del titolo, dello stesso colore. Verde sotto il 50%, giallo dal 50% all'80%, rosso
  dall'80%. Senza dato (`contextUsedPct` assente) la scheda resta com'è, senza numero.
- **Utilizzo (2, piede della colonna conversazioni)**: 5 ore e settimana con barra, percentuale e tempo al ripristino,
  più il chip della soglia della conversazione aperta, in fondo alla colonna, sempre visibili sotto l'elenco.
- **Compositore**: restano modalità, modello, thinking, Interrompi e Invia; via l'utilizzo, il chip della soglia e
  l'anello del contesto (il dato è sulla scheda).

## Approcci

Proposte mostrate: A striscia, B riempimento, C indicatore fuori dalla scheda; posizioni 1 barra del titolo, 2 piede
della colonna, 3 rail, 4 barra di stato. Scelte dall'utente: B e 2.

## Scelte mie

- Soglie 50/80 (prima l'anello diventava «caldo» all'85%).
- Il tempo al ripristino resta sulla riga di ciascuna finestra (ogni finestra ha il suo).
- Riempimento con tinte del tema a bassa opacità, perché il testo resti leggibile anche a schede quasi piene.
