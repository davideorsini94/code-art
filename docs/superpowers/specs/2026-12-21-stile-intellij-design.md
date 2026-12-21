# Stile IntelliJ, branch per repository e barra di stato — design breve

## Perché
Il menu di icone e il pannello a sinistra sono due schede arrotondate affiancate: i due bordi
corrono paralleli a pochi pixel e "si pestano", soprattutto con la colonna stretta. L'utente vuole
una cornice come IntelliJ (barra in alto, barra laterale di icone) e, aprendo una cartella con più
repository, vedere e scegliere il branch di ciascuno.

## Scelte dell'utente
- Tutto piatto: barra in alto, icone, pannello, chat ed editor attaccati, separati da linee sottili.
  Niente più schede arrotondate nella finestra principale.
- Barra di stato in fondo alla finestra, come IntelliJ.
- I limiti d'utilizzo restano in fondo alla colonna di sinistra (decisione precedente).

## Approcci considerati
- Cornice piatta con chat ed editor a schede: meno lavoro, ma due linguaggi visivi nella stessa finestra.
- Tutto piatto (scelto): un solo linguaggio, nessun bordo doppio da nessuna parte.

## Design
1. **Finestra piatta.** Le colonne perdono raggio, ombra, bordo e lo spazio di 10 px intorno; tra
   una colonna e l'altra c'è una sola linea da 1 px. La maniglia di ridimensionamento è quella linea,
   con un'area di presa invisibile più larga, e si illumina al passaggio. Menu, palette e popup
   restano fluttuanti come ora. La schermata di benvenuto non cambia.
2. **Barra laterale di icone (40 px).** Piatta, attaccata al bordo, con una linea a destra. Icone da
   18 px in quadrati da 30 px; quella attiva ha lo sfondo selezionato. Due gruppi separati da una
   lineetta: Esplora, Cerca, Git, Conversazioni | SSH, Database, Terminale, colonna Conversazione;
   Impostazioni in fondo.
3. **Intestazione del pannello.** Ogni vista della colonna di sinistra ha un'intestazione da 32 px
   con il titolo (Esplora, Cerca, Git, …) e una linea sotto. Le viste che hanno già un proprio titolo
   (SSH, Database, Impostazioni) non lo ripetono; i loro pulsanti restano.
4. **Barra in alto (38 px).**
   - Sinistra: spazio dei semafori; widget progetto = quadratino con le iniziali (colore ricavato
     dal nome) + nome + freccia. Il clic apre un menu: Rinomina progetto, Apri cartella… (⌘O),
     Clona da GitHub…. Il doppio clic per rinominare resta.
   - Widget branch = icona + etichetta + freccia. Nessun repository: non c'è. Un repository: il suo
     branch, e il clic apre il selettore attuale. Più repository: il branch, se è lo stesso in tutti,
     altrimenti "N repository"; il clic apre il menu dei repository (punto 5).
   - Destra: server SSH collegati, conversazioni attive, chip "in attesa", icona Cerca (⌘K) al posto
     della barra di ricerca larga.
5. **Menu dei repository.** Campo di ricerca in alto (filtra repository e branch). Una riga per
   repository, nello stesso ordine e con lo stesso nome del pannello Git: nome, branch attuale,
   commit da inviare/scaricare. Il clic su una riga apre sotto l'elenco dei suoi branch (locali,
   poi remoti; quello attuale con ✓; "Nuovo branch…" in fondo). Scegliere un branch fa il checkout
   solo in quel repository; il menu resta aperto e mostra il branch nuovo. Gli errori compaiono nel menu.
6. **Barra di stato (24 px)** in fondo alla finestra, con una linea sopra.
   - Sinistra: percorso del file aperto (repository › cartelle › file).
   - Destra: riga:colonna del cursore quando l'editor di testo è attivo; branch del repository del
     file aperto (il clic apre il widget branch).

## Fuori
- Checkout dello stesso branch in tutti i repository insieme.
- Tema chiaro, icone di IntelliJ, configurazioni di esecuzione.
- Codifica del file nella barra di stato (Code Art non la tiene).

## Lasciato a chi costruisce
- Se il menu dei repository riusa il selettore di branch esistente o un elenco nuovo.
- Colori esatti del quadratino del progetto (dalla tavolozza del tema).
