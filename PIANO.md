# Spesa-App — piano

App personale per gestire dispensa, pasti, spesa, acqua e peso.

## Decisioni

| Tema | Scelta |
|---|---|
| Interfaccia | PWA installabile (iPhone e Android), stessa UI su computer |
| Dati | Un solo posto: SQLite sul Raspberry, un solo utente |
| Server | Docker Compose sul Raspberry (app + cloudflared) |
| Accesso da fuori | Cloudflare Tunnel con dominio HTTPS |
| Notifiche | Web Push (VAPID) dal server, attive anche a app chiusa |
| Dispensa | Grammi, con "grammi per pezzo" per uova, banane e simili |
| Soglia minima | Una per alimento, non per lotto: sotto la soglia l'alimento va in lista della spesa |
| Pasti | Alimento, ricetta (ingredienti + resa) e pasto composto |
| Pasti ricorrenti | Template giornaliero che si aggiunge da solo |
| Menu | Propone pranzo e cena; colazione e spuntini sono tuoi |
| Target | Calcolati da peso, altezza, età, attività — oppure inseriti a mano |

## Stack

- Backend: Node 24, Fastify, SQLite (`node:sqlite`, incluso in Node), `node-cron`, `web-push`
- Frontend: React + TypeScript + Vite, `vite-plugin-pwa`
- Barcode: `BarcodeDetector` (Android/Chrome) con fallback `@zxing/browser`; lookup su Open Food Facts
- Dati nutrizionali: tabella interna per alimenti sfusi (per 100 g) + Open Food Facts per i confezionati + inserimento manuale
- Auth: un solo utente, sessione con cookie firmato; Cloudflare Access davanti al tunnel

## Modello dati

- `foods` — nome, marca, barcode, valori per 100 g (kcal, proteine, carboidrati, zuccheri, grassi, saturi, fibre, sale), micronutrienti in JSON, grammi per pezzo, fonte del dato
- `stock_lots` — food, grammi residui, data acquisto, scadenza (la soglia sta in `foods.min_stock`)
- `recipes` + `recipe_items` — resa in grammi, ingredienti (alimenti o altre ricette)
- `meal_templates` + `meal_template_items` — nome, ora, giorni attivi, righe con grammi
- `diary_entries` — data, pasto, alimento o ricetta, grammi, grammi presi davvero, grammi mancanti, lotti toccati (per annullare)
- `shopping_items` — alimento e motivo (soglia o scadenza); la voce si crea e si toglie da sola
- `water_logs`, `weight_logs`, `settings`

## Regole di comportamento

1. Registro acquisto: barcode o manuale, grammi, scadenza. La dispensa sale.
2. Peso la porzione e creo il pasto: la dispensa scende. Se il pasto usa una ricetta, scendono i suoi ingredienti in proporzione.
3. La colazione si aggiunge da sola ogni mattina. Se la elimino, la dispensa torna come prima.
4. Quando un alimento scende sotto la soglia, entra nella lista della spesa. L'avviso arriva il giorno prima della fine stimata.
5. Scadenza: avviso 3 giorni prima e il giorno stesso.
6. Acqua: obiettivo giornaliero, promemoria a intervalli, segno rapido bicchiere/bottiglia.
7. Peso: un valore al giorno, grafico e media settimanale.
8. Micro-nutrienti: mostro solo quelli che il dato di partenza contiene. Non invento valori.

## Fasi

1. Scheletro: Docker, DB, dispensa, alimenti con barcode e inserimento manuale
2. Ricette, pasti composti, colazione automatica, diario che scala la dispensa
3. Lista della spesa da soglie e scadenze
4. Acqua, peso, target e totali macro/micro
5. Menu pranzo e cena
6. Push e cron dietro Cloudflare Tunnel

## Stato

Fase 1 fatta: dispensa, alimenti con barcode e manuale, peso, scadenza, consumo, soglia minima.
34 alimenti di base caricati al primo avvio.

Fase 2 fatta: ricette con ingredienti e resa, pasti composti (alimento o ricetta), diario con totali
di calorie e macro, colazione automatica che si aggiunge una volta al giorno.
Annullare una voce del diario rimette in dispensa i grammi presi.

Fase 3 fatta: lista della spesa che si riempie da sola con gli alimenti sotto la soglia minima
e con quelli che scadono entro 3 giorni. Puoi anche scrivere voci a mano.
La spunta registra l'acquisto e la dispensa sale.

Fase 4 fatta: acqua con obiettivo e segno rapido, peso con grafico e media di 7 giorni,
target di calorie e macro calcolato oppure a mano. Il target si vede nel diario.

Fase 5 fatta: menu per pranzo e cena, con proposte entro il 10% del target,
limite di 2 ripetizioni in 7 giorni e aggiunta al diario con un tocco.

Fase 6 fatta: notifiche Web Push con riepilogo del mattino e promemoria acqua,
service worker per riceverle a app chiusa, servizio cloudflared nel compose.

Build, API e schermate verificate in locale. Docker non ancora provato: il daemon era spento.
Fotocamera e PWA su telefono da provare a mano.

### Semplificazioni della fase 2

- Creare una ricetta non tocca la dispensa. La dispensa scende quando mangi una porzione: si scalano gli ingredienti in proporzione alla resa.
- Annullare un pasto rimette i grammi in un lotto nuovo, senza scadenza: la data del lotto originale non si conserva.
- La colazione automatica parte alla prima apertura dell'app nel giorno. Se la spegni, le voci già aggiunte restano.
- Una ricetta può contenere un'altra ricetta, ma non se stessa.

### Semplificazioni della fase 3

- Le voci scritte a mano non hanno quantità né scadenza: la spunta le toglie dalla lista.
- Le voci automatiche escono da sole quando la condizione sparisce. Se compri poco e la scorta resta bassa, la voce resta.
- La soglia di scadenza per la lista è 3 giorni, come l'avviso in dispensa.

### Semplificazioni della fase 4

- Il promemoria dell'acqua arriva con le notifiche, in fase 6.
- Il target calcolato usa la formula di Mifflin-St Jeor: peso, altezza, età, sesso e attività.
  Proteine 1,6 g per kg, grassi 25% delle calorie, carboidrati il resto.
- Il calcolo usa l'ultima pesata. Se manca, usa il peso del profilo.
- La media è sugli ultimi 7 giorni con una pesata, confrontata con i 7 giorni prima.

### Semplificazioni della fase 5

- Il menu propone anche le tue ricette: una porzione tagliata sul target del pasto. Metà delle volte sceglie una ricetta, se ce n'è una adatta.
- Senza ricette adatte, un piatto è una coppia proteina + carboidrato, più verdura e un grasso.
- Le categorie si ricavano dalle macro: grassi (≥ 50 g), proteine (≥ 25% delle calorie), carboidrati (≥ 40 g), verdure (≤ 60 kcal).
- Pranzo è il 35% del target, cena il 30%. Colazione e spuntini restano tuoi.
- La stessa coppia proteina + carboidrato, o la stessa ricetta, esce al massimo 2 volte in 7 giorni.
- Il menu non entra nella lista della spesa: la lista segue ancora solo soglie e scadenze.

### Semplificazioni della fase 6

- Due avvisi al giorno: riepilogo alle 8 e acqua alle 15. Non ci sono orari scelti dall'utente.
- Il controllo gira ogni 15 minuti nel server. Se il server è spento, l'avviso salta.
- L'accesso è protetto da Cloudflare Access, non da un PIN dentro l'app.
- Il tunnel si configura a mano nella dashboard Cloudflare: serve il token nel file `.env`.

## Dopo le fasi

- **Micro-nutrienti**: visibili nella scheda alimento, nella ricetta (calcolati dagli ingredienti) e nei totali del diario. Compaiono solo se il dato di partenza li ha.
- **Uso offline**: il service worker salva l'app e le ultime letture. Senza rete l'app si apre e mostra i dati, ma i salvataggi falliscono con un messaggio. La lista dei file da salvare si aggiorna da sola a ogni build.

## Punti aperti

- Accesso: il tunnel espone l'app a internet, quindi serve Cloudflare Access o un PIN. Da confermare.
- Il menu non mette gli ingredienti nella lista della spesa.
- Le modifiche fatte offline non vengono messe in coda: servono ancora le rete per salvare.
