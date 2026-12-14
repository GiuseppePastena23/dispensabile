import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataDir, db } from './db.js';
import { lookupBarcode, searchProducts } from './off.js';
import { weekStats } from './stats.js';
import { badRequest, toDay, toNumber, toText } from './util.js';
import {
  accessUser,
  checkPassword,
  clearFailures,
  createUser,
  deleteUser,
  issueTokens,
  listSessions,
  listUsers,
  noteFailure,
  refreshTokens,
  revokeRefresh,
  revokeSession,
  setActive,
  setPassword,
  tooMany,
  tokenFrom,
  usersCount,
} from './auth.js';
import { consumeFood, insertFood, insertLot, listFoods, loadFood } from './stock.js';
import { cookRecipe, deleteRecipe, insertRecipe, listRecipes, loadRecipe, updateRecipe } from './recipes.js';
import { addFoodItem, addManualItem, buyItem, listShopping, removeItem } from './shopping.js';
import {
  addExpense,
  budgetMonth,
  budgetSettings,
  deleteExpense,
  knownProducts,
  knownStores,
  saveBudgetSettings,
  setBudget,
  updateExpense,
} from './budget.js';
import { addWater, healthState, removeWater, saveTarget, saveWaterSettings, saveWeight } from './health.js';
import { applyPlan, generatePlan, menuSettings, menuState, menuToShopping, saveMenuSettings } from './menu.js';
import { normalizeTags } from './tags.js';
import { estimateCategory, normalizeCategory } from './categories.js';
import { notifySettings, pushState, saveNotifySettings, sendToAll, subscribe, unsubscribe } from './push.js';
import { deletePhoto, listPhotos, photoPath, savePhoto } from './photos.js';
import {
  addEntry,
  addTemplateItem,
  breakfastTemplate,
  deleteEntry,
  deleteTemplateItem,
  ensureTemplate,
  copyDay,
  listDay,
  listTemplates,
  runBreakfast,
  setTemplateActive,
  templateFor,
  updateEntryAmount,
} from './diary.js';

function checkDay(value) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('Data non valida');
  return day;
}

export async function routes(app) {
  ensureTemplate();

  // Le API rispondono solo a chi ha un access token valido.
  app.addHook('onRequest', async (request, reply) => {
    const url = String(request.url ?? '');
    if (!url.startsWith('/api/')) return;
    const percorso = url.split('?')[0];
    const aperte = [
      '/api/auth/state',
      '/api/auth/setup',
      '/api/auth/login',
      '/api/auth/refresh',
      '/api/auth/logout',
      '/api/health',
    ];
    if (aperte.includes(percorso)) return;

    const user = accessUser(tokenFrom(request));
    if (!user) return reply.code(401).send({ error: 'Accesso scaduto: entra di nuovo' });
    request.user = user;

    // L'amministrazione si usa solo dal sito in casa, mai dal tunnel.
    if (url.startsWith('/api/admin')) {
      if (request.headers['cf-ray']) return reply.code(404).send({ error: 'Rotta non trovata' });
      if (user.role !== 'admin') return reply.code(403).send({ error: 'Solo l\u2019amministratore' });
    }
  });

  app.get('/api/auth/state', async () => ({ setup: usersCount() > 0 }));

  // Il primo account è l'amministratore. Si crea solo se non c'è nessuno.
  app.post('/api/auth/setup', async (request) => {
    if (usersCount() > 0) throw badRequest('L\u2019amministratore c\u2019è già');
    const body = request.body ?? {};
    const user = createUser({ username: body.username, password: body.password, role: 'admin' });
    clearFailures();
    return issueTokens(user);
  });

  app.post('/api/auth/login', async (request, reply) => {
    if (tooMany()) return reply.code(429).send({ error: 'Troppi tentativi. Riprova tra 15 minuti.' });
    const body = request.body ?? {};
    const user = checkPassword(body.username, body.password);
    if (!user) {
      noteFailure();
      return reply.code(401).send({ error: 'Nome utente o password sbagliati' });
    }
    clearFailures();
    return issueTokens(user);
  });

  app.post('/api/auth/refresh', async (request, reply) => {
    const tokens = refreshTokens((request.body ?? {}).refresh);
    if (!tokens) return reply.code(401).send({ error: 'Sessione scaduta: entra di nuovo' });
    return tokens;
  });

  app.post('/api/auth/logout', async (request) => {
    revokeRefresh((request.body ?? {}).refresh);
    return { ok: true };
  });

  app.get('/api/auth/me', async (request) => ({ user: request.user }));

  // Amministrazione: utenti e sessioni. Solo dalla rete locale.
  app.get('/api/admin/users', async () => ({ users: listUsers() }));

  app.post('/api/admin/users', async (request) => {
    const body = request.body ?? {};
    return { user: createUser({ username: body.username, password: body.password, role: body.role }) };
  });

  app.patch('/api/admin/users/:id', async (request) => {
    const id = Number(request.params.id);
    const body = request.body ?? {};
    if (body.password) setPassword(id, body.password);
    if (typeof body.active === 'boolean') setActive(id, body.active);
    return { users: listUsers() };
  });

  app.delete('/api/admin/users/:id', async (request, reply) => {
    const id = Number(request.params.id);
    if (id === request.user.id) throw badRequest('Non puoi cancellare il tuo account');
    deleteUser(id);
    return reply.code(204).send();
  });

  app.get('/api/admin/sessions', async () => ({ sessions: listSessions() }));

  app.delete('/api/admin/sessions/:id', async (request, reply) => {
    revokeSession(request.params.id);
    return reply.code(204).send();
  });

  app.get('/api/health', async () => ({ ok: true, date: toDay() }));

  app.get('/api/info', async () => ({ dataDir, date: toDay() }));

  // Copia completa del database.
  app.get('/api/backup', async (request, reply) => {
    const target = join(tmpdir(), `spesa-backup-${Date.now()}.db`);
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const data = await readFile(target);
    await unlink(target).catch(() => {});
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="spesa-${toDay()}.db"`)
      .send(data);
  });

  app.get('/api/stats/week', async (request) =>
    weekStats(request.query.to ? checkDay(request.query.to) : toDay()),
  );

  // --- Dispensa -----------------------------------------------------------

  app.get('/api/foods', async (request) => listFoods(toText(request.query.q)));

  app.get('/api/foods/:id', async (request, reply) => {
    const food = loadFood(Number(request.params.id));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    return food;
  });

  app.post('/api/foods', async (request, reply) => {
    const body = request.body ?? {};
    const id = insertFood(body);
    if (body.purchase && toNumber(body.purchase.grams) > 0) insertLot(id, body.purchase);
    return reply.code(201).send(loadFood(id));
  });

  app.patch('/api/foods/:id', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT * FROM foods WHERE id = ?').get(id);
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });

    const body = request.body ?? {};
    const next = {
      name: toText(body.name) ?? food.name,
      brand: body.brand === undefined ? food.brand : toText(body.brand),
      barcode: body.barcode === undefined ? food.barcode : toText(body.barcode),
      unit: toText(body.unit) ?? food.unit,
      grams_per_piece: body.gramsPerPiece === undefined ? food.grams_per_piece : toNumber(body.gramsPerPiece),
      kcal: body.kcal === undefined ? food.kcal : toNumber(body.kcal),
      protein: body.protein === undefined ? food.protein : toNumber(body.protein),
      carbs: body.carbs === undefined ? food.carbs : toNumber(body.carbs),
      sugars: body.sugars === undefined ? food.sugars : toNumber(body.sugars),
      fat: body.fat === undefined ? food.fat : toNumber(body.fat),
      saturated_fat: body.saturatedFat === undefined ? food.saturated_fat : toNumber(body.saturatedFat),
      fiber: body.fiber === undefined ? food.fiber : toNumber(body.fiber),
      salt: body.salt === undefined ? food.salt : toNumber(body.salt),
      min_stock: body.minStock === undefined ? food.min_stock : toNumber(body.minStock) ?? 0,
      tags: body.tags === undefined ? food.tags : normalizeTags(body.tags),
      category: food.category,
      micros: body.micros === undefined ? food.micros : (body.micros && Object.keys(body.micros).length > 0 ? JSON.stringify(body.micros) : null),
    };

    // Categoria vuota vuol dire "automatica": la stimo di nuovo.
    if (body.category !== undefined) {
      next.category = normalizeCategory(body.category) ?? estimateCategory(next);
    }

    db.prepare(`
      UPDATE foods SET name = ?, brand = ?, barcode = ?, unit = ?, grams_per_piece = ?, kcal = ?,
        protein = ?, carbs = ?, sugars = ?, fat = ?, saturated_fat = ?, fiber = ?, salt = ?,
        micros = ?, category = ?, min_stock = ?, tags = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      next.name, next.brand, next.barcode, next.unit, next.grams_per_piece, next.kcal,
      next.protein, next.carbs, next.sugars, next.fat, next.saturated_fat, next.fiber,
      next.salt, next.micros, next.category, next.min_stock, next.tags, id,
    );

    return loadFood(id);
  });

  app.delete('/api/foods/:id', async (request, reply) => {
    const id = Number(request.params.id);
    // Rimuovo i menu che contengono questo alimento.
    for (const plan of db.prepare('SELECT day, meal, items FROM menu_plans').all()) {
      let items;
      try {
        items = JSON.parse(plan.items);
      } catch {
        continue;
      }
      if (!Array.isArray(items)) continue;
      if (items.some((entry) => entry?.foodId === id)) {
        db.prepare('DELETE FROM menu_plans WHERE day = ? AND meal = ?').run(plan.day, plan.meal);
      }
    }
    const info = db.prepare('DELETE FROM foods WHERE id = ?').run(id);
    if (info.changes === 0) return reply.code(404).send({ error: 'Alimento non trovato' });
    return reply.code(204).send();
  });

  app.post('/api/stock', async (request, reply) => {
    const body = request.body ?? {};
    const food = db.prepare('SELECT id FROM foods WHERE id = ?').get(Number(body.foodId));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    insertLot(food.id, body);
    return reply.code(201).send(loadFood(food.id));
  });

  // Rettifica: imposta la scorta a un valore esatto, per esempio un vasetto già aperto.
  app.patch('/api/foods/:id/stock', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT id FROM foods WHERE id = ?').get(id);
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });

    const grams = toNumber(request.body?.grams);
    if (grams === null || grams < 0) return reply.code(400).send({ error: 'Scrivi quanto ne resta' });

    db.prepare('DELETE FROM stock_lots WHERE food_id = ?').run(id);
    if (grams > 0) insertLot(id, { grams });
    return loadFood(id);
  });

  app.post('/api/stock/consume', async (request, reply) => {
    const body = request.body ?? {};
    const foodId = Number(body.foodId);
    const grams = toNumber(body.grams);
    const food = db.prepare('SELECT id FROM foods WHERE id = ?').get(foodId);
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    if (grams === null || grams <= 0) return reply.code(400).send({ error: 'Inserisci i grammi da consumare' });

    const result = consumeFood(foodId, grams);
    return { ...loadFood(foodId), consumed: result.consumed, missing: result.missing };
  });

  app.patch('/api/stock/:id', async (request, reply) => {
    const id = Number(request.params.id);
    const lot = db.prepare('SELECT * FROM stock_lots WHERE id = ?').get(id);
    if (!lot) return reply.code(404).send({ error: 'Lotto non trovato' });

    const body = request.body ?? {};
    const grams = body.grams === undefined ? lot.grams : toNumber(body.grams);
    const expiresOn = body.expiresOn === undefined ? lot.expires_on : toText(body.expiresOn);

    db.prepare('UPDATE stock_lots SET grams = ?, expires_on = ? WHERE id = ?').run(Math.max(0, grams ?? 0), expiresOn, id);
    return loadFood(lot.food_id);
  });

  app.delete('/api/stock/:id', async (request, reply) => {
    const lot = db.prepare('SELECT food_id FROM stock_lots WHERE id = ?').get(Number(request.params.id));
    if (!lot) return reply.code(404).send({ error: 'Lotto non trovato' });
    db.prepare('DELETE FROM stock_lots WHERE id = ?').run(Number(request.params.id));
    return loadFood(lot.food_id);
  });

  // Rilegge calorie e macro da Open Food Facts usando il barcode già salvato.
  app.post('/api/foods/:id/lookup', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT * FROM foods WHERE id = ?').get(id);
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    if (!food.barcode) return reply.code(400).send({ error: 'Questo alimento non ha un barcode' });

    let result;
    try {
      result = await lookupBarcode(food.barcode);
    } catch {
      return reply.code(502).send({ error: 'Open Food Facts non raggiungibile' });
    }

    if (!result.found) return reply.code(404).send({ error: result.error ?? 'Prodotto non trovato' });

    const per100 = result.per100g ?? {};
    db.prepare(`
      UPDATE foods SET kcal = ?, protein = ?, carbs = ?, sugars = ?, fat = ?, saturated_fat = ?,
        fiber = ?, salt = ?, micros = COALESCE(?, micros), updated_at = datetime('now')
      WHERE id = ?
    `).run(
      per100.kcal ?? food.kcal,
      per100.protein ?? food.protein,
      per100.carbs ?? food.carbs,
      per100.sugars ?? food.sugars,
      per100.fat ?? food.fat,
      per100.saturatedFat ?? food.saturated_fat,
      per100.fiber ?? food.fiber,
      per100.salt ?? food.salt,
      result.micros && Object.keys(result.micros).length > 0 ? JSON.stringify(result.micros) : null,
      id,
    );

    return loadFood(id);
  });

  // Cerca prodotti per nome su Open Food Facts.
  app.get('/api/off/search', async (request) => {
    const term = String(request.query.q ?? '');
    try {
      return await searchProducts(term);
    } catch {
      return { found: false, results: [], error: 'Open Food Facts non raggiungibile' };
    }
  });

  app.get('/api/barcode/:code', async (request, reply) => {
    const code = String(request.params.code).replace(/\D/g, '');
    if (code.length < 6) return reply.code(400).send({ found: false, error: 'Codice troppo corto' });

    const existing = db.prepare('SELECT id FROM foods WHERE barcode = ?').get(code);
    if (existing) return { found: true, existingId: existing.id, barcode: code };

    try {
      return await lookupBarcode(code);
    } catch (error) {
      return { found: false, barcode: code, error: 'Open Food Facts non raggiungibile' };
    }
  });

  // --- Ricette ------------------------------------------------------------

  app.get('/api/recipes', async () => listRecipes());

  app.post('/api/recipes/:id/cook', async (request) => cookRecipe(Number(request.params.id), request.body?.grams));

  app.get('/api/recipes/:id', async (request, reply) => {
    const recipe = loadRecipe(Number(request.params.id));
    if (!recipe) return reply.code(404).send({ error: 'Ricetta non trovata' });
    return recipe;
  });

  app.post('/api/recipes', async (request, reply) => {
    const id = insertRecipe(request.body ?? {});
    return reply.code(201).send(loadRecipe(id));
  });

  app.patch('/api/recipes/:id', async (request) => updateRecipe(Number(request.params.id), request.body ?? {}));

  app.delete('/api/recipes/:id', async (request, reply) => {
    deleteRecipe(Number(request.params.id));
    return reply.code(204).send();
  });

  // --- Diario -------------------------------------------------------------

  app.get('/api/diary/:day', async (request) => {
    const day = checkDay(request.params.day);
    const run = runBreakfast(day);
    return { ...listDay(day), autoAdded: run.added, autoSkipped: run.skipped };
  });

  app.post('/api/diary/copy', async (request) => {
    const body = request.body ?? {};
    const copied = copyDay(body.from, body.to);
    return { copied, ...listDay(body.to) };
  });

  app.patch('/api/diary/:id', async (request) => {
    const id = Number(request.params.id);
    const result = updateEntryAmount(id, (request.body ?? {}).grams);
    return { missing: result.missing, ...listDay(result.day) };
  });

  app.post('/api/diary', async (request, reply) => {
    const result = addEntry(request.body ?? {});
    const day = listDay((request.body ?? {}).day);
    return reply.code(201).send({ missing: result.missing, ...day });
  });

  app.delete('/api/diary/:id', async (request) => {
    const day = deleteEntry(Number(request.params.id));
    return listDay(day);
  });

  // --- Foto dei piatti ----------------------------------------------------

  app.get('/api/photos', async (request) => ({ photos: listPhotos(request.query.day) }));

  app.post('/api/photos', async (request, reply) => {
    return reply.code(201).send(savePhoto(request.body ?? {}));
  });

  app.delete('/api/photos/:day/:meal', async (request) =>
    deletePhoto(request.params.day, request.params.meal),
  );

  app.get('/api/photos/:file', async (request, reply) => {
    const found = photoPath(request.params.file);
    if (!found) return reply.code(404).send({ error: 'Foto non trovata' });
    return reply.type(found.type).header('Cache-Control', 'private, max-age=86400').send(await readFile(found.path));
  });

  // --- Acqua, peso e target -----------------------------------------------

  app.get('/api/health/day/:day', async (request) => healthState(checkDay(request.params.day)));

  app.post('/api/water', async (request, reply) => {
    return reply.code(201).send(addWater(request.body ?? {}));
  });

  app.delete('/api/water/:id', async (request) => removeWater(Number(request.params.id)));

  app.patch('/api/water/settings', async (request) => saveWaterSettings(request.body ?? {}));

  app.post('/api/weight', async (request, reply) => {
    return reply.code(201).send(saveWeight(request.body ?? {}));
  });

  app.patch('/api/target', async (request) => saveTarget(request.body ?? {}));

  // --- Notifiche ----------------------------------------------------------

  app.get('/api/push', async () => pushState());

  app.post('/api/push/subscribe', async (request, reply) => {
    return reply.code(201).send(subscribe(request.body ?? {}));
  });

  app.post('/api/push/unsubscribe', async (request) => unsubscribe(request.body ?? {}));

  app.get('/api/notify', async () => notifySettings());

  app.patch('/api/notify', async (request) => saveNotifySettings(request.body ?? {}));

  app.post('/api/push/test', async () => {
    const result = await sendToAll({ title: 'Spesa', body: 'Le notifiche funzionano.', url: '/' });
    return result;
  });

  // --- Menu ---------------------------------------------------------------

  app.get('/api/menu/:day', async (request) => menuState(checkDay(request.params.day)));

  // Impostazioni della generazione: pasti accesi, proteine minime e massime.
  app.get('/api/menu-settings', async () => menuSettings());

  app.patch('/api/menu-settings', async (request) => saveMenuSettings(request.body ?? {}));

  app.post('/api/menu/:day/generate', async (request) => {
    const meal = String((request.body ?? {}).meal ?? '');
    return generatePlan(checkDay(request.params.day), meal);
  });

  app.post('/api/menu/:day/shopping', async (request) => {
    const added = menuToShopping(checkDay(request.params.day));
    return { ...listShopping(), added };
  });

  app.post('/api/menu/:day/apply', async (request) => {
    const meal = String((request.body ?? {}).meal ?? '');
    return applyPlan(checkDay(request.params.day), meal);
  });

  // --- Lista della spesa --------------------------------------------------

  app.get('/api/shopping', async () => listShopping());

  app.post('/api/shopping', async (request, reply) => {
    const result = addManualItem(request.body ?? {});
    return reply.code(result.added ? 201 : 200).send({ ...listShopping(), added: result.added });
  });

  // Alimento scelto a mano dall'elenco.
  app.post('/api/shopping/food', async (request, reply) => {
    const result = addFoodItem(request.body ?? {});
    return reply.code(result.added ? 201 : 200).send({ ...listShopping(), added: result.added });
  });

  app.delete('/api/shopping/:id', async (request) => {
    removeItem(Number(request.params.id));
    return listShopping();
  });

  app.post('/api/shopping/:id/buy', async (request) => {
    const result = buyItem(Number(request.params.id), request.body ?? {});
    return { ...listShopping(), bought: result.bought };
  });

  // --- Budget della spesa -------------------------------------------------

  app.get('/api/budget/:month', async (request) => budgetMonth(request.params.month));

  app.patch('/api/budget/:month', async (request) => setBudget(request.params.month, request.body ?? {}));

  app.post('/api/expenses', async (request, reply) => {
    return reply.code(201).send(addExpense(request.body ?? {}));
  });

  app.patch('/api/expenses/:id', async (request) =>
    updateExpense(Number(request.params.id), request.body ?? {}),
  );

  app.delete('/api/expenses/:id', async (request, reply) => {
    deleteExpense(Number(request.params.id));
    return reply.code(204).send();
  });

  // Categoria stimata dal nome e dai valori: l'app la mostra nel form.
  app.get('/api/category/guess', async (request) => {
    const query = request.query ?? {};
    return {
      category: estimateCategory({
        name: query.name,
        kcal: query.kcal,
        protein: query.protein,
        carbs: query.carbs,
        fat: query.fat,
      }),
    };
  });

  // Nomi già visti: l'app li usa per leggere meglio gli scontrini nuovi.
  app.get('/api/stores', async () => knownStores());
  app.get('/api/products', async () => knownProducts());

  // Giorno in cui riparte il budget (di solito il 1).
  app.get('/api/budget-settings', async () => budgetSettings());
  app.patch('/api/budget-settings', async (request) => saveBudgetSettings(request.body ?? {}));

  // --- Colazione automatica ----------------------------------------------

  app.get('/api/breakfast', async () => breakfastTemplate());

  app.patch('/api/breakfast', async (request) => setTemplateActive(Boolean((request.body ?? {}).active)));

  app.post('/api/breakfast/items', async (request, reply) => {
    const template = addTemplateItem(request.body ?? {});
    return reply.code(201).send(template);
  });

  app.delete('/api/breakfast/items/:id', async (request) => deleteTemplateItem(Number(request.params.id)));

  app.post('/api/breakfast/apply', async (request) => {
    const day = checkDay((request.body ?? {}).day ?? toDay());
    if (day !== toDay()) throw badRequest('La colazione automatica vale solo per oggi');
    const run = runBreakfast(day, true);
    return { ...listDay(day), autoAdded: run.added, autoSkipped: run.skipped };
  });

  // --- Template pasti ricorrenti ------------------------------------------

  app.get('/api/templates', async () => listTemplates().map((t) => ({ ...t, ...templateFor(t.meal) })));

  app.get('/api/templates/:meal', async (request) => templateFor(request.params.meal));

  app.patch('/api/templates/:meal', async (request) => setTemplateActive(Boolean((request.body ?? {}).active), request.params.meal));

  app.post('/api/templates/:meal/items', async (request, reply) => {
    const template = addTemplateItem({ ...(request.body ?? {}), meal: request.params.meal });
    return reply.code(201).send(template);
  });

  app.delete('/api/templates/items/:id', async (request) => deleteTemplateItem(Number(request.params.id)));

  app.post('/api/templates/apply', async (request) => {
    const day = checkDay((request.body ?? {}).day ?? toDay());
    if (day !== toDay()) throw badRequest('I pasti ricorrenti valgono solo per oggi');
    const run = runBreakfast(day, true);
    return { ...listDay(day), autoAdded: run.added, autoSkipped: run.skipped };
  });
}
