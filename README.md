# Dispensabile

App personale per dispensa, pasti, spesa, acqua e peso. Nell'interfaccia si chiama **Spesa**.
Include dispensa, ricette, diario, colazione automatica, lista della spesa, acqua, peso, target e menu.

Questo repo contiene il server (Fastify + SQLite) e le API. La nuova interfaccia per web e telefono Ã¨ un progetto Flutter separato (`dispensabile-app`); il frontend React in `web/` resta come versione precedente.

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
npm test               # 122 prove su un database temporaneo, poi lo cancella
```

Il file Ã¨ `test/giro.mjs`. Avvia da solo un server su una porta libera. Non tocca `data/`.
Per provare un server giÃ  acceso: `BASE=http://127.0.0.1:3000 npm test` (scrive sul database vero).

## Primo accesso

1. Apri l'app dal computer del server: `http://127.0.0.1:3000`.
2. Crea il primo account: diventa amministratore.
3. Da **Profilo** crea gli altri utenti, se servono.

Il setup Ã¨ consentito solo in rete locale. Se vuoi crearlo da un'altra rete, imposta
`SETUP_TOKEN` in `.env` e inserisci lo stesso valore nel campo `setupToken` della richiesta.
Una installazione senza utenti non puÃ² essere configurata tramite Cloudflare (`cf-ray` presente: 404).

Ogni utente vede e modifica solo i propri dati (dispensa, diario, foto, menu, spesa, budget,
acqua, peso, target, notifiche). L'amministratore gestisce gli utenti, ma non legge i dati degli altri.

## Avvio sul Raspberry

```bash
sudo chown -R 1000:1000 data
docker compose up -d --build
```

Il database vive in `./data/spesa.db`. Fai un backup copiando quella cartella a server fermo,
oppure usa **Backup** dall'amministrazione in rete locale.

### Interfaccia nuova (Flutter)

La UI nuova Ã¨ nel progetto Flutter `dispensabile-app` (fuori da questo repo). Per usarla sul Raspberry:

1. Sul PC: `flutter build web` dentro `dispensabile-app`.
2. Copia il contenuto di `build/web` nella cartella `flutter-web` accanto a `docker-compose.yml`.
3. `docker compose up -d --build`.

Il server usa `flutter-web` se contiene `index.html`. Se la cartella manca, usa la vecchia UI React compilata da `web/`.

## Dominio e tunnel: solo API da fuori

Il sito resta in rete locale. Da fuori esponi solo le API, cosÃ¬ l'app Android funziona anche in mobilitÃ .

1. Metti il dominio su Cloudflare (nameserver Cloudflare).
2. Crea un tunnel e aggiungi un solo public hostname:
   - hostname: `api.greenbottle.online`
   - path: `^/api/.*`
   - service: `http://app:3000` (nome del servizio Docker)
3. Nell'app, Impostazioni â†’ Indirizzo del server: `https://api.greenbottle.online`.

La porta `3000` Ã¨ pubblicata solo su `127.0.0.1` del server, quindi non Ã¨ raggiungibile dalla LAN.
Non usare `network_mode: host` e non fare port-forward del router. Consigliato: Cloudflare Access
sulle Public Hostname, cosÃ¬ serve anche l'autenticazione dell'edge.

## Accesso da fuori con Cloudflare Tunnel

1. Entra in Cloudflare Zero Trust, sezione **Networks > Tunnels**, e crea un tunnel.
2. Copia il token che ti mostra.
3. Copia `.env.example` in `.env` e incolla il token dopo `TUNNEL_TOKEN=`.
4. Nel tunnel aggiungi una **Public Hostname**: il tuo sottodominio, servizio `http://app:3000`.
5. Avvia tutto: `docker compose up -d --build`.
6. Al primo avvio crea l'amministratore da `http://127.0.0.1:3000` sul server.

Il tunnel dÃ  l'indirizzo HTTPS. Le notifiche push funzionano solo su HTTPS.

## Accesso con utente e password

- La password non si salva in chiaro: resta solo l'impronta `scrypt` nel database.
- L'access token dura 15 minuti. Il refresh token dura 30 giorni e cambia a ogni rinnovo.
- Nel database i gettoni sono salvati solo come SHA-256. L'elenco sessioni mostra un ID, mai il token in chiaro.
- Dieci tentativi sbagliati in 15 minuti bloccano quella coppia indirizzo + nome utente, non tutti gli account.
- Una password nuova chiude tutte le sessioni di quell'utente.
- Da **Profilo > Accesso > Esci** la sessione viene chiusa e la coda/cache del browser viene svuotata.
- L'amministratore vede le sessioni aperte e puÃ² chiuderle. Non puÃ² disattivare o cancellare l'ultimo amministratore attivo.
- Il vecchio `data/pin.json` non serve piÃ¹: puoi cancellarlo.

## Sicurezza

Cosa Ã¨ a posto:

- **Setup**: atomico, solo locale oppure con `SETUP_TOKEN`; bloccato se arriva dal tunnel.
- **Amministrazione**: le rotte `/api/admin` controllano il ruolo in un plugin Fastify dedicato, sul percorso canonico. Non dipendono da `cf-ray`.
- **Backup**: solo amministratore e solo rete locale; file temporaneo creato con `mkdtemp` e cancellato sempre.
- **Dati per utente**: `owner_id` su tutte le tabelle e filtro su ogni query. Due utenti non vedono i dati l'altro.
- **Gettoni**: salvataggio solo dell'hash SHA-256, revoca per hash/ID, nessun refresh token restituito dagli elenchi.
- **Password**: `scrypt` asincrono, massimo 128 caratteri, hash finto per utenti inesistenti (niente enumerazione).
- **Limiti**: rate limit per rotta/indirizzo/utente su login, setup, backup, Open Food Facts, foto, menu e push.
- **Foto**: controllo dei magic byte JPEG/PNG/WEBP, tipo corretto anche per WEBP, file per utente, pulizia se il database fallisce.
- **Push**: endpoint HTTPS limitato ai servizi noti, iscrizioni separate per utente, test solo amministratore.
- **Header**: CSP, HSTS, `Cache-Control: no-store` sulle API, COOP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- **Errori**: i 500 restituiscono un messaggio generico; il dettaglio resta nei log.
- **Client web**: i gettoni restano in memoria, le API non passano dalla cache del service worker, la coda Ã¨ in `sessionStorage` e si svuota all'uscita. Senza server l'app non si apre.
- **Container**: utente non root, `read_only`, `cap_drop: ALL`, `no-new-privileges`, limiti di memoria/PID, `npm ci`.
- **Dipendenze**: `npm audit` dÃ  0 problemi su server e web.

Limiti che restano:

- Il traffico locale senza HTTPS viaggia in chiaro: usa il tunnel o Cloudflare Access per l'accesso remoto.
- Disco e backup non sono cifrati: chi ha i file del Raspberry puÃ² provare a indovinare le password con calma.
- Le immagini Docker e le Action GitHub non sono ancora fissate a un digest SHA.
- Il client Flutter Ã¨ in un altro repo: la verifica di storage sicuro dei gettoni e blocco biometrico Ã¨ ancora da fare.
- Il frontend React non offre un'offerta offline completa: senza rete non si aprono i dati e le foto non finiscono in coda.

## Notifiche

Le notifiche si attivano da **Diario > Peso e target > Avvisi**.

- Riepilogo alle 8: scadenze entro 3 giorni e alimenti sotto la soglia.
- Promemoria acqua alle 15, se sei sotto il 60% dell'obiettivo.
- Su iPhone servono iOS 16.4 o piÃ¹ e l'app aggiunta alla schermata Home.
- Le chiavi per il push si creano da sole al primo avvio e restano nel database.
- Il test delle notifiche Ã¨ disponibile solo all'amministratore.

## Cosa c'Ã¨ dentro

- `server/` â€” Fastify + SQLite (`node:sqlite`, incluso in Node 24)
- `web/` â€” React + TypeScript + Vite, PWA installabile
- `data/` â€” database (creato al primo avvio, non va in git)
- `PIANO.md` â€” decisioni, modello dati e fasi

Al primo avvio ogni utente riceve 34 alimenti di base (valori per 100 g, tabelle CREA).
Il barcode si cerca su Open Food Facts; se il prodotto non c'Ã¨, i valori si inseriscono a mano.

## Come funziona

- **Dispensa**: registri l'acquisto in grammi, con la scadenza. Il consumo scala prima i lotti che scadono prima.
- **Ricette**: ingredienti in grammi e resa del piatto finito. I valori si calcolano dagli ingredienti.
- **Diario**: aggiungi alimenti o porzioni di ricetta a colazione, pranzo, cena e spuntino. Vedi i totali del giorno.
- **Colazione automatica**: un elenco di alimenti che si aggiunge da solo ogni mattina. Se togli una voce, la dispensa torna come prima.
- **Spesa**: la lista si riempie da sola con gli alimenti sotto la soglia minima e con quelli che scadono entro 3 giorni. Puoi anche scrivere voci a mano. La spunta registra l'acquisto e la dispensa sale.
- **Acqua**: obiettivo giornaliero, segno rapido con bicchiere o bottiglia, annulla l'ultima.
- **Peso**: una pesata al giorno, grafico degli ultimi 30 giorni, media di 7 giorni.
- **Target**: calorie e macro calcolati da peso, altezza, etÃ  e attivitÃ , oppure inseriti a mano. Il diario mostra quanto manca.
- **Menu**: proposte per pranzo e cena entro il 10% del target, con le tue ricette o una combinazione di alimenti, e al massimo 2 ripetizioni in 7 giorni. Un tocco le aggiunge al diario.
- **Micro-nutrienti**: calcio, ferro, magnesio, potassio, zinco e vitamina C, quando il dato esiste. Li vedi nella scheda alimento, nella ricetta e nei totali del diario.
- **Grammi o pezzi**: se un alimento ha il peso del pezzo, puoi scrivere la quantitÃ  in pezzi. La dispensa converte in grammi e il diario mostra anche i pezzi.
- **Valori dalla foto**: una foto della tabella nutrizionale riempie calorie e macro. Funziona senza servizi esterni, ma serve la rete la prima volta per scaricare il lettore di testo.
- **Offline**: il service worker salva solo l'interfaccia. I dati delle API non vengono messi in cache.
