// Giro di prova completo dell'app.
// Avvia un server su un database temporaneo, prova tutte le API, poi pulisce.
// Uso: node test/giro.mjs      (oppure: npm test)
// Con un server già acceso: BASE=http://127.0.0.1:3000 node test/giro.mjs
// Attenzione: con BASE il test scrive davvero sul quel database.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const esiti = [];
let server = null;
let dataDir = null;
let base = process.env.BASE ?? '';
let token = '';
let refresh = '';

function check(nome, condizione, dettaglio = '') {
  esiti.push({ nome, ok: Boolean(condizione), dettaglio });
  console.log(`${condizione ? 'OK  ' : 'FAIL'} ${nome}${dettaglio ? ` — ${dettaglio}` : ''}`);
}

function headersFor(init) {
  const headers = init?.body ? { 'Content-Type': 'application/json' } : {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return { ...headers, ...(init?.headers ?? {}) };
}

async function call(path, init) {
  const response = await fetch(base + path, { ...init, headers: headersFor(init) });
  const text = await response.text();

  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const error = new Error(`${path} ${response.status} ${text.slice(0, 120)}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const post = (path, payload = {}) => call(path, { method: 'POST', body: JSON.stringify(payload) });
const patch = (path, payload = {}) => call(path, { method: 'PATCH', body: JSON.stringify(payload) });
const del = (path) => call(path, { method: 'DELETE' });

// Controlla che la risposta abbia lo stato atteso, senza fermarsi sugli errori.
async function closed(path, init, atteso) {
  const response = await fetch(base + path, { ...init, headers: headersFor(init) });
  return response.status === atteso ? `stato ${atteso}` : `stato ${response.status} invece di ${atteso}`;
}

async function startServer() {
  dataDir = mkdtempSync(join(tmpdir(), 'spesa-giro-'));
  const port = 3200 + Math.floor(Math.random() * 200);
  base = `http://127.0.0.1:${port}`;

  server = spawn(process.execPath, [join(root, 'server', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let errore = '';
  server.stderr.on('data', (chunk) => {
    errore += String(chunk);
  });

  for (let tentativo = 0; tentativo < 80; tentativo += 1) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      // Il server non è ancora pronto.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`Il server non è partito. ${errore.slice(0, 400)}`);
}

async function stopServer() {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      const attesa = setTimeout(resolve, 4000);
      server.once('exit', () => {
        clearTimeout(attesa);
        resolve();
      });
      server.kill();
    });
  }

  if (!dataDir || !existsSync(dataDir)) return;

  // Su Windows il file del database resta occupato per un attimo: riprovo.
  for (let tentativo = 0; tentativo < 10; tentativo += 1) {
    try {
      rmSync(dataDir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  console.log(`Cartella di prova non cancellata: ${dataDir}`);
}

async function prova() {
  const oggi = new Date().toLocaleDateString('sv-SE');
  const ieri = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE');

  // 0. Accesso: prima di tutto creo l'amministratore.
  check('nessun account all\u2019inizio', (await call('/api/auth/state')).setup === false);
  check('senza accesso la dispensa è chiusa', (await closed('/api/foods', {}, 401)).startsWith('stato 401'));
  check(
    'password corta rifiutata',
    (
      await closed(
        '/api/auth/setup',
        { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'corta' }) },
        400,
      )
    ).startsWith('stato 400'),
  );
  check(
    'setup bloccato dal tunnel',
    (
      await closed(
        '/api/auth/setup',
        {
          method: 'POST',
          headers: { 'cf-ray': 'test-TEST' },
          body: JSON.stringify({ username: 'admin', password: 'password-lunga-1' }),
        },
        404,
      )
    ).startsWith('stato 404'),
  );
  const primo = await post('/api/auth/setup', { username: 'admin', password: 'password-lunga-1' });
  token = primo.access;
  refresh = primo.refresh;
  check('amministratore creato', Boolean(token) && primo.user.role === 'admin');
  check('accesso breve', primo.expiresIn === 900, `${primo.expiresIn} s`);
  check(
    'secondo amministratore rifiutato',
    (
      await closed(
        '/api/auth/setup',
        { method: 'POST', body: JSON.stringify({ username: 'altro', password: 'password-lunga-1' }) },
        400,
      )
    ).startsWith('stato 400'),
  );

  // 1. Servizio
  check('health risponde', (await call('/api/health')).ok === true);
  const info = await call('/api/info');
  check('info mostra la cartella dati', typeof info.dataDir === 'string' && info.dataDir.length > 3, info.dataDir);

  // 2. Dispensa
  const food = await post('/api/foods', {
    name: 'Riso test',
    brand: 'Prova',
    kcal: 350,
    protein: 7,
    carbs: 78,
    fat: 1,
    gramsPerPiece: 80,
    purchase: { grams: 1000, expiresOn: oggi },
  });
  check('creo alimento con scorta', food.id > 0 && food.stock_g === 1000, `${food.stock_g} g`);
  check('pezzo salvato', food.grams_per_piece === 80);

  const lista = await call('/api/foods');
  check('elenco alimenti', Array.isArray(lista) && lista.length >= 1);
  check('ricerca per nome', (await call('/api/foods?q=riso')).length >= 1);

  const modificato = await patch(`/api/foods/${food.id}`, { name: 'Riso bianco', kcal: 360 });
  check('modifica alimento', modificato.name === 'Riso bianco' && modificato.kcal === 360);

  const conLotto = await post('/api/stock', { foodId: food.id, grams: 200, expiresOn: oggi });
  const lotti = conLotto.lots ?? [];
  check('aggiungo un lotto', conLotto.stock_g === 1200, `${conLotto.stock_g} g`);

  const lottoId = lotti[0]?.id;
  if (lottoId) {
    const totale = conLotto.stock_g;
    const grammiLotto = lotti[0].grams;
    const cambiato = await patch(`/api/stock/${lottoId}`, { grams: 100 });
    check('cambio grammi del lotto', cambiato.stock_g === totale - grammiLotto + 100, `${cambiato.stock_g} g`);
    const tolto = await del(`/api/stock/${lottoId}`);
    check('tolgo il lotto', tolto.stock_g === totale - grammiLotto, `${tolto.stock_g} g`);
  }

  const rettifica = await patch(`/api/foods/${food.id}/stock`, { grams: 950 });
  check('rettifica scorta', rettifica.stock_g === 950, `${rettifica.stock_g} g`);

  // 3. Diario
  const dopoPasto = await post('/api/diary', { day: oggi, meal: 'pranzo', foodId: food.id, grams: 100 });
  const voce = dopoPasto.entries.find((entry) => entry.food_id === food.id);
  check('aggiungo un pasto', Boolean(voce) && voce.grams === 100);
  check('il pasto scala la dispensa', (await call(`/api/foods/${food.id}`)).stock_g === 850);

  const cambiata = await patch(`/api/diary/${voce.id}`, { grams: 150 });
  const voce2 = cambiata.entries.find((entry) => entry.food_id === food.id);
  check('cambio quantità nel diario', voce2?.grams === 150);
  check('la dispensa segue la nuova quantità', (await call(`/api/foods/${food.id}`)).stock_g === 800);
  check(
    'quantità zero rifiutata',
    (await closed(`/api/diary/${voce2.id}`, { method: 'PATCH', body: JSON.stringify({ grams: 0 }) }, 400)).startsWith(
      'stato 400',
    ),
  );

  const copiato = await post('/api/diary/copy', { from: oggi, to: ieri });
  check('copio i pasti di ieri', copiato.copied >= 1, `${copiato.copied} voci`);

  const senzaVoce = await del(`/api/diary/${voce2.id}`);
  check('tolgo il pasto', senzaVoce.entries.every((entry) => entry.id !== voce2.id));

  // 4. Ricette
  const ricetta = await post('/api/recipes', {
    name: 'Riso con riso',
    yieldG: 400,
    items: [{ foodId: food.id, grams: 200 }],
  });
  check('creo ricetta', ricetta.id > 0 && ricetta.yield_g === 400);
  const cotta = await post(`/api/recipes/${ricetta.id}/cook`);
  check('cucino la ricetta', cotta.consumed === 200, `consumati ${cotta.consumed} g`);
  check('la dispensa scende dopo la cottura', (await call(`/api/foods/${food.id}`)).stock_g === 600);

  // 5. Spesa
  const manuale = await post('/api/shopping', { name: 'Detersivo' });
  check('aggiungo voce scritta a mano', manuale.added === true);
  const doppione = await post('/api/shopping', { name: 'detersivo' });
  check('non duplico la voce a mano', doppione.added === false);

  const voceManuale = manuale.items.find((item) => item.name === 'Detersivo');
  const compratoManuale = await post(`/api/shopping/${voceManuale.id}/buy`, { grams: 250 });
  check('compro una voce a mano', compratoManuale.bought.grams === 250);
  const detersivo = (await call('/api/foods')).find((item) => item.name === 'Detersivo');
  check('la voce a mano entra in dispensa', detersivo?.stock_g === 250);

  const scelto = await post('/api/shopping/food', { foodId: food.id });
  check('aggiungo alimento scelto', scelto.added === true);
  const voceScelta = scelto.items.find((item) => item.food_id === food.id);
  check('voce scelta marcata', voceScelta?.origin === 'chosen');

  const comprato = await post(`/api/shopping/${voceScelta.id}/buy`, { grams: 400 });
  check('compro con i grammi', comprato.bought.grams === 400);
  check('la dispensa cresce', (await call(`/api/foods/${food.id}`)).stock_g === 1000);

  const daTogliere = (await post('/api/shopping/food', { foodId: food.id })).items.find(
    (item) => item.food_id === food.id,
  );
  const toltaVoce = await del(`/api/shopping/${daTogliere.id}`);
  check('tolgo una voce scelta', toltaVoce.items.every((item) => item.id !== daTogliere.id));

  // 6. Scorta bassa finisce in lista da sola
  await patch(`/api/foods/${food.id}`, { minStock: 500 });
  await patch(`/api/foods/${food.id}/stock`, { grams: 100 });
  const conBassa = await call('/api/shopping');
  check(
    'scorta bassa in lista da sola',
    conBassa.items.some((item) => item.food_id === food.id && item.origin === 'low'),
  );
  await patch(`/api/foods/${food.id}`, { minStock: 0 });

  // 7. Menu
  await patch('/api/target', { mode: 'manual', manual: { kcal: 2400, protein: 150, carbs: 260, fat: 80 } });
  const saluteTarget = await call(`/api/health/day/${oggi}`);
  check('target manuale salvato', saluteTarget.target.active?.kcal === 2400);

  const menu = await post(`/api/menu/${oggi}/generate`, { meal: 'pranzo' });
  const piano = menu.meals.find((meal) => meal.meal === 'pranzo')?.plan;
  check(
    'proposta menu generata',
    Boolean(piano) && piano.items.length > 0,
    piano?.items.map((item) => item.name).join(', '),
  );

  // 7b. Tag dei pasti e menu sensato
  const biscotti = await post('/api/foods', {
    name: 'Biscotti secchi', kcal: 400, protein: 7, carbs: 75, fat: 12, purchase: { grams: 500 },
  });
  check('tag colazione dal nome', /colazione/.test(biscotti.tags ?? ''), biscotti.tags);

  const pasta = await post('/api/foods', {
    name: 'Pasta di semola', kcal: 350, protein: 12, carbs: 70, fat: 1.5, purchase: { grams: 500 },
  });
  check('tag pranzo e cena dal nome', /pranzo/.test(pasta.tags ?? '') && /cena/.test(pasta.tags ?? ''), pasta.tags);

  const menuColazione = await post(`/api/menu/${oggi}/generate`, { meal: 'colazione' });
  const pianoColazione = menuColazione.meals.find((meal) => meal.meal === 'colazione')?.plan;
  check(
    'colazione generata',
    Boolean(pianoColazione) && pianoColazione.items.length > 0,
    pianoColazione?.items.map((item) => item.name).join(', '),
  );
  check(
    'la pasta non esce a colazione',
    pianoColazione?.items.every((item) => item.foodId !== pasta.id),
  );

  let biscottiAPranzo = false;
  for (let giro = 0; giro < 10; giro += 1) {
    const giroMenu = await post(`/api/menu/${oggi}/generate`, { meal: 'pranzo' });
    const giroPiano = giroMenu.meals.find((meal) => meal.meal === 'pranzo')?.plan;
    if (giroPiano?.items.some((item) => item.foodId === biscotti.id)) biscottiAPranzo = true;
  }
  check('i biscotti non escono a pranzo', biscottiAPranzo === false);

  const menuSpuntino = await post(`/api/menu/${oggi}/generate`, { meal: 'spuntino' });
  const pianoSpuntino = menuSpuntino.meals.find((meal) => meal.meal === 'spuntino')?.plan;
  check(
    'spuntino generato e leggero',
    Boolean(pianoSpuntino) && pianoSpuntino.kcal <= 400,
    pianoSpuntino ? `${pianoSpuntino.kcal} kcal` : 'vuoto',
  );

  const menuCompleto = await call(`/api/menu/${oggi}`);
  check('quattro pasti nel menu', menuCompleto.meals.length === 4);
  check(
    'menu solo con prodotti, mai ricette',
    menuCompleto.meals.every((meal) => !meal.plan || meal.plan.items.every((item) => !item.recipeId)),
  );

  await patch(`/api/foods/${food.id}/stock`, { grams: 0 });
  const inLista = await post(`/api/menu/${oggi}/shopping`);
  check('menu in lista spesa', inLista.added >= 1, `aggiunti ${inLista.added}`);
  await patch(`/api/foods/${food.id}/stock`, { grams: 500 });

  const applicato = await post(`/api/menu/${oggi}/apply`, { meal: 'pranzo' });
  check('menu aggiunto al diario', applicato.entries.length > 0);

  // 8. Acqua e peso
  const acqua = await post('/api/water', { ml: 250 });
  check('aggiungo acqua', acqua.total_ml >= 250, `${acqua.total_ml} ml`);
  const ultimo = acqua.logs[acqua.logs.length - 1];
  const senzAcqua = await del(`/api/water/${ultimo.id}`);
  check('tolgo acqua', senzAcqua.total_ml === acqua.total_ml - ultimo.ml);
  const acquaImpostata = await patch('/api/water/settings', { goalMl: 2200, glassMl: 200 });
  check('imposto obiettivo acqua', acquaImpostata.goal_ml === 2200);

  const peso = await post('/api/weight', { kg: 74.5 });
  check('salvo il peso', peso.latest?.kg === 74.5);

  const salute = await call(`/api/health/day/${oggi}`);
  check('stato giornata', Boolean(salute.water) && Boolean(salute.target));

  // 9. Statistiche, avvisi, backup
  const statistiche = await call('/api/stats/week');
  check('statistiche settimana', statistiche.days >= 1 && statistiche.average.kcal > 0);
  const avvisi = await patch('/api/notify', { digestTime: '07:15', waterOn: false });
  check('orario avvisi salvato', avvisi.digestTime === '07:15' && avvisi.waterOn === false);
  const backup = await fetch(`${base}/api/backup`, { headers: { Authorization: `Bearer ${token}` } });
  check('backup scaricabile', backup.ok && (await backup.arrayBuffer()).byteLength > 0);

  // 10. Foto del piatto
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const foto = await post('/api/photos', { day: oggi, meal: 'pranzo', dataUrl: png });
  check('salvo foto', Boolean(foto.photos.pranzo), foto.photos.pranzo);
  const scaricata = await fetch(base + foto.photos.pranzo, { headers: { Authorization: `Bearer ${token}` } });
  check('la foto si apre', scaricata.ok && scaricata.headers.get('content-type')?.includes('image'));
  const elencoFoto = await call(`/api/photos?day=${oggi}`);
  check('elenco foto', Boolean(elencoFoto.photos.pranzo));
  const fotoTolta = await del(`/api/photos/${oggi}/pranzo`);
  check('tolgo la foto', !fotoTolta.photos.pranzo);
  check(
    'foto non valida rifiutata',
    (
      await closed(
        '/api/photos',
        { method: 'POST', body: JSON.stringify({ day: oggi, meal: 'pranzo', dataUrl: 'ciao' }) },
        400,
      )
    ).startsWith('stato 400'),
  );

  // 11. Colazione automatica
  const colazione = await call('/api/breakfast');
  check('template colazione presente', Array.isArray(colazione.items));
  const conItem = await post('/api/breakfast/items', { foodId: food.id, grams: 60 });
  check('aggiungo alla colazione', conItem.items.length >= 1);
  const attiva = await patch('/api/breakfast', { active: true });
  check('accendo la colazione', attiva.active === true);
  const applicata = await post('/api/breakfast/apply', { day: oggi });
  check('colazione applicata', applicata.autoAdded >= 1, `aggiunti ${applicata.autoAdded}`);
  check(
    'colazione su un altro giorno rifiutata',
    (await closed('/api/breakfast/apply', { method: 'POST', body: JSON.stringify({ day: ieri }) }, 400)).startsWith(
      'stato 400',
    ),
  );

  // 11b. Budget della spesa
  const mese = oggi.slice(0, 7);
  const budgetIniziale = await patch(`/api/budget/${mese}`, { amount: 200, startSpent: 50 });
  check(
    'budget 200 con già speso 50',
    budgetIniziale.budget === 200 && budgetIniziale.spent === 50 && budgetIniziale.remaining === 150,
    `${budgetIniziale.remaining} €`,
  );

  const spesaA = await post('/api/expenses', { day: oggi, amount: 20, store: 'Esselunga', category: 'food' });
  await post('/api/expenses', { day: oggi, amount: 10, store: 'Esselunga', category: 'home' });
  await post('/api/expenses', { day: oggi, amount: 10, store: 'Conad', category: 'food' });

  const conSpese = await call(`/api/budget/${mese}`);
  check(
    'tre spese contate',
    conSpese.count === 3 && conSpese.spent === 90 && conSpese.remaining === 110,
    `${conSpese.spent} €`,
  );
  check(
    'totale per negozio',
    conSpese.byStore.length === 2 && conSpese.byStore[0].store === 'Esselunga' && conSpese.byStore[0].total === 30,
    conSpese.byStore.map((item) => `${item.store} ${item.total}`).join(', '),
  );
  check(
    'totale per categoria',
    conSpese.byCategory.find((item) => item.category === 'food')?.total === 30 &&
      conSpese.byCategory.find((item) => item.category === 'home')?.total === 10,
    conSpese.byCategory.map((item) => `${item.category} ${item.total}`).join(', '),
  );
  check(
    'consigli calcolati',
    conSpese.advice.receiptCount >= 3 && conSpese.advice.avgReceipt === 13.33 && conSpese.advice.dailyLeft > 0,
    `media ${conSpese.advice.avgReceipt} €, al giorno ${conSpese.advice.dailyLeft} €`,
  );

  const spesaModificata = await patch(`/api/expenses/${spesaA.id}`, { amount: 25 });
  check('modifico una spesa', spesaModificata.amount === 25);
  const dopoModifica = await call(`/api/budget/${mese}`);
  check(
    'il totale segue la modifica',
    dopoModifica.spent === 95 && dopoModifica.remaining === 105,
    `${dopoModifica.spent} €`,
  );

  check(
    'cancello una spesa',
    (await closed(`/api/expenses/${spesaA.id}`, { method: 'DELETE' }, 204)).startsWith('stato 204'),
  );
  const dopoCancella = await call(`/api/budget/${mese}`);
  check('il totale scende', dopoCancella.count === 2 && dopoCancella.spent === 70, `${dopoCancella.spent} €`);

  const conProdotti = await post('/api/expenses', {
    day: oggi,
    amount: 0.5,
    store: 'Esselunga',
    items: [
      { name: 'Pane', price: 1.2 },
      { name: 'Latte', price: 0.9 },
      'Pane',
    ],
  });
  check(
    'prodotti salvati',
    conProdotti.items.length === 3 && conProdotti.items[0].name === 'Pane',
    conProdotti.items.map((item) => `${item.name} ${item.price}`).join(', '),
  );
  check(
    'prezzo del prodotto salvato',
    conProdotti.items[0].price === 1.2 && conProdotti.items[1].price === 0.9 && conProdotti.items[2].price === 0,
    conProdotti.items.map((item) => item.price).join(', '),
  );
  const meseConProdotti = await call(`/api/budget/${mese}`);
  check(
    'prodotti nella spesa del mese',
    meseConProdotti.expenses.some((spesa) => spesa.items.some((item) => item.name === 'Latte')),
  );
  check(
    'prezzi nella spesa del mese',
    meseConProdotti.expenses.some((spesa) => spesa.items.some((item) => item.price === 1.2)),
  );
  check('negozi conosciuti', (await call('/api/stores')).some((riga) => riga.store === 'Esselunga'));
  const categoriaPane = await call(`/api/category/guess?name=${encodeURIComponent('PANE INTEGRALE')}`);
  const categoriaMela = await call(`/api/category/guess?name=${encodeURIComponent('MELA')}`);
  check(
    'categoria stimata dal nome',
    categoriaPane.category === 'carb' && categoriaMela.category === 'fruit',
    `${categoriaPane.category}, ${categoriaMela.category}`,
  );

  const prodottiNoti = await call('/api/products');
  check('prodotti conosciuti', prodottiNoti.some((riga) => riga.name === 'Pane'));
  check(
    'il prezzo resta in memoria',
    prodottiNoti.find((riga) => riga.name === 'Pane')?.price === 1.2,
    `${prodottiNoti.find((riga) => riga.name === 'Pane')?.price}`,
  );
  const prodottiCambiati = await patch(`/api/expenses/${conProdotti.id}`, { items: [{ name: 'Acqua', price: 0.35 }] });
  check(
    'prodotti aggiornati',
    prodottiCambiati.items.length === 1 && prodottiCambiati.items[0].name === 'Acqua' &&
      prodottiCambiati.items[0].price === 0.35,
  );
  await del(`/api/expenses/${conProdotti.id}`);

  const senzaIniziale = await patch(`/api/budget/${mese}`, { startSpent: 0 });
  check('già speso azzerato', senzaIniziale.spent === 20 && senzaIniziale.remaining === 180);
  const budgetNuovo = await patch(`/api/budget/${mese}`, { amount: 300 });
  check('budget modificato', budgetNuovo.budget === 300 && budgetNuovo.remaining === 280);

  const ripartenza = await patch('/api/budget-settings', { startDay: 10 });
  check('budget riparte il 10', ripartenza.startDay === 10);
  const primoDelMese = await post('/api/expenses', { day: `${mese}-01`, amount: 3, store: 'Prima' });
  const dopoIlDieci = await post('/api/expenses', { day: `${mese}-12`, amount: 4, store: 'Dopo' });
  const mesePeriodo = await call(`/api/budget/${mese}`);
  check(
    'conto solo le spese del periodo',
    mesePeriodo.periodStart === `${mese}-10` &&
      mesePeriodo.expenses.every((spesa) => spesa.store !== 'Prima') &&
      mesePeriodo.expenses.some((spesa) => spesa.store === 'Dopo'),
    `${mesePeriodo.periodStart} → ${mesePeriodo.periodEnd}`,
  );
  // Con ripartenza dopo oggi, il periodo mostrato è quello in corso.
  const giornoOggi = Number(oggi.slice(8, 10));
  if (giornoOggi <= 25) {
    await patch('/api/budget-settings', { startDay: giornoOggi + 3 });
    const inCorso = await call(`/api/budget/${mese}`);
    check(
      'il periodo contiene oggi',
      inCorso.periodStart <= oggi && oggi <= inCorso.periodEnd,
      `${inCorso.periodStart} → ${inCorso.periodEnd}`,
    );
    await patch('/api/budget-settings', { startDay: 10 });
  }

  check(
    'giorno di ripartenza sbagliato rifiutato',
    (
      await closed('/api/budget-settings', { method: 'PATCH', body: JSON.stringify({ startDay: 31 }) }, 400)
    ).startsWith('stato 400'),
  );
  await patch('/api/budget-settings', { startDay: 1 });
  await del(`/api/expenses/${primoDelMese.id}`);
  await del(`/api/expenses/${dopoIlDieci.id}`);

  check('mese sbagliato rifiutato', (await closed('/api/budget/2026-13', {}, 400)).startsWith('stato 400'));
  check(
    'importo zero rifiutato',
    (await closed('/api/expenses', { method: 'POST', body: JSON.stringify({ amount: 0 }) }, 400)).startsWith('stato 400'),
  );
  check(
    'categoria sbagliata rifiutata',
    (
      await closed('/api/expenses', { method: 'POST', body: JSON.stringify({ amount: 5, category: 'boh' }) }, 400)
    ).startsWith('stato 400'),
  );

  for (const spesa of (await call(`/api/budget/${mese}`)).expenses) {
    await del(`/api/expenses/${spesa.id}`);
  }
  check(
    'data inesistente rifiutata',
    (
      await closed('/api/expenses', { method: 'POST', body: JSON.stringify({ day: '2026-02-31', amount: 5 }) }, 400)
    ).startsWith('stato 400'),
  );

  check('budget pulito', (await call(`/api/budget/${mese}`)).count === 0);

  // 12. Errori
  check('giorno sbagliato rifiutato', (await closed('/api/diary/2026-13-40', {}, 400)).startsWith('stato 400'));
  check('alimento inesistente 404', (await closed('/api/foods/999999', {}, 404)).startsWith('stato 404'));
  check(
    'pasto non valido rifiutato',
    (
      await closed(
        '/api/diary',
        { method: 'POST', body: JSON.stringify({ day: oggi, meal: 'merenda', foodId: food.id, grams: 10 }) },
        400,
      )
    ).startsWith('stato 400'),
  );

  // 13. Cancellazione
  check('elimino alimento', (await closed(`/api/foods/${food.id}`, { method: 'DELETE' }, 204)) === 'stato 204');
  check(
    'cancello la ricetta',
    (await closed(`/api/recipes/${ricetta.id}`, { method: 'DELETE' }, 204)).startsWith('stato 204'),
  );

  // 14. Accesso: login, refresh, utenti e sessioni.
  check(
    'password sbagliata rifiutata',
    (
      await closed(
        '/api/auth/login',
        { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'sbagliata' }) },
        401,
      )
    ).startsWith('stato 401'),
  );
  const entrata = await post('/api/auth/login', { username: 'admin', password: 'password-lunga-1' });
  check('login con password giusta', Boolean(entrata.access) && Boolean(entrata.refresh));
  const chiSono = await call('/api/auth/me');
  check('il server dice chi sono', chiSono.user?.username === 'admin', chiSono.user?.username);

  const rinnovato = await post('/api/auth/refresh', { refresh: entrata.refresh });
  check('il refresh dà un access nuovo', Boolean(rinnovato.access) && rinnovato.access !== entrata.access);
  check(
    'il refresh vecchio non vale più',
    (
      await closed('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh: entrata.refresh }) }, 401)
    ).startsWith('stato 401'),
  );

  const segreto = await post('/api/foods', { name: 'Segreto solo admin', kcal: 100 });
  const utente = await post('/api/admin/users', { username: 'peppe', password: 'password-utente-1' });
  check('l\u2019admin crea l\u2019utente', utente.user.username === 'peppe' && utente.user.role === 'user');

  const entrataUtente = await post('/api/auth/login', { username: 'peppe', password: 'password-utente-1' });
  check('l\u2019utente entra', Boolean(entrataUtente.access));
  const dispensaUtente = await fetch(`${base}/api/foods`, {
    headers: { Authorization: `Bearer ${entrataUtente.access}` },
  }).then((response) => response.json());
  check(
    'ogni utente vede solo la propria dispensa',
    Array.isArray(dispensaUtente) && dispensaUtente.every((item) => item.id !== segreto.id),
  );
  check(
    'un alimento di un altro utente non si apre',
    (
      await closed(`/api/foods/${segreto.id}`, { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 404)
    ).startsWith('stato 404'),
  );
  check(
    'percorso amministratore codificato resta chiuso',
    (
      await closed('/api/%61dmin/users', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 403)
    ).startsWith('stato 403'),
  );
  check(
    'percorso amministratore doppio-encoded resta chiuso',
    (
      await closed('/api/%2561dmin/users', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 400)
    ).startsWith('stato 400') ||
      (
        await closed('/api/%2561dmin/users', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 403)
      ).startsWith('stato 403') ||
      (
        await closed('/api/%2561dmin/users', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 404)
      ).startsWith('stato 404'),
  );
  check(
    'il backup non è per gli utenti normali',
    (
      await closed('/api/backup', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 403)
    ).startsWith('stato 403'),
  );
  check(
    'l\u2019utente non entra in amministrazione',
    (
      await closed('/api/admin/users', { headers: { Authorization: `Bearer ${entrataUtente.access}` } }, 403)
    ).startsWith('stato 403'),
  );
  check(
    'l\u2019amministrazione non usa il tunnel come permesso',
    (
      await closed('/api/admin/users', { headers: { Authorization: `Bearer ${token}`, 'cf-ray': 'test-TEST' } }, 200)
    ).startsWith('stato 200'),
  );
  check(
    'il backup resta solo in rete locale',
    (
      await closed('/api/backup', { headers: { Authorization: `Bearer ${token}`, 'cf-ray': 'test-TEST' } }, 404)
    ).startsWith('stato 404'),
  );

  const sessioni = await call('/api/admin/sessions');
  check('elenco sessioni', Array.isArray(sessioni.sessions) && sessioni.sessions.length >= 1);
  const daChiudere = sessioni.sessions.find((voce) => voce.username === 'peppe');
  check(
    'chiudo la sessione dell\u2019utente',
    (await closed(`/api/admin/sessions/${daChiudere.id}`, { method: 'DELETE' }, 204)).startsWith('stato 204'),
  );
  check(
    'sessione chiusa: il refresh non vale',
    (
      await closed('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh: entrataUtente.refresh }) }, 401)
    ).startsWith('stato 401'),
  );

  const uscita = await post('/api/auth/logout', { refresh: rinnovato.refresh });
  check('esci', uscita.ok === true);
  check(
    'dopo l\u2019uscita il refresh non vale',
    (
      await closed('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh: rinnovato.refresh }) }, 401)
    ).startsWith('stato 401'),
  );

  // Il limite vale per tutti i tentativi insieme e non riparte a ogni riavvio.
  for (let i = 0; i < 10; i += 1) {
    await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'sbagliata' }),
    });
  }
  check(
    'troppi tentativi bloccati',
    (
      await closed(
        '/api/auth/login',
        { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'password-lunga-1' }) },
        429,
      )
    ).startsWith('stato 429'),
  );
}

async function main() {
  const esterno = Boolean(base);
  if (!esterno) await startServer();
  console.log(`Provo ${base}${esterno ? ' (database vero!)' : ' (database di prova)'}\n`);

  try {
    await prova();
  } catch (error) {
    check('giro senza interruzioni', false, error.message);
  } finally {
    if (!esterno) await stopServer();
  }

  const falliti = esiti.filter((esito) => !esito.ok);
  console.log(`\nTotale prove: ${esiti.length} | passate: ${esiti.length - falliti.length} | fallite: ${falliti.length}`);
  if (falliti.length > 0) {
    console.log('Problemi:');
    for (const esito of falliti) console.log(`- ${esito.nome} ${esito.dettaglio}`);
    process.exitCode = 1;
  }
}

main();
