import { db } from './db.js';
import { insertFood, insertLot } from './stock.js';
import { badRequest, daysUntil, notFound, round, toNumber, toText } from './util.js';

// Un alimento entra in lista se scade entro questi giorni.
const EXPIRY_DAYS = 3;

function stockRows(ownerId) {
  const owner = Number(ownerId);
  return db
    .prepare(`
      SELECT f.id, f.name, f.unit, f.min_stock, f.grams_per_piece,
             COALESCE(s.total, 0) AS stock_g,
             s.nearest_expiry
      FROM foods f
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total, MIN(expires_on) AS nearest_expiry
        FROM stock_lots WHERE grams > 0 AND owner_id = ? GROUP BY food_id
      ) s ON s.food_id = f.id
      WHERE f.owner_id = ?
    `)
    .all(owner, owner);
}

// Alimenti che devono stare in lista, con il motivo.
function wantedItems(ownerId) {
  const wanted = new Map();

  for (const row of stockRows(ownerId)) {
    const days = daysUntil(row.nearest_expiry);
    const low = row.min_stock > 0 && row.stock_g <= row.min_stock;
    const expiring = row.stock_g > 0 && days !== null && days <= EXPIRY_DAYS;
    if (!low && !expiring) continue;
    wanted.set(row.id, { ...row, days, origin: low ? 'low' : 'expiry' });
  }

  return wanted;
}

// Allinea la lista allo stato della dispensa: aggiunge e toglie le voci da sola.
// Le voci scritte a mano non si toccano.
export function syncShopping(ownerId) {
  const owner = Number(ownerId);
  const wanted = wantedItems(owner);
  // Le voci scelte a mano dall'utente restano, non le tocca nessuno.
  const existing = db
    .prepare("SELECT * FROM shopping_items WHERE owner_id = ? AND food_id IS NOT NULL AND origin NOT IN ('chosen', 'menu')")
    .all(owner);
  const present = new Set();

  for (const item of existing) {
    const want = wanted.get(item.food_id);
    if (!want) {
      db.prepare('DELETE FROM shopping_items WHERE id = ? AND owner_id = ?').run(item.id, owner);
      continue;
    }
    present.add(item.food_id);
    if (item.origin !== want.origin) {
      db.prepare('UPDATE shopping_items SET origin = ? WHERE id = ? AND owner_id = ?').run(want.origin, item.id, owner);
    }
  }

  for (const [foodId, want] of wanted) {
    if (present.has(foodId)) continue;
    db.prepare('INSERT INTO shopping_items (owner_id, food_id, origin) VALUES (?, ?, ?)').run(owner, foodId, want.origin);
  }
}

function suggestedGrams(row) {
  if (!(row.min_stock > 0)) return 0;
  const missing = Math.max(row.min_stock - row.stock_g, row.min_stock);
  return Math.ceil(missing / 10) * 10;
}

export function listShopping(ownerId) {
  const owner = Number(ownerId);
  syncShopping(owner);

  const rows = db
    .prepare(`
      SELECT i.id, i.origin, i.created_at, i.food_id, i.name AS manual_name,
             f.name AS food_name, f.unit, f.min_stock, f.grams_per_piece,
             COALESCE(s.total, 0) AS stock_g,
             s.nearest_expiry
      FROM shopping_items i
      LEFT JOIN foods f ON f.id = i.food_id AND f.owner_id = i.owner_id
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total, MIN(expires_on) AS nearest_expiry
        FROM stock_lots WHERE grams > 0 AND owner_id = ? GROUP BY food_id
      ) s ON s.food_id = i.food_id
      WHERE i.owner_id = ?
      ORDER BY (i.origin = 'expiry') DESC, (i.origin = 'low') DESC, COALESCE(f.name, i.name) COLLATE NOCASE
    `)
    .all(owner, owner);

  const items = rows.map((row) => ({
    id: row.id,
    origin: row.origin,
    created_at: row.created_at,
    food_id: row.food_id,
    name: row.food_id ? row.food_name : row.manual_name,
    unit: row.unit ?? 'g',
    min_stock: row.min_stock ?? 0,
    grams_per_piece: row.grams_per_piece ?? null,
    stock_g: round(row.stock_g),
    nearest_expiry: row.nearest_expiry,
    days_to_expiry: daysUntil(row.nearest_expiry),
    suggested_g: row.food_id ? suggestedGrams(row) : 0,
  }));

  return {
    items,
    counts: {
      total: items.length,
      low: items.filter((item) => item.origin === 'low').length,
      chosen: items.filter((item) => item.origin === 'chosen' || item.origin === 'menu').length,
      expiry: items.filter((item) => item.origin === 'expiry').length,
      manual: items.filter((item) => item.origin === 'manual').length,
    },
  };
}

// Aggiunge un alimento del tuo elenco alla lista, per scelta tua.
export function addFoodItem(ownerId, body) {
  const owner = Number(ownerId);
  const foodId = Number(body.foodId);
  if (!foodId) throw badRequest('Scegli un alimento');

  const food = db.prepare('SELECT id, name FROM foods WHERE id = ? AND owner_id = ?').get(foodId, owner);
  if (!food) throw notFound('Alimento non trovato');

  const existing = db.prepare('SELECT id FROM shopping_items WHERE food_id = ? AND owner_id = ?').get(foodId, owner);
  if (existing) return { added: false, id: existing.id };

  const info = db
    .prepare("INSERT INTO shopping_items (owner_id, food_id, origin) VALUES (?, ?, 'chosen')")
    .run(owner, foodId);
  return { added: true, id: Number(info.lastInsertRowid) };
}

export function addManualItem(ownerId, body) {
  const owner = Number(ownerId);
  const name = toText(body.name);
  if (!name) throw badRequest('Scrivi cosa devi comprare');
  if (name.length > 80) throw badRequest('Il nome è troppo lungo');

  const existing = db
    .prepare("SELECT id FROM shopping_items WHERE owner_id = ? AND food_id IS NULL AND name = ? COLLATE NOCASE")
    .get(owner, name);
  if (existing) return { added: false, id: existing.id };

  const info = db
    .prepare("INSERT INTO shopping_items (owner_id, food_id, name, origin) VALUES (?, NULL, ?, 'manual')")
    .run(owner, name);
  return { added: true, id: Number(info.lastInsertRowid) };
}

// Toglie una voce dalla lista senza registrare nessun acquisto.
export function removeItem(ownerId, id) {
  const owner = Number(ownerId);
  const item = db.prepare('SELECT id FROM shopping_items WHERE id = ? AND owner_id = ?').get(Number(id), owner);
  if (!item) throw notFound('Voce non trovata');
  db.prepare('DELETE FROM shopping_items WHERE id = ? AND owner_id = ?').run(item.id, owner);
  return { id: item.id };
}

// Spunta: registra l'acquisto in dispensa e toglie la voce dalla lista.
// Una voce scritta a mano diventa un alimento nuovo.
export function buyItem(ownerId, id, body) {
  const owner = Number(ownerId);
  const item = db.prepare('SELECT * FROM shopping_items WHERE id = ? AND owner_id = ?').get(Number(id), owner);
  if (!item) throw notFound('Voce non trovata');

  const grams = toNumber(body.grams);
  if (grams === null || grams <= 0) throw badRequest('Inserisci i grammi acquistati');

  if (!item.food_id) {
    const name = item.name;
    const existing = db.prepare('SELECT id, unit FROM foods WHERE name = ? COLLATE NOCASE AND owner_id = ?').get(name, owner);
    const foodId = existing ? existing.id : insertFood(owner, { name, unit: 'g', source: 'manual' });
    insertLot(owner, foodId, { grams, expiresOn: body.expiresOn });
    db.prepare('DELETE FROM shopping_items WHERE id = ? AND owner_id = ?').run(item.id, owner);
    return { bought: { name, unit: existing?.unit ?? 'g', grams } };
  }

  const food = db.prepare('SELECT name, unit FROM foods WHERE id = ? AND owner_id = ?').get(item.food_id, owner);
  if (!food) throw notFound('Alimento non trovato');

  insertLot(owner, item.food_id, { grams, expiresOn: body.expiresOn });
  db.prepare('DELETE FROM shopping_items WHERE id = ? AND owner_id = ?').run(item.id, owner);

  return { bought: { name: food.name, unit: food.unit, grams } };
}
