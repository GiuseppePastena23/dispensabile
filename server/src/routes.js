import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataDir, db } from './db.js';
import { lookupBarcode, searchProducts } from './off.js';
import { weekStats } from './stats.js';
import { badRequest, toDay, toNumber, toText } from './util.js';
import {
  accessUser,
  activeAdminCount,
  checkPassword,
  clearFailures,
  createFirstAdmin,
  createUser,
  deleteUser,
  issueTokens,
  listSessions,
  listUsers,
  loginAllowed,
  noteFailure,
  refreshTokens,
  revokeRefresh,
  revokeSession,
  setActive,
  setPassword,
  tokenFrom,
  userById,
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
import {
  notifySettings,
  pushState,
  saveNotifySettings,
  sendToAllUsers,
  subscribe,
  unsubscribe,
} from './push.js';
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
import { audit, rateLimit, safePath } from './security.js';

function checkDay(value) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('Data non valida');
  return day;
}

const owner = (request) => request.user.id;

export async function routes(app) {
  // Le API rispondono solo a chi ha un access token valido. Il percorso è sempre
  // quello canonico/decodificato, così nessuna codifica può saltare i controlli.
  app.addHook('onRequest', async (request, reply) => {
    const percorso = request.safePath ?? safePath(request.url);
    if (!percorso) return reply.code(400).send({ error: 'Richiesta non valida' });
    request.safePath = percorso;

    if (!percorso.startsWith('/api/')) return;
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
  });

  app.get('/api/auth/state', async () => ({ setup: usersCount() > 0 }));

  // Il primo account è l'amministratore. Solo in rete locale o con SETUP_TOKEN.
  app.post(
    '/api/auth/setup',
    { preHandler: rateLimit({ bucket: 'setup', max: 5, windowMs: 60 * 1000 }) },
    async (request, reply) => {
      if (request.headers['cf-ray']) return reply.code(404).send({ error: 'Rotta non trovata' });
      const body = request.body ?? {};
      const expected = process.env.SETUP_TOKEN;
      if (expected && String(body.setupToken ?? '') !== expected) {
        audit(null, 'setup.denied', 'token mancante');
        return reply.code(403).send({ error: 'Setup non autorizzato' });
      }
      if (usersCount() > 0) throw badRequest('L\u2019amministratore c\u2019è già');

      const user = await createFirstAdmin({ username: body.username, password: body.password });
      audit(user.id, 'setup', user.username);
      return issueTokens(user);
    },
  );

  app.post(
    '/api/auth/login',
    { preHandler: rateLimit({ bucket: 'login', max: 30, windowMs: 15 * 60 * 1000 }) },
    async (request, reply) => {
      const body = request.body ?? {};
      const username = String(body.username ?? '').trim();
      if (!loginAllowed(request.ip, username)) {
        return reply.code(429).send({ error: 'Troppi tentativi. Riprova tra 15 minuti.' });
      }

      const user = await checkPassword(username, body.password);
      if (!user) {
        noteFailure(request.ip, username);
        audit(null, 'login.failed', username);
        return reply.code(401).send({ error: 'Nome utente o password sbagliati' });
      }
      clearFailures(request.ip, username);
      audit(user.id, 'login', user.username);
      return issueTokens(user);
    },
  );

  app.post(
    '/api/auth/refresh',
    { preHandler: rateLimit({ bucket: 'refresh', max: 60, windowMs: 15 * 60 * 1000 }) },
    async (request, reply) => {
    const tokens = refreshTokens((request.body ?? {}).refresh);
    if (!tokens) return reply.code(401).send({ error: 'Sessione scaduta: entra di nuovo' });
    return tokens;
  });

  app.post('/api/auth/logout', async (request) => {
    revokeRefresh((request.body ?? {}).refresh);
    return { ok: true };
  });

  app.get('/api/auth/me', async (request) => ({ user: request.user }));

  // Amministrazione: plugin isolato. Il controllo di ruolo vale per ogni rotta,
  // anche quando il percorso arriva codificato.
  await app.register(async function adminRoutes(admin) {
    admin.addHook('onRequest', async (request, reply) => {
      // L'amministrazione è raggiungibile solo dalla rete locale.
      if (request.headers['cf-ray']) return reply.code(404).send({ error: 'Rotta non trovata' });
      if (request.user?.role !== 'admin') {
        return reply.code(403).send({ error: 'Solo l\u2019amministratore' });
      }
      return undefined;
    });

    admin.get('/api/admin/users', async () => ({ users: listUsers() }));

    admin.post('/api/admin/users', async (request) => {
      const body = request.body ?? {};
      const user = await createUser({ username: body.username, password: body.password, role: body.role });
      audit(request.user.id, 'admin.user.create', `${user.id}:${user.username}`);
      return { user };
    });

    admin.patch('/api/admin/users/:id', async (request, reply) => {
      const id = Number(request.params.id);
      const target = userById(id);
      if (!target) return reply.code(404).send({ error: 'Utente non trovato' });

      const body = request.body ?? {};
      if (body.password) await setPassword(id, body.password);
      if (typeof body.active === 'boolean') {
        if (!body.active && target.role === 'admin' && target.active && activeAdminCount() <= 1) {
          throw badRequest('Deve restare almeno un amministratore attivo');
        }
        setActive(id, body.active);
      }
      audit(request.user.id, 'admin.user.update', `${id}:${target.username}`);
      return { users: listUsers() };
    });

    admin.delete('/api/admin/users/:id', async (request, reply) => {
      const id = Number(request.params.id);
      if (id === request.user.id) throw badRequest('Non puoi cancellare il tuo account');
      const target = userById(id);
      if (target?.role === 'admin' && target.active && activeAdminCount() <= 1) {
        throw badRequest('Deve restare almeno un amministratore attivo');
      }
      deleteUser(id);
      audit(request.user.id, 'admin.user.delete', `${id}:${target?.username ?? ''}`);
      return reply.code(204).send();
    });

    admin.get('/api/admin/sessions', async () => ({ sessions: listSessions() }));

    admin.delete('/api/admin/sessions/:id', async (request, reply) => {
      revokeSession(request.params.id);
      audit(request.user.id, 'admin.session.revoke', String(request.params.id).slice(0, 12));
      return reply.code(204).send();
    });

    // Copia completa del database: solo amministratore e solo rete locale.
    admin.get(
      '/api/backup',
      { preHandler: rateLimit({ bucket: 'backup', max: 2, windowMs: 60 * 1000 }) },
      async (request, reply) => {
        if (request.headers['cf-ray']) return reply.code(404).send({ error: 'Rotta non trovata' });

        const dir = await mkdtemp(join(tmpdir(), 'spesa-backup-'));
        const target = join(dir, 'spesa.db');
        try {
          db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
          const data = await readFile(target);
          audit(request.user.id, 'admin.backup', '');
          return reply
            .header('Content-Type', 'application/octet-stream')
            .header('Content-Disposition', `attachment; filename="spesa-${toDay()}.db"`)
            .header('Cache-Control', 'no-store')
            .send(data);
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    );
  });

  app.get('/api/health', async () => ({ ok: true, date: toDay() }));

  // La cartella dati è visibile solo all'amministratore.
  app.get('/api/info', async (request) => {
    if (request.user.role === 'admin') return { dataDir, date: toDay() };
    return { date: toDay() };
  });

  app.get('/api/stats/week', async (request) =>
    weekStats(owner(request), request.query.to ? checkDay(request.query.to) : toDay()),
  );

  // --- Dispensa -----------------------------------------------------------

  app.get('/api/foods', async (request) => listFoods(owner(request), toText(request.query.q)));

  app.get('/api/foods/:id', async (request, reply) => {
    const food = loadFood(owner(request), Number(request.params.id));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    return food;
  });

  app.post('/api/foods', async (request, reply) => {
    const body = request.body ?? {};
    const id = insertFood(owner(request), body);
    if (body.purchase && toNumber(body.purchase.grams) > 0) insertLot(owner(request), id, body.purchase);
    return reply.code(201).send(loadFood(owner(request), id));
  });

  app.patch('/api/foods/:id', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT * FROM foods WHERE id = ? AND owner_id = ?').get(id, owner(request));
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
      WHERE id = ? AND owner_id = ?
    `).run(
      next.name, next.brand, next.barcode, next.unit, next.grams_per_piece, next.kcal,
      next.protein, next.carbs, next.sugars, next.fat, next.saturated_fat, next.fiber,
      next.salt, next.micros, next.category, next.min_stock, next.tags, id, owner(request),
    );

    return loadFood(owner(request), id);
  });

  app.delete('/api/foods/:id', async (request, reply) => {
    const id = Number(request.params.id);
    // Rimuovo i menu che contengono questo alimento.
    for (const plan of db
      .prepare('SELECT day, meal, items FROM menu_plans WHERE owner_id = ?')
      .all(owner(request))) {
      let items;
      try {
        items = JSON.parse(plan.items);
      } catch {
        continue;
      }
      if (!Array.isArray(items)) continue;
      if (items.some((entry) => entry?.foodId === id)) {
        db.prepare('DELETE FROM menu_plans WHERE owner_id = ? AND day = ? AND meal = ?').run(
          owner(request),
          plan.day,
          plan.meal,
        );
      }
    }
    const info = db.prepare('DELETE FROM foods WHERE id = ? AND owner_id = ?').run(id, owner(request));
    if (info.changes === 0) return reply.code(404).send({ error: 'Alimento non trovato' });
    return reply.code(204).send();
  });

  app.post('/api/stock', async (request, reply) => {
    const body = request.body ?? {};
    const food = db
      .prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?')
      .get(Number(body.foodId), owner(request));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    insertLot(owner(request), food.id, body);
    return reply.code(201).send(loadFood(owner(request), food.id));
  });

  // Rettifica: imposta la scorta a un valore esatto, per esempio un vasetto già aperto.
  app.patch('/api/foods/:id/stock', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(id, owner(request));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });

    const grams = toNumber(request.body?.grams);
    if (grams === null || grams < 0) return reply.code(400).send({ error: 'Scrivi quanto ne resta' });

    db.prepare('DELETE FROM stock_lots WHERE food_id = ? AND owner_id = ?').run(id, owner(request));
    if (grams > 0) insertLot(owner(request), id, { grams });
    return loadFood(owner(request), id);
  });

  app.post('/api/stock/consume', async (request, reply) => {
    const body = request.body ?? {};
    const foodId = Number(body.foodId);
    const grams = toNumber(body.grams);
    const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(foodId, owner(request));
    if (!food) return reply.code(404).send({ error: 'Alimento non trovato' });
    if (grams === null || grams <= 0) return reply.code(400).send({ error: 'Inserisci i grammi da consumare' });

    const result = consumeFood(owner(request), foodId, grams);
    return { ...loadFood(owner(request), foodId), consumed: result.consumed, missing: result.missing };
  });

  app.patch('/api/stock/:id', async (request, reply) => {
    const id = Number(request.params.id);
    const lot = db
      .prepare('SELECT * FROM stock_lots WHERE id = ? AND owner_id = ?')
      .get(id, owner(request));
    if (!lot) return reply.code(404).send({ error: 'Lotto non trovato' });

    const body = request.body ?? {};
    const grams = body.grams === undefined ? lot.grams : toNumber(body.grams);
    const expiresOn = body.expiresOn === undefined ? lot.expires_on : toText(body.expiresOn);

    db.prepare('UPDATE stock_lots SET grams = ?, expires_on = ? WHERE id = ? AND owner_id = ?').run(
      Math.max(0, grams ?? 0),
      expiresOn,
      id,
      owner(request),
    );
    return loadFood(owner(request), lot.food_id);
  });

  app.delete('/api/stock/:id', async (request, reply) => {
    const lot = db
      .prepare('SELECT food_id FROM stock_lots WHERE id = ? AND owner_id = ?')
      .get(Number(request.params.id), owner(request));
    if (!lot) return reply.code(404).send({ error: 'Lotto non trovato' });
    db.prepare('DELETE FROM stock_lots WHERE id = ? AND owner_id = ?').run(
      Number(request.params.id),
      owner(request),
    );
    return loadFood(owner(request), lot.food_id);
  });

  // Rilegge calorie e macro da Open Food Facts usando il barcode già salvato.
  app.post('/api/foods/:id/lookup', async (request, reply) => {
    const id = Number(request.params.id);
    const food = db.prepare('SELECT * FROM foods WHERE id = ? AND owner_id = ?').get(id, owner(request));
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
      WHERE id = ? AND owner_id = ?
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
      owner(request),
    );

    return loadFood(owner(request), id);
  });

  // Cerca prodotti per nome su Open Food Facts.
  app.get(
    '/api/off/search',
    { preHandler: rateLimit({ bucket: 'off-search', max: 30, windowMs: 60 * 1000 }) },
    async (request) => {
      const term = String(request.query.q ?? '');
      try {
        return await searchProducts(term);
      } catch {
        return { found: false, results: [], error: 'Open Food Facts non raggiungibile' };
      }
    },
  );

  app.get('/api/barcode/:code', async (request, reply) => {
    const code = String(request.params.code).replace(/\D/g, '');
    if (code.length < 6) return reply.code(400).send({ found: false, error: 'Codice troppo corto' });

    const existing = db
      .prepare('SELECT id FROM foods WHERE barcode = ? AND owner_id = ?')
      .get(code, owner(request));
    if (existing) return { found: true, existingId: existing.id, barcode: code };

    try {
      return await lookupBarcode(code);
    } catch (error) {
      return { found: false, barcode: code, error: 'Open Food Facts non raggiungibile' };
    }
  });

  // --- Ricette ------------------------------------------------------------

  app.get('/api/recipes', async (request) => listRecipes(owner(request)));

  app.post('/api/recipes/:id/cook', async (request) =>
    cookRecipe(owner(request), Number(request.params.id), request.body?.grams),
  );

  app.get('/api/recipes/:id', async (request, reply) => {
    const recipe = loadRecipe(owner(request), Number(request.params.id));
    if (!recipe) return reply.code(404).send({ error: 'Ricetta non trovata' });
    return recipe;
  });

  app.post('/api/recipes', async (request, reply) => {
    const id = insertRecipe(owner(request), request.body ?? {});
    return reply.code(201).send(loadRecipe(owner(request), id));
  });

  app.patch('/api/recipes/:id', async (request) =>
    updateRecipe(owner(request), Number(request.params.id), request.body ?? {}),
  );

  app.delete('/api/recipes/:id', async (request, reply) => {
    deleteRecipe(owner(request), Number(request.params.id));
    return reply.code(204).send();
  });

  // --- Diario -------------------------------------------------------------

  app.get('/api/diary/:day', async (request) => {
    const day = checkDay(request.params.day);
    const run = runBreakfast(owner(request), day);
    return { ...listDay(owner(request), day), autoAdded: run.added, autoSkipped: run.skipped };
  });

  app.post('/api/diary/copy', async (request) => {
    const body = request.body ?? {};
    const copied = copyDay(owner(request), body.from, body.to);
    return { copied, ...listDay(owner(request), body.to) };
  });

  app.patch('/api/diary/:id', async (request) => {
    const id = Number(request.params.id);
    const result = updateEntryAmount(owner(request), id, (request.body ?? {}).grams);
    return { missing: result.missing, ...listDay(owner(request), result.day) };
  });

  app.post('/api/diary', async (request, reply) => {
    const result = addEntry(owner(request), request.body ?? {});
    const day = listDay(owner(request), (request.body ?? {}).day);
    return reply.code(201).send({ missing: result.missing, ...day });
  });

  app.delete('/api/diary/:id', async (request) => {
    const day = deleteEntry(owner(request), Number(request.params.id));
    return listDay(owner(request), day);
  });

  // --- Foto dei piatti ----------------------------------------------------

  app.get('/api/photos', async (request) => ({ photos: listPhotos(owner(request), request.query.day) }));

  app.post(
    '/api/photos',
    {
      bodyLimit: 8 * 1024 * 1024,
      preHandler: rateLimit({ bucket: 'photos', max: 20, windowMs: 60 * 1000 }),
    },
    async (request, reply) => {
      return reply.code(201).send(savePhoto(owner(request), request.body ?? {}));
    },
  );

  app.delete('/api/photos/:day/:meal', async (request) =>
    deletePhoto(owner(request), request.params.day, request.params.meal),
  );

  app.get('/api/photos/:file', async (request, reply) => {
    const found = photoPath(owner(request), request.params.file);
    if (!found) return reply.code(404).send({ error: 'Foto non trovata' });
    return reply.type(found.type).header('Cache-Control', 'private, max-age=86400').send(await readFile(found.path));
  });

  // --- Acqua, peso e target -----------------------------------------------

  app.get('/api/health/day/:day', async (request) => healthState(owner(request), checkDay(request.params.day)));

  app.post('/api/water', async (request, reply) => {
    return reply.code(201).send(addWater(owner(request), request.body ?? {}));
  });

  app.delete('/api/water/:id', async (request) => removeWater(owner(request), Number(request.params.id)));

  app.patch('/api/water/settings', async (request) => saveWaterSettings(owner(request), request.body ?? {}));

  app.post('/api/weight', async (request, reply) => {
    return reply.code(201).send(saveWeight(owner(request), request.body ?? {}));
  });

  app.patch('/api/target', async (request) => saveTarget(owner(request), request.body ?? {}));

  // --- Notifiche ----------------------------------------------------------

  app.get('/api/push', async (request) => pushState(owner(request)));

  app.post('/api/push/subscribe', async (request, reply) => {
    return reply.code(201).send(subscribe(owner(request), request.body ?? {}));
  });

  app.post('/api/push/unsubscribe', async (request) => unsubscribe(owner(request), request.body ?? {}));

  app.get('/api/notify', async (request) => notifySettings(owner(request)));

  app.patch('/api/notify', async (request) => saveNotifySettings(owner(request), request.body ?? {}));

  app.post(
    '/api/push/test',
    { preHandler: rateLimit({ bucket: 'push-test', max: 5, windowMs: 60 * 1000 }) },
    async (request, reply) => {
      if (request.user.role !== 'admin') {
        return reply.code(403).send({ error: 'Solo l\u2019amministratore' });
      }
      const result = await sendToAllUsers({ title: 'Spesa', body: 'Le notifiche funzionano.', url: '/' });
      return result;
    },
  );

  // --- Menu ---------------------------------------------------------------

  app.get('/api/menu/:day', async (request) => menuState(owner(request), checkDay(request.params.day)));

  // Impostazioni della generazione: pasti accesi, proteine minime e massime.
  app.get('/api/menu-settings', async (request) => menuSettings(owner(request)));

  app.patch('/api/menu-settings', async (request) => saveMenuSettings(owner(request), request.body ?? {}));

  app.post(
    '/api/menu/:day/generate',
    { preHandler: rateLimit({ bucket: 'menu-generate', max: 20, windowMs: 60 * 1000 }) },
    async (request) => {
      const meal = String((request.body ?? {}).meal ?? '');
      return generatePlan(owner(request), checkDay(request.params.day), meal);
    },
  );

  app.post('/api/menu/:day/shopping', async (request) => {
    const added = menuToShopping(owner(request), checkDay(request.params.day));
    return { ...listShopping(owner(request)), added };
  });

  app.post('/api/menu/:day/apply', async (request) => {
    const meal = String((request.body ?? {}).meal ?? '');
    return applyPlan(owner(request), checkDay(request.params.day), meal);
  });

  // --- Lista della spesa --------------------------------------------------

  app.get('/api/shopping', async (request) => listShopping(owner(request)));

  app.post('/api/shopping', async (request, reply) => {
    const result = addManualItem(owner(request), request.body ?? {});
    return reply.code(result.added ? 201 : 200).send({ ...listShopping(owner(request)), added: result.added });
  });

  // Alimento scelto a mano dall'elenco.
  app.post('/api/shopping/food', async (request, reply) => {
    const result = addFoodItem(owner(request), request.body ?? {});
    return reply.code(result.added ? 201 : 200).send({ ...listShopping(owner(request)), added: result.added });
  });

  app.delete('/api/shopping/:id', async (request) => {
    removeItem(owner(request), Number(request.params.id));
    return listShopping(owner(request));
  });

  app.post('/api/shopping/:id/buy', async (request) => {
    const result = buyItem(owner(request), Number(request.params.id), request.body ?? {});
    return { ...listShopping(owner(request)), bought: result.bought };
  });

  // --- Budget della spesa -------------------------------------------------

  app.get('/api/budget/:month', async (request) => budgetMonth(owner(request), request.params.month));

  app.patch('/api/budget/:month', async (request) => setBudget(owner(request), request.params.month, request.body ?? {}));

  app.post('/api/expenses', async (request, reply) => {
    return reply.code(201).send(addExpense(owner(request), request.body ?? {}));
  });

  app.patch('/api/expenses/:id', async (request) =>
    updateExpense(owner(request), Number(request.params.id), request.body ?? {}),
  );

  app.delete('/api/expenses/:id', async (request, reply) => {
    deleteExpense(owner(request), Number(request.params.id));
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
  app.get('/api/stores', async (request) => knownStores(owner(request)));
  app.get('/api/products', async (request) => knownProducts(owner(request)));

  // Giorno in cui riparte il budget (di solito il 1).
  app.get('/api/budget-settings', async (request) => budgetSettings(owner(request)));
  app.patch('/api/budget-settings', async (request) => saveBudgetSettings(owner(request), request.body ?? {}));

  // --- Colazione automatica ----------------------------------------------

  app.get('/api/breakfast', async (request) => breakfastTemplate(owner(request)));

  app.patch('/api/breakfast', async (request) =>
    setTemplateActive(owner(request), Boolean((request.body ?? {}).active)),
  );

  app.post('/api/breakfast/items', async (request, reply) => {
    const template = addTemplateItem(owner(request), request.body ?? {});
    return reply.code(201).send(template);
  });

  app.delete('/api/breakfast/items/:id', async (request) =>
    deleteTemplateItem(owner(request), Number(request.params.id)),
  );

  app.post('/api/breakfast/apply', async (request) => {
    const day = checkDay((request.body ?? {}).day ?? toDay());
    if (day !== toDay()) throw badRequest('La colazione automatica vale solo per oggi');
    const run = runBreakfast(owner(request), day, true);
    return { ...listDay(owner(request), day), autoAdded: run.added, autoSkipped: run.skipped };
  });

  // --- Template pasti ricorrenti ------------------------------------------

  app.get('/api/templates', async (request) =>
    listTemplates(owner(request)).map((t) => ({ ...t, ...templateFor(owner(request), t.meal) })),
  );

  app.get('/api/templates/:meal', async (request) => templateFor(owner(request), request.params.meal));

  app.patch('/api/templates/:meal', async (request) =>
    setTemplateActive(owner(request), Boolean((request.body ?? {}).active), request.params.meal),
  );

  app.post('/api/templates/:meal/items', async (request, reply) => {
    const template = addTemplateItem(owner(request), { ...(request.body ?? {}), meal: request.params.meal });
    return reply.code(201).send(template);
  });

  app.delete('/api/templates/items/:id', async (request) =>
    deleteTemplateItem(owner(request), Number(request.params.id)),
  );

  app.post('/api/templates/apply', async (request) => {
    const day = checkDay((request.body ?? {}).day ?? toDay());
    if (day !== toDay()) throw badRequest('I pasti ricorrenti valgono solo per oggi');
    const run = runBreakfast(owner(request), day, true);
    return { ...listDay(owner(request), day), autoAdded: run.added, autoSkipped: run.skipped };
  });
}
