import { db } from './db.js';
import { consumeFood } from './stock.js';
import { badRequest, macrosZero, notFound, round, toNumber, toText } from './util.js';

// Ho cucinato la ricetta: tolgo gli ingredienti dalla dispensa.
export function cookRecipe(ownerId, id, grams) {
  const owner = Number(ownerId);
  const recipe = db.prepare('SELECT id, name, yield_g FROM recipes WHERE id = ? AND owner_id = ?').get(Number(id), owner);
  if (!recipe) throw notFound('Ricetta non trovata');

  // Uso gli ingredienti finali: così anche le sotto-ricette vengono tolte dalla dispensa.
  const leaves = recipeLeaves(owner, recipe.id);
  if (leaves.length === 0) throw badRequest('La ricetta non ha ingredienti');

  const targetGrams = toNumber(grams) ?? recipe.yield_g;
  if (targetGrams <= 0) throw badRequest('Quantità non valida');
  const factor = targetGrams / (recipe.yield_g > 0 ? recipe.yield_g : 1);

  let consumed = 0;
  let missing = 0;
  for (const leaf of leaves) {
    const result = consumeFood(owner, leaf.foodId, leaf.grams * factor);
    consumed += result.consumed;
    missing += result.missing;
  }

  return { name: recipe.name, ingredients: leaves.length, consumed: round(consumed), missing: round(missing), grams: round(targetGrams) };
}

export function recipeById(ownerId, id) {
  return db
    .prepare('SELECT * FROM recipes WHERE id = ? AND owner_id = ?')
    .get(Number(id), Number(ownerId)) ?? null;
}

function itemRows(ownerId, recipeId) {
  return db
    .prepare(`
      SELECT i.*, f.name AS food_name, f.unit AS food_unit,
             r.name AS recipe_name
      FROM recipe_items i
      LEFT JOIN foods f ON f.id = i.food_id
      LEFT JOIN recipes r ON r.id = i.component_recipe_id
      WHERE i.recipe_id = ? AND i.owner_id = ?
      ORDER BY i.id
    `)
    .all(recipeId, Number(ownerId));
}

export function recipeItems(ownerId, recipeId) {
  const owner = Number(ownerId);
  return itemRows(owner, recipeId).map((row) => ({
    id: row.id,
    kind: row.food_id ? 'food' : 'recipe',
    food_id: row.food_id,
    recipe_id: row.component_recipe_id,
    name: row.food_id ? row.food_name : row.recipe_name,
    unit: row.food_id ? row.food_unit : 'g',
    grams: row.grams,
    macros: portionNutrition(owner, row.food_id, row.component_recipe_id, row.grams).macros,
  }));
}

// Ingredienti finali della ricetta intera, con le sotto-ricette già sciolte.
export function recipeLeaves(ownerId, recipeId, depth = 0) {
  if (depth > 5) throw badRequest('Ricetta annidata troppo in profondità');
  const owner = Number(ownerId);
  const totals = new Map();

  for (const row of itemRows(owner, recipeId)) {
    if (row.food_id) {
      const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(row.food_id, owner);
      if (!food) continue;
      totals.set(row.food_id, (totals.get(row.food_id) ?? 0) + row.grams);
      continue;
    }
    if (!row.component_recipe_id) continue;
    const nested = recipeById(owner, row.component_recipe_id);
    if (!nested || nested.yield_g <= 0) continue;
    const factor = row.grams / nested.yield_g;
    for (const leaf of recipeLeaves(owner, row.component_recipe_id, depth + 1)) {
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
export function portionNutrition(ownerId, foodId, recipeId, grams) {
  const owner = Number(ownerId);
  const macros = macrosZero();
  const micros = {};
  const amount = toNumber(grams) ?? 0;

  if (foodId) {
    const food = db.prepare('SELECT * FROM foods WHERE id = ? AND owner_id = ?').get(Number(foodId), owner);
    if (!food) return { macros, micros: null };
    addFoodValues(food, amount, macros, micros);
  } else if (recipeId) {
    const recipe = recipeById(owner, recipeId);
    if (!recipe || recipe.yield_g <= 0) return { macros, micros: null };
    const factor = amount / recipe.yield_g;
    for (const leaf of recipeLeaves(owner, recipe.id)) {
      const food = db.prepare('SELECT * FROM foods WHERE id = ? AND owner_id = ?').get(leaf.foodId, owner);
      if (!food) continue;
      addFoodValues(food, leaf.grams * factor, macros, micros);
    }
  }

  const rounded = {};
  for (const key of Object.keys(macros)) rounded[key] = round(macros[key], 1);
  return { macros: rounded, micros: Object.keys(micros).length > 0 ? micros : null };
}

export function recipePer100(ownerId, recipeId) {
  const recipe = recipeById(ownerId, recipeId);
  if (!recipe || recipe.yield_g <= 0) return macrosZero();
  return portionNutrition(ownerId, null, recipe.id, 100).macros;
}

export function loadRecipe(ownerId, id) {
  const owner = Number(ownerId);
  const recipe = recipeById(owner, id);
  if (!recipe) return null;
  const items = recipeItems(owner, recipe.id);
  return {
    ...recipe,
    items,
    item_count: items.length,
    per100: recipePer100(owner, recipe.id),
    totals: portionNutrition(owner, null, recipe.id, recipe.yield_g).macros,
    micros: portionNutrition(owner, null, recipe.id, 100).micros,
    micros_total: portionNutrition(owner, null, recipe.id, recipe.yield_g).micros,
  };
}

export function listRecipes(ownerId) {
  const owner = Number(ownerId);
  return db
    .prepare('SELECT id FROM recipes WHERE owner_id = ? ORDER BY name COLLATE NOCASE')
    .all(owner)
    .map((row) => loadRecipe(owner, row.id));
}

function normalizeItems(ownerId, recipeId, items) {
  const owner = Number(ownerId);
  if (!Array.isArray(items)) items = [];
  return items.map((item) => {
    const grams = toNumber(item.grams);
    if (grams === null || grams <= 0) throw badRequest('Ogni ingrediente deve avere i grammi');

    const foodId = item.foodId ? Number(item.foodId) : null;
    const componentId = item.recipeId ? Number(item.recipeId) : null;
    if (Boolean(foodId) === Boolean(componentId)) throw badRequest('Scegli un alimento o una ricetta per ogni riga');

    if (foodId && !db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(foodId, owner)) {
      throw badRequest('Alimento non trovato');
    }
    if (componentId) {
      if (componentId === Number(recipeId)) throw badRequest('Una ricetta non può contenere se stessa');
      if (!recipeById(owner, componentId)) throw badRequest('Ricetta non trovata');
    }

    return { foodId, componentId, grams };
  });
}

function writeItems(ownerId, recipeId, rows) {
  const owner = Number(ownerId);
  db.prepare('DELETE FROM recipe_items WHERE recipe_id = ? AND owner_id = ?').run(recipeId, owner);
  const insert = db.prepare(`
    INSERT INTO recipe_items (owner_id, recipe_id, food_id, component_recipe_id, grams)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const row of rows) insert.run(owner, recipeId, row.foodId, row.componentId, row.grams);
}

export function insertRecipe(ownerId, body) {
  const owner = Number(ownerId);
  const name = toText(body.name);
  if (!name) throw badRequest('Il nome è obbligatorio');
  const rows = normalizeItems(owner, null, body.items);
  let yieldG = toNumber(body.yieldG);
  if (yieldG === null || yieldG <= 0) yieldG = rows.reduce((sum, row) => sum + (row.grams ?? 0), 0) || 100;

  db.exec('BEGIN');
  try {
    const info = db
      .prepare('INSERT INTO recipes (owner_id, name, note, yield_g) VALUES (?, ?, ?, ?)')
      .run(owner, name, toText(body.note), yieldG);
    const id = Number(info.lastInsertRowid);
    writeItems(owner, id, rows);
    db.exec('COMMIT');
    return id;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function updateRecipe(ownerId, id, body) {
  const owner = Number(ownerId);
  const recipe = recipeById(owner, id);
  if (!recipe) throw notFound('Ricetta non trovata');

  const name = toText(body.name) ?? recipe.name;
  const rows = body.items === undefined ? null : normalizeItems(owner, recipe.id, body.items);
  const yieldG = body.yieldG === undefined ? recipe.yield_g : (toNumber(body.yieldG) ?? recipe.yield_g);
  const finalYield = yieldG > 0 ? yieldG : ((rows ? rows.reduce((sum, row) => sum + (row.grams ?? 0), 0) : 0) || recipe.yield_g);
  const note = body.note === undefined ? recipe.note : toText(body.note);

  db.exec('BEGIN');
  try {
    db.prepare("UPDATE recipes SET name = ?, note = ?, yield_g = ?, updated_at = datetime('now') WHERE id = ? AND owner_id = ?")
      .run(name, note, finalYield, recipe.id, owner);
    if (rows) writeItems(owner, recipe.id, rows);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return loadRecipe(owner, recipe.id);
}

export function deleteRecipe(ownerId, id) {
  const owner = Number(ownerId);
  const recipe = recipeById(owner, id);
  if (!recipe) throw notFound('Ricetta non trovata');

  const used = db
    .prepare(`
      SELECT r.name FROM recipe_items i JOIN recipes r ON r.id = i.recipe_id
      WHERE i.component_recipe_id = ? AND i.owner_id = ? LIMIT 1
    `)
    .get(recipe.id, owner);
  if (used) throw badRequest(`La ricetta è usata dentro "${used.name}"`);

  db.prepare('DELETE FROM recipes WHERE id = ? AND owner_id = ?').run(recipe.id, owner);
}
