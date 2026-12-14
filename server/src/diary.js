import { db } from './db.js';
import { consumeFood, restoreFood } from './stock.js';
import { portionNutrition, recipeById, recipeLeaves } from './recipes.js';
import { badRequest, macrosZero, notFound, round, roundMacros, toDay, toNumber, toText, today } from './util.js';

export const MEALS = ['colazione', 'pranzo', 'cena', 'spuntino'];

function checkDay(value) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00`))) {
    throw badRequest('Data non valida');
  }
  return day;
}

// Prende i grammi da uno o più ingredienti e dice quanto hai preso davvero.
function takePortion(foodId, recipeId, grams) {
  const taken = [];
  let missing = 0;
  let consumed = 0;

  if (foodId) {
    const result = consumeFood(foodId, grams);
    if (result.consumed > 0) taken.push({ foodId, grams: result.consumed });
    consumed += result.consumed;
    missing += result.missing;
  } else {
    const recipe = recipeById(recipeId);
    if (!recipe) throw badRequest('Ricetta non trovata');
    if (recipe.yield_g > 0) {
      const factor = grams / recipe.yield_g;
      for (const leaf of recipeLeaves(recipe.id)) {
        const result = consumeFood(leaf.foodId, leaf.grams * factor);
        if (result.consumed > 0) taken.push({ foodId: leaf.foodId, grams: result.consumed });
        consumed += result.consumed;
        missing += result.missing;
      }
    }
  }

  return { taken, consumed: round(consumed), missing: round(missing) };
}

export function addEntry(body) {
  const day = checkDay(body.day);
  const meal = toText(body.meal) ?? 'colazione';
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');

  const grams = toNumber(body.grams);
  if (grams === null || grams <= 0) throw badRequest('Inserisci i grammi');

  const foodId = body.foodId ? Number(body.foodId) : null;
  const recipeId = body.recipeId ? Number(body.recipeId) : null;
  if (Boolean(foodId) === Boolean(recipeId)) throw badRequest('Scegli un alimento o una ricetta');

  let name;
  if (foodId) {
    const food = db.prepare('SELECT name FROM foods WHERE id = ?').get(foodId);
    if (!food) throw badRequest('Alimento non trovato');
    name = food.name;
  } else {
    const recipe = recipeById(recipeId);
    if (!recipe) throw badRequest('Ricetta non trovata');
    name = recipe.name;
  }

  db.exec('BEGIN');
  try {
    const { taken, consumed, missing } = takePortion(foodId, recipeId, grams);
    const info = db
      .prepare(`
        INSERT INTO diary_entries (day, meal, name, source, food_id, recipe_id, grams, consumed_g, missing_g, stock_taken, template_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        day,
        meal,
        name,
        toText(body.source) ?? 'manual',
        foodId,
        recipeId,
        grams,
        consumed,
        missing,
        JSON.stringify(taken),
        body.templateId ? Number(body.templateId) : null,
      );
    db.exec('COMMIT');
    return { id: Number(info.lastInsertRowid), consumed, missing };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function deleteEntry(id) {
  const entry = db.prepare('SELECT * FROM diary_entries WHERE id = ?').get(Number(id));
  if (!entry) throw notFound('Pasto non trovato');

  const taken = entry.stock_taken ? JSON.parse(entry.stock_taken) : [];
  db.exec('BEGIN');
  try {
    for (const item of taken) restoreFood(item.foodId, item.grams, 'annullato dal diario');
    db.prepare('DELETE FROM diary_entries WHERE id = ?').run(entry.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return entry.day;
}

// Cambia i grammi di una voce: rimetto in dispensa e riprendo la nuova quantità.
export function updateEntryAmount(id, grams) {
  const entry = db.prepare('SELECT * FROM diary_entries WHERE id = ?').get(Number(id));
  if (!entry) throw notFound('Pasto non trovato');

  const amount = toNumber(grams);
  if (amount === null || amount <= 0) throw badRequest('Inserisci i grammi');

  const taken = entry.stock_taken ? JSON.parse(entry.stock_taken) : [];
  db.exec('BEGIN');
  try {
    for (const item of taken) restoreFood(item.foodId, item.grams, 'quantità modificata');
    db.prepare('DELETE FROM diary_entries WHERE id = ?').run(entry.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const result = addEntry({
    day: entry.day,
    meal: entry.meal,
    foodId: entry.food_id ?? undefined,
    recipeId: entry.recipe_id ?? undefined,
    grams: amount,
    source: entry.source,
    templateId: entry.template_id ?? undefined,
  });

  return { day: entry.day, missing: result.missing };
}

// Copia i pasti di un giorno in un altro, per esempio "come ieri".
export function copyDay(from, to) {
  const source = checkDay(from);
  const target = checkDay(to);
  if (source === target) throw badRequest('Scegli due giorni diversi');

  const rows = db.prepare('SELECT * FROM diary_entries WHERE day = ? ORDER BY id').all(source);

  for (const row of rows) {
    addEntry({
      day: target,
      meal: row.meal,
      foodId: row.food_id ?? undefined,
      recipeId: row.recipe_id ?? undefined,
      grams: row.grams,
      source: 'copy',
    });
  }

  return rows.length;
}

export function listDay(day) {
  const rows = db.prepare('SELECT * FROM diary_entries WHERE day = ? ORDER BY id').all(checkDay(day));

  const micros = {};
  const entries = rows.map((row) => {
    const nutrition = portionNutrition(row.food_id, row.recipe_id, row.grams);
    for (const [key, value] of Object.entries(nutrition.micros ?? {})) {
      micros[key] = (micros[key] ?? 0) + value;
    }
    return {
      ...row,
      stock_taken: row.stock_taken ? JSON.parse(row.stock_taken) : [],
      macros: nutrition.macros,
      micros: nutrition.micros,
      shortage: round(row.missing_g ?? 0),
    };
  });

  const totals = macrosZero();
  for (const entry of entries) {
    for (const key of Object.keys(totals)) totals[key] += entry.macros[key] ?? 0;
  }

  const microTotals = {};
  for (const [key, value] of Object.entries(micros)) microTotals[key] = round(value, 3);

  return {
    day,
    entries,
    totals: roundMacros(totals),
    micros: Object.keys(microTotals).length > 0 ? microTotals : null,
  };
}

// --- Colazione automatica -------------------------------------------------

export function ensureTemplate(meal = 'colazione') {
  const existing = db.prepare('SELECT * FROM meal_templates WHERE meal = ? ORDER BY id LIMIT 1').get(meal);
  if (existing) return existing;
  const name = meal === 'colazione' ? 'Colazione' : meal === 'pranzo' ? 'Pranzo' : meal === 'cena' ? 'Cena' : 'Spuntino';
  db.prepare('INSERT INTO meal_templates (name, meal, active) VALUES (?, ?, 1)').run(name, meal);
  return db.prepare('SELECT * FROM meal_templates WHERE meal = ? ORDER BY id LIMIT 1').get(meal);
}

export function listTemplates() {
  const meals = ['colazione', 'pranzo', 'cena', 'spuntino'];
  return meals.map((meal) => {
    const t = ensureTemplate(meal);
    return { id: t.id, name: t.name, meal: t.meal, active: Boolean(t.active) };
  });
}

export function templateFor(meal = 'colazione') {
  const template = ensureTemplate(meal);
  const items = db
    .prepare(`
      SELECT i.*, f.name AS food_name, f.unit AS food_unit, f.grams_per_piece,
             r.name AS recipe_name
      FROM meal_template_items i
      LEFT JOIN foods f ON f.id = i.food_id
      LEFT JOIN recipes r ON r.id = i.recipe_id
      WHERE i.template_id = ?
      ORDER BY i.id
    `)
    .all(template.id)
    .map((row) => ({
      id: row.id,
      kind: row.food_id ? 'food' : 'recipe',
      food_id: row.food_id,
      recipe_id: row.recipe_id,
      name: row.food_id ? row.food_name : row.recipe_name,
      unit: row.food_id ? row.food_unit : 'g',
      grams_per_piece: row.grams_per_piece ?? null,
      grams: row.grams,
      macros: portionNutrition(row.food_id, row.recipe_id, row.grams).macros,
    }));

  return {
    id: template.id,
    name: template.name,
    meal: template.meal,
    active: Boolean(template.active),
    items,
  };
}

export function breakfastTemplate() {
  return templateFor('colazione');
}

export function setTemplateActive(active, meal = 'colazione') {
  const template = ensureTemplate(meal);
  db.prepare('UPDATE meal_templates SET active = ? WHERE id = ?').run(active ? 1 : 0, template.id);
  return templateFor(meal);
}

export function addTemplateItem(body) {
  const meal = (body && body.meal) ? body.meal : 'colazione';
  const template = ensureTemplate(meal);
  const grams = toNumber(body.grams);
  if (grams === null || grams <= 0) throw badRequest('Inserisci i grammi');

  const foodId = body.foodId ? Number(body.foodId) : null;
  const recipeId = body.recipeId ? Number(body.recipeId) : null;
  if (Boolean(foodId) === Boolean(recipeId)) throw badRequest('Scegli un alimento o una ricetta');

  if (foodId && !db.prepare('SELECT id FROM foods WHERE id = ?').get(foodId)) {
    throw badRequest('Alimento non trovato');
  }
  if (recipeId && !recipeById(recipeId)) throw badRequest('Ricetta non trovata');

  db.prepare('INSERT INTO meal_template_items (template_id, food_id, recipe_id, grams) VALUES (?, ?, ?, ?)')
    .run(template.id, foodId, recipeId, grams);
  return templateFor(meal);
}

export function deleteTemplateItem(id) {
  const item = db.prepare('SELECT * FROM meal_template_items WHERE id = ?').get(Number(id));
  if (!item) throw notFound('Riga non trovata');
  const tpl = db.prepare('SELECT meal FROM meal_templates WHERE id = ?').get(item.template_id);
  db.prepare('DELETE FROM meal_template_items WHERE id = ?').run(item.id);
  return templateFor(tpl?.meal ?? 'colazione');
}

// Aggiunge la colazione del giorno una volta sola. Con force ripete il giro.
export function runBreakfast(day, force = false) {
  const todayText = today();
  if (day !== todayText) return { added: 0, skipped: 0 };

  const templates = listTemplates().filter((t) => t.active);
  let totalAdded = 0;
  let totalSkipped = 0;
  for (const t of templates) {
    const template = templateFor(t.meal);
    if (template.items.length === 0) continue;

    // Già applicato oggi: non rimetto gli alimenti che hai tolto dal diario.
    const alreadyRun = db
      .prepare('SELECT 1 FROM template_runs WHERE day = ? AND template_id = ?')
      .get(day, template.id);
    if (!force && alreadyRun) continue;

    const present = new Set(
      db
        .prepare('SELECT food_id, recipe_id FROM diary_entries WHERE day = ? AND template_id = ?')
        .all(day, template.id)
        .map((row) => `${row.food_id ?? ''}:${row.recipe_id ?? ''}`),
    );

    let added = 0;
    let skipped = 0;
    for (const item of template.items) {
      const key = `${item.food_id ?? ''}:${item.recipe_id ?? ''}`;
      if (present.has(key)) continue;

      const result = addEntry({
        day,
        meal: template.meal,
        foodId: item.food_id,
        recipeId: item.recipe_id,
        grams: item.grams,
        source: 'template',
        templateId: template.id,
      });

      if (result.consumed <= 0) {
        db.prepare('DELETE FROM diary_entries WHERE id = ?').run(result.id);
        skipped += 1;
        continue;
      }

      present.add(key);
      added += 1;
    }

    db.prepare('INSERT OR IGNORE INTO template_runs (day, template_id) VALUES (?, ?)').run(day, template.id);
    totalAdded += added;
    totalSkipped += skipped;
  }

  return { added: totalAdded, skipped: totalSkipped };
}

export { toDay };
