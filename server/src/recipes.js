import { db } from './db.js';
import { consumeFood } from './stock.js';
import { badRequest, macrosZero, notFound, round, toNumber, toText } from './util.js';

// Ho cucinato la ricetta: tolgo gli ingredienti dalla dispensa.
export function cookRecipe(id, grams) {
  const recipe = db.prepare('SELECT id, name, yield_g FROM recipes WHERE id = ?').get(Number(id));
  if (!recipe) throw notFound('Ricetta non trovata');

  // Uso gli ingredienti finali: così anche le sotto-ricette vengono tolte dalla dispensa.
  const leaves = recipeLeaves(recipe.id);
  if (leaves.length === 0) throw badRequest('La ricetta non ha ingredienti');

  const targetGrams = toNumber(grams) ?? recipe.yield_g;
  if (targetGrams <= 0) throw badRequest('Quantità non valida');
  const factor = targetGrams / (recipe.yield_g > 0 ? recipe.yield_g : 1);

  let consumed = 0;
  let missing = 0;
  for (const leaf of leaves) {
    const result = consumeFood(leaf.foodId, leaf.grams * factor);
    consumed += result.consumed;
    missing += result.missing;
  }

  return { name: recipe.name, ingredients: leaves.length, consumed: round(consumed), missing: round(missing), grams: round(targetGrams) };
}

export function recipeById(id) {
  return db.prepare('SELECT * FROM recipes WHERE id = ?').get(Number(id)) ?? null;
}

function itemRows(recipeId) {
  return db
    .prepare(`
      SELECT i.*, f.name AS food_name, f.unit AS food_unit,
             r.name AS recipe_name
      FROM recipe_items i
      LEFT JOIN foods f ON f.id = i.food_id
      LEFT JOIN recipes r ON r.id = i.component_recipe_id
      WHERE i.recipe_id = ?
      ORDER BY i.id
    `)
    .all(recipeId);
}

export function recipeItems(recipeId) {
  return itemRows(recipeId).map((row) => ({
    id: row.id,
    kind: row.food_id ? 'food' : 'recipe',
    food_id: row.food_id,
    recipe_id: row.component_recipe_id,
    name: row.food_id ? row.food_name : row.recipe_name,
    unit: row.food_id ? row.food_unit : 'g',
    grams: row.grams,
    macros: portionNutrition(row.food_id, row.component_recipe_id, row.grams).macros,
  }));
}

// Ingredienti finali della ricetta intera, con le sotto-ricette già sciolte.
export function recipeLeaves(recipeId, depth = 0) {
  if (depth > 5) throw badRequest('Ricetta annidata troppo in profondità');
  const totals = new Map();

  for (const row of itemRows(recipeId)) {
    if (row.food_id) {
      const food = db.prepare('SELECT id FROM foods WHERE id = ?').get(row.food_id);
      if (!food) continue;
      totals.set(row.food_id, (totals.get(row.food_id) ?? 0) + row.grams);
      continue;
    }
    if (!row.component_recipe_id) continue;
    const nested = recipeById(row.component_recipe_id);
    if (!nested || nested.yield_g <= 0) continue;
    const factor = row.grams / nested.yield_g;
    for (const leaf of recipeLeaves(row.component_recipe_id, depth + 1)) {
      totals.set(leaf.foodId, (totals.get(leaf.foodId) ?? 0) + leaf.grams * factor);
    }
  }

  return [...totals.entries()].map(([foodId, grams]) => ({ foodId, grams: round(grams) }));
}

function addFoodValues(food, grams, macros, micros) {
  const factor = grams / 100;
  for (const key of Object.keys(macros)) macros[key] += (food[key] ?? 0) * factor;
  if (!food.micros) return;
  for (const [key, value] of Object.entries(JSON.parse(food.micros))) {
    micros[key] = (micros[key] ?? 0) + value * factor;
  }
}

// Valori di una porzione: grams di un alimento, oppure grams di una ricetta.
export function portionNutrition(foodId, recipeId, grams) {
  const macros = macrosZero();
  const micros = {};
  const amount = toNumber(grams) ?? 0;

  if (foodId) {
    const food = db.prepare('SELECT * FROM foods WHERE id = ?').get(Number(foodId));
    if (!food) return { macros, micros: null };
    addFoodValues(food, amount, macros, micros);
  } else if (recipeId) {
    const recipe = recipeById(recipeId);
    if (!recipe || recipe.yield_g <= 0) return { macros, micros: null };
    const factor = amount / recipe.yield_g;
    for (const leaf of recipeLeaves(recipe.id)) {
      const food = db.prepare('SELECT * FROM foods WHERE id = ?').get(leaf.foodId);
      if (!food) continue;
      addFoodValues(food, leaf.grams * factor, macros, micros);
    }
  }

  const rounded = {};
  for (const key of Object.keys(macros)) rounded[key] = round(macros[key], 1);
  return { macros: rounded, micros: Object.keys(micros).length > 0 ? micros : null };
}

export function recipePer100(recipeId) {
  const recipe = recipeById(recipeId);
  if (!recipe || recipe.yield_g <= 0) return macrosZero();
  return portionNutrition(null, recipe.id, 100).macros;
}

export function loadRecipe(id) {
  const recipe = recipeById(id);
  if (!recipe) return null;
  const items = recipeItems(recipe.id);
  return {
    ...recipe,
    items,
    item_count: items.length,
    per100: recipePer100(recipe.id),
    totals: portionNutrition(null, recipe.id, recipe.yield_g).macros,
    micros: portionNutrition(null, recipe.id, 100).micros,
    micros_total: portionNutrition(null, recipe.id, recipe.yield_g).micros,
  };
}

export function listRecipes() {
  return db
    .prepare('SELECT id FROM recipes ORDER BY name COLLATE NOCASE')
    .all()
    .map((row) => loadRecipe(row.id));
}

function normalizeItems(recipeId, items) {
  if (!Array.isArray(items)) items = [];
  return items.map((item) => {
    const grams = toNumber(item.grams);
    if (grams === null || grams <= 0) throw badRequest('Ogni ingrediente deve avere i grammi');

    const foodId = item.foodId ? Number(item.foodId) : null;
    const componentId = item.recipeId ? Number(item.recipeId) : null;
    if (Boolean(foodId) === Boolean(componentId)) throw badRequest('Scegli un alimento o una ricetta per ogni riga');

    if (foodId && !db.prepare('SELECT id FROM foods WHERE id = ?').get(foodId)) {
      throw badRequest('Alimento non trovato');
    }
    if (componentId) {
      if (componentId === Number(recipeId)) throw badRequest('Una ricetta non può contenere se stessa');
      if (!recipeById(componentId)) throw badRequest('Ricetta non trovata');
    }

    return { foodId, componentId, grams };
  });
}

function writeItems(recipeId, rows) {
  db.prepare('DELETE FROM recipe_items WHERE recipe_id = ?').run(recipeId);
  const insert = db.prepare(`
    INSERT INTO recipe_items (recipe_id, food_id, component_recipe_id, grams)
    VALUES (?, ?, ?, ?)
  `);
  for (const row of rows) insert.run(recipeId, row.foodId, row.componentId, row.grams);
}

export function insertRecipe(body) {
  const name = toText(body.name);
  if (!name) throw badRequest('Il nome è obbligatorio');
  const rows = normalizeItems(null, body.items);
  let yieldG = toNumber(body.yieldG);
  if (yieldG === null || yieldG <= 0) yieldG = rows.reduce((sum, row) => sum + (row.grams ?? 0), 0) || 100;

  db.exec('BEGIN');
  try {
    const info = db
      .prepare('INSERT INTO recipes (name, note, yield_g) VALUES (?, ?, ?)')
      .run(name, toText(body.note), yieldG);
    const id = Number(info.lastInsertRowid);
    writeItems(id, rows);
    db.exec('COMMIT');
    return id;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function updateRecipe(id, body) {
  const recipe = recipeById(id);
  if (!recipe) throw notFound('Ricetta non trovata');

  const name = toText(body.name) ?? recipe.name;
  const rows = body.items === undefined ? null : normalizeItems(recipe.id, body.items);
  const yieldG = body.yieldG === undefined ? recipe.yield_g : (toNumber(body.yieldG) ?? recipe.yield_g);
  const finalYield = yieldG > 0 ? yieldG : ((rows ? rows.reduce((sum, row) => sum + (row.grams ?? 0), 0) : 0) || recipe.yield_g);
  const note = body.note === undefined ? recipe.note : toText(body.note);

  db.exec('BEGIN');
  try {
    db.prepare("UPDATE recipes SET name = ?, note = ?, yield_g = ?, updated_at = datetime('now') WHERE id = ?")
      .run(name, note, finalYield, recipe.id);
    if (rows) writeItems(recipe.id, rows);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return loadRecipe(recipe.id);
}

export function deleteRecipe(id) {
  const recipe = recipeById(id);
  if (!recipe) throw notFound('Ricetta non trovata');

  const used = db
    .prepare(`
      SELECT r.name FROM recipe_items i JOIN recipes r ON r.id = i.recipe_id
      WHERE i.component_recipe_id = ? LIMIT 1
    `)
    .get(recipe.id);
  if (used) throw badRequest(`La ricetta è usata dentro "${used.name}"`);

  db.prepare('DELETE FROM recipes WHERE id = ?').run(recipe.id);
}
