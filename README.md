# Dispensabile

App personale per dispensa, pasti, spesa, acqua e peso. Nell'interfaccia si chiama **Spesa**.
Include dispensa, ricette, diario, colazione automatica, lista della spesa, acqua, peso, target e menu.

Questo repo contiene il server (Fastify + SQLite) e le API. La nuova interfaccia per web e telefono è un progetto Flutter separato (`dispensabile-app`); il frontend React in `web/` resta come versione precedente.

## Avvio in locale

```bash
npm run install:all
npm run build          # compila il frontend
npm start              # server su http://127.0.0.1:3000
```

Sviluppo con ricarica automatica, due terminali:

```bash
npm run dev:server     # API su :3000
npm run dev:web        # UI su http://127.0.0.1:5173
```

## Giro di prova

```bash
npm test               # 56 prove su un database temporaneo, poi lo cancella
```

Il file è `test/giro.mjs`. Avvia da solo un server su una porta libera. Non tocca `data/`.
Per provare un server già acceso: `BASE=http://127.0.0.1:3000 npm test` (scrive sul database vero).

## Avvio sul Raspberry

```bash
docker compose up -d --build
```

Il database vive in `./data/spesa.db`. Fai un backup copiando quella cartella.

### Interfaccia nuova (Flutter)

La UI nuova è nel progetto Flutter `dispensabile-app` (fuori da questo repo). Per usarla sul Raspberry:

1. Sul PC: `flutter build web` dentro `dispensabile-app`.
2. Copia il contenuto di `build/web` nella cartella `flutter-web` accanto a `docker-compose.yml`.
3. `docker compose up -d --build`.

Il server usa `flutter-web` se contiene `index.html`. Se la cartella manca, usa la vecchia UI React compilata da `web/`.

### Menu e tag dei pasti

Ogni alimento ha dei tag: `colazione`, `pranzo`, `cena`, `spuntino`. Senza tag vale per ogni pasto.
Il menu generato (dalla pagina **Menu del giorno**) usa solo prodotti, mai ricette, e per ogni pasto sceglie alimenti con il tag giusto: la colazione non prende la pasta, il pranzo non prende i biscotti.
I tag si propongono da soli dal nome del prodotto e si cambiano dalla dispensa, sotto **Va bene per**.

## Dominio e tunnel: solo API da fuori

Il sito resta in rete locale. Da fuori esponi solo le API, così l'app Android funziona anche in mobilità.

1. Metti il dominio su Cloudflare (nameserver Cloudflare).
2. Crea un tunnel e aggiungi un solo public hostname:
   - hostname: `api.greenbottle.online`
   - path: `^/api/.*`
   - service: `http://app:3000` con Docker, oppure `http://localhost:3000`
3. Nell'app, Impostazioni → Indirizzo del server: `https://api.greenbottle.online`.

Il server rifiuta con 404 ogni richiesta non `/api` che arriva da Cloudflare (header `cf-ray`), anche se la regola del tunnel è sbagliata.

Sicurezza: tutte le API vogliono un access token, tranne `/api/auth/*` e `/api/health`. Dopo 10 password sbagliate in 15 minuti il blocco aspetta. Non esporre la UI: da fuori serve solo l'app. Le rotte `/api/admin` rispondono 404 se arrivano dal tunnel.

## Accesso da fuori con Cloudflare Tunnel

1. Entra in Cloudflare Zero Trust, sezione **Networks > Tunnels**, e crea un tunnel.
2. Copia il token che ti mostra.
3. Copia `.env.example` in `.env` e incolla il token dopo `TUNNEL_TOKEN=`.
4. Nel tunnel aggiungi una **Public Hostname**: il tuo sottodominio, servizio `http://app:3000`.
5. Avvia tutto: `docker compose up -d --build`.
6. Al primo avvio apri il sito in rete locale, entra in **Amministrazione** e crea l'amministratore. Da lì crei l'utente che usa l'app.

Il tunnel dà l'indirizzo HTTPS. Le notifiche push funzionano solo su HTTPS.

## Accesso con utente e password

Ci sono due account: l'amministratore e l'utente dell'app. L'amministratore si crea dal sito in rete locale, nella pagina **Amministrazione**. Poi crea l'utente.

- La password non si salva in chiaro: resta solo l'impronta `scrypt` nel database.
- L'access token dura 15 minuti. Il refresh token dura 30 giorni e cambia a ogni rinnovo.
- Dieci tentativi sbagliati in 15 minuti bloccano l'accesso per tutti. Il conteggio sta nel database, quindi un riavvio non lo azzera.
- In **Impostazioni > Sicurezza** c'è **Blocca ora**, per chiudere la sessione su quel dispositivo.
- L'amministratore vede le sessioni aperte e le può chiudere. Può anche cambiare password, disattivare o cancellare un utente.
- Il vecchio `data/pin.json` non serve più: puoi cancellarlo.

## Sicurezza

Cosa è gia a posto:

- **Password**: si salva solo l'impronta (`scrypt`) nel database. Dieci prove sbagliate in 15 minuti bloccano il login per tutti, e il conteggio resta nel database.
- **Gettoni**: access token di 15 minuti e refresh token di 30 giorni, casuali e salvati nel database. Il refresh cambia a ogni rinnovo. Una password nuova chiude tutte le sessioni di quell'utente.
- **Amministrazione**: le rotte `/api/admin` vogliono il ruolo amministratore e rispondono 404 se la richiesta arriva da Cloudflare.
- **SQL injection**: tutte le query usano i segnaposto `?`. I pochi testi costruiti a mano (`VACUUM INTO` per il backup, `PRAGMA table_info` per le migrazioni) ricevono solo percorsi e nomi interni, mai dati tuoi.
- **Percorsi dei file**: giorno e pasto della foto sono controllati con una regola fissa, e il nome del file da aprire viene letto dal database. Niente `../`.
- **Dati dal browser**: React scrive il testo in modo sicuro, non c'è `innerHTML`. Le foto accettate sono solo JPEG, PNG o WEBP fino a 4 MB.
- **Header di base**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` chiusa.
- **Dipendenze**: `npm audit` dà 0 problemi su server e web.

Limiti che restano:

- Il primo amministratore può crearlo chiunque arrivi per primo al sito. Fallo subito dopo l'installazione.
- Su una rete senza HTTPS la password viaggia in chiaro. Usa il tunnel.
- Chi ha i file del Raspberry può leggere l'impronta e provare a indovinare la password con calma. Tieni il disco protetto.
- L'app salva i gettoni nelle preferenze del telefono, non in un archivio cifrato.
- Le foto del piatto restano nella cache del browser di quel telefono.

## Notifiche

Le notifiche si attivano da **Diario > Peso e target > Avvisi**.

- Riepilogo alle 8: scadenze entro 3 giorni e alimenti sotto la soglia.
- Promemoria acqua alle 15, se sei sotto il 60% dell'obiettivo.
- Su iPhone servono iOS 16.4 o più e l'app aggiunta alla schermata Home.
- Le chiavi per il push si creano da sole al primo avvio e restano nel database.

## Cosa c'è dentro

- `server/` — Fastify + SQLite (`node:sqlite`, incluso in Node 24)
- `web/` — React + TypeScript + Vite, PWA installabile
- `data/` — database (creato al primo avvio, non va in git)
- `PIANO.md` — decisioni, modello dati e fasi

Al primo avvio il database si popola con 34 alimenti di base (valori per 100 g, tabelle CREA).
Il barcode si cerca su Open Food Facts; se il prodotto non c'è, i valori si inseriscono a mano.

## Come funziona

- **Dispensa**: registri l'acquisto in grammi, con la scadenza. Il consumo scala prima i lotti che scadono prima.
- **Ricette**: ingredienti in grammi e resa del piatto finito. I valori si calcolano dagli ingredienti.
- **Diario**: aggiungi alimenti o porzioni di ricetta a colazione, pranzo, cena e spuntino. Vedi i totali del giorno.
- **Colazione automatica**: un elenco di alimenti che si aggiunge da solo ogni mattina. Se togli una voce, la dispensa torna come prima.
- **Spesa**: la lista si riempie da sola con gli alimenti sotto la soglia minima e con quelli che scadono entro 3 giorni. Puoi anche scrivere voci a mano. La spunta registra l'acquisto e la dispensa sale.
- **Acqua**: obiettivo giornaliero, segno rapido con bicchiere o bottiglia, annulla l'ultima.
- **Peso**: una pesata al giorno, grafico degli ultimi 30 giorni, media di 7 giorni.
- **Target**: calorie e macro calcolati da peso, altezza, età e attività, oppure inseriti a mano. Il diario mostra quanto manca.
- **Menu**: proposte per pranzo e cena entro il 10% del target, con le tue ricette o una combinazione di alimenti, e al massimo 2 ripetizioni in 7 giorni. Un tocco le aggiunge al diario.
- **Micro-nutrienti**: calcio, ferro, magnesio, potassio, zinco e vitamina C, quando il dato esiste. Li vedi nella scheda alimento, nella ricetta e nei totali del diario.
- **Grammi o pezzi**: se un alimento ha il peso del pezzo, puoi scrivere la quantità in pezzi. La dispensa converte in grammi e il diario mostra anche i pezzi.
- **Valori dalla foto**: una foto della tabella nutrizionale riempie calorie e macro. Funziona senza servizi esterni, ma serve la rete la prima volta per scaricare il lettore di testo.
- **Offline**: il service worker salva l'app e le ultime letture. Senza rete puoi guardare i dati; per salvare serve la rete.
