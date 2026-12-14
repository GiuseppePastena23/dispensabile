import { db } from './db.js';
import { guessTags, normalizeTags } from './tags.js';
import { estimateCategory, normalizeCategory } from './categories.js';
import { badRequest, daysUntil, round, toNumber, toText, today } from './util.js';

export function loadFood(ownerId, id) {
  const owner = Number(ownerId);
  const food = db.prepare('SELECT * FROM foods WHERE id = ? AND owner_id = ?').get(Number(id), owner);
  if (!food) return null;

  const lots = db
    .prepare(
      'SELECT * FROM stock_lots WHERE food_id = ? AND owner_id = ? ORDER BY (expires_on IS NULL), expires_on, created_at',
    )
    .all(food.id, owner);

  const stock = lots.reduce((sum, lot) => sum + lot.grams, 0);
  const nearest = lots.map((lot) => lot.expires_on).filter(Boolean).sort()[0] ?? null;

  return {
    ...food,
    micros: food.micros ? JSON.parse(food.micros) : null,
    lots,
    stock_g: round(stock),
    lot_count: lots.filter((lot) => lot.grams > 0).length,
    nearest_expiry: nearest,
    days_to_expiry: daysUntil(nearest),
  };
}

export function listFoods(ownerId, query) {
  const owner = Number(ownerId);
  const rows = db
    .prepare(`
      SELECT f.*,
             COALESCE(s.total, 0) AS stock_g,
             COALESCE(s.lots, 0)    AS lot_count,
             s.nearest_expiry       AS nearest_expiry
      FROM foods f
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total, COUNT(*) AS lots, MIN(expires_on) AS nearest_expiry
        FROM stock_lots WHERE grams > 0 AND owner_id = ? GROUP BY food_id
      ) s ON s.food_id = f.id
      WHERE f.owner_id = ?
      ORDER BY f.name COLLATE NOCASE
    `)
    .all(owner, owner);

  return rows
    .map((row) => ({
      ...row,
      micros: row.micros ? JSON.parse(row.micros) : null,
      days_to_expiry: daysUntil(row.nearest_expiry),
    }))
    .filter((row) => {
      if (!query) return true;
      const haystack = `${row.name} ${row.brand ?? ''} ${row.barcode ?? ''}`.toLowerCase();
      return haystack.includes(query.toLowerCase());
    });
}

export function insertFood(ownerId, body) {
  const owner = Number(ownerId);
  const name = toText(body.name);
  if (!name) throw badRequest('Il nome è obbligatorio');

  if (body.barcode) {
    const existing = db
      .prepare('SELECT id FROM foods WHERE barcode = ? AND owner_id = ?')
      .get(String(body.barcode), owner);
    if (existing) return existing.id;
  }

  const info = db
    .prepare(`
      INSERT INTO foods (owner_id, name, brand, barcode, unit, grams_per_piece, kcal, protein, carbs, sugars,
                         fat, saturated_fat, fiber, salt, micros, category, source, min_stock, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      owner,
      name,
      toText(body.brand),
      toText(body.barcode),
      toText(body.unit) ?? 'g',
      toNumber(body.gramsPerPiece),
      toNumber(body.kcal),
      toNumber(body.protein),
      toNumber(body.carbs),
      toNumber(body.sugars),
      toNumber(body.fat),
      toNumber(body.saturatedFat),
      toNumber(body.fiber),
      toNumber(body.salt),
      body.micros ? JSON.stringify(body.micros) : null,
      normalizeCategory(body.category) ?? estimateCategory({ name, kcal: toNumber(body.kcal), protein: toNumber(body.protein), carbs: toNumber(body.carbs), fat: toNumber(body.fat) }),
      toText(body.source) ?? 'manual',
      toNumber(body.minStock) ?? 0,
      normalizeTags(body.tags) ?? guessTags(name),
    );

  return Number(info.lastInsertRowid);
}

export function insertLot(ownerId, foodId, body) {
  const owner = Number(ownerId);
  const grams = toNumber(body.grams);
  if (grams === null || grams < 0) throw badRequest('Inserisci i grammi');
  if (grams === 0) throw badRequest('Inserisci i grammi acquistati');

  const initial = toNumber(body.initialGrams) ?? grams;

  const info = db
    .prepare(`
      INSERT INTO stock_lots (owner_id, food_id, grams, initial_grams, expires_on, bought_on, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(owner, foodId, grams, initial, toText(body.expiresOn), toText(body.boughtOn) ?? today(), toText(body.note));

  return Number(info.lastInsertRowid);
}

// Scala i lotti con la scadenza più vicina. Restituisce quanto hai preso e quanto mancava.
export function consumeFood(ownerId, foodId, grams) {
  const owner = Number(ownerId);
  const lots = db
    .prepare(`
      SELECT id, grams FROM stock_lots
      WHERE food_id = ? AND owner_id = ? AND grams > 0
      ORDER BY (expires_on IS NULL), expires_on, created_at
    `)
    .all(foodId, owner);

  let left = grams;
  let used = 0;
  const update = db.prepare('UPDATE stock_lots SET grams = ? WHERE id = ? AND owner_id = ?');
  const remove = db.prepare('DELETE FROM stock_lots WHERE id = ? AND owner_id = ?');

  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(lot.grams, left);
    const rest = round(lot.grams - take);
    if (rest <= 0.001) remove.run(lot.id, owner);
    else update.run(rest, lot.id, owner);
    left = round(left - take);
    used += take;
  }

  return { consumed: round(used), missing: round(Math.max(0, left)) };
}

// Rimette in dispensa una quantità già consumata, per esempio quando annulli un pasto.
export function restoreFood(ownerId, foodId, grams, note) {
  if (!foodId || !(grams > 0)) return;
  const owner = Number(ownerId);
  const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(Number(foodId), owner);
  if (!food) return;
  db.prepare(`
    INSERT INTO stock_lots (owner_id, food_id, grams, initial_grams, expires_on, bought_on, note)
    VALUES (?, ?, ?, ?, NULL, ?, ?)
  `).run(owner, foodId, grams, grams, today(), note ?? 'ripristino');
}
