import { db } from './db.js';
import { addEntry, listDay } from './diary.js';
import { syncShopping } from './shopping.js';
import { targetState } from './health.js';
import { recipePer100 } from './recipes.js';
import { badRequest, checkDay, round, toDay } from './util.js';

const MEALS = ['pranzo', 'cena'];
const SHARE = { pranzo: 0.35, cena: 0.3 };
const REPEAT_LIMIT = 2;
const REPEAT_DAYS = 7;

function classify(food) {
  const kcal = food.kcal ?? 0;
  const protein = food.protein ?? 0;
  const carbs = food.carbs ?? 0;
  const fat = food.fat ?? 0;
  if (kcal <= 0) return null;

  if (fat >= 50) return 'fat';
  if (protein >= 10 && (protein * 4) / kcal >= 0.25) return 'protein';
  if (carbs >= 40) return 'carb';
  if (kcal <= 60 && carbs < 20 && food.unit === 'g') return 'veg';
  return null;
}

function pools(foods) {
  const out = { protein: [], carb: [], veg: [], fat: [] };
  for (const food of foods) {
    const kind = classify(food);
    if (kind) out[kind].push(food);
  }
  return out;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value, step) {
  return Math.round(value / step) * step;
}

function item(food, role, grams) {
  const factor = grams / 100;
  return {
    foodId: food.id,
    name: food.name,
    unit: food.unit,
    role,
    grams,
    kcal: round((food.kcal ?? 0) * factor, 1),
    protein: round((food.protein ?? 0) * factor, 1),
    carbs: round((food.carbs ?? 0) * factor, 1),
    fat: round((food.fat ?? 0) * factor, 1),
  };
}

// Una ricetta è un piatto completo: una porzione che arriva al target del pasto.
function recipePlan(recipe, targetKcal) {
  const per100 = recipePer100(recipe.id);
  if (!per100 || !(per100.kcal > 0)) return null;

  const grams = clamp(roundTo((targetKcal / per100.kcal) * 100, 10), 100, 600);
  const factor = grams / 100;
  const row = {
    recipeId: recipe.id,
    name: recipe.name,
    unit: 'g',
    role: 'dish',
    grams,
    kcal: round(per100.kcal * factor, 1),
    protein: round(per100.protein * factor, 1),
    carbs: round(per100.carbs * factor, 1),
    fat: round(per100.fat * factor, 1),
  };

  return { items: [row], kcal: row.kcal, protein: row.protein, carbs: row.carbs, fat: row.fat };
}

function build(protein, carb, veg, fat, targetKcal, targetProtein) {
  const items = [];

  const proteinGrams = clamp(roundTo((targetProtein * 0.6) / (protein.protein / 100), 10), 60, 300);
  items.push(item(protein, 'protein', proteinGrams));
  if (veg) items.push(item(veg, 'veg', 150));
  if (fat) items.push(item(fat, 'fat', 10));

  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  const carbGrams = clamp(roundTo((targetKcal - used) / (carb.kcal / 100), 5), 20, 300);
  items.push(item(carb, 'carb', carbGrams));

  const kcal = round(items.reduce((sum, row) => sum + row.kcal, 0), 1);
  return {
    items,
    kcal,
    protein: round(items.reduce((sum, row) => sum + row.protein, 0), 1),
    carbs: round(items.reduce((sum, row) => sum + row.carbs, 0), 1),
    fat: round(items.reduce((sum, row) => sum + row.fat, 0), 1),
  };
}

// Quante volte la stessa coppia proteina + carboidrato è uscita negli ultimi giorni.
function recentSignatures() {
  const since = new Date();
  since.setDate(since.getDate() - (REPEAT_DAYS - 1));

  const counts = new Map();
  for (const row of db.prepare('SELECT items FROM menu_plans WHERE day >= ?').all(toDay(since))) {
    const items = JSON.parse(row.items);
    const dish = items.find((entry) => entry.role === 'dish');
    if (dish?.recipeId) {
      const key = `r${dish.recipeId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      continue;
    }

    const protein = items.find((entry) => entry.role === 'protein');
    const carb = items.find((entry) => entry.role === 'carb');
    if (!protein || !carb) continue;
    const key = `${protein.foodId}-${carb.foodId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function menuState(day) {
  const target = targetState().active;
  const rows = db.prepare('SELECT * FROM menu_plans WHERE day = ?').all(day);
  const byMeal = new Map(rows.map((row) => [row.meal, row]));

  return {
    day,
    target,
    meals: MEALS.map((meal) => {
      const row = byMeal.get(meal);
      return {
        meal,
        target_kcal: target ? Math.round(target.kcal * SHARE[meal]) : null,
        plan: row ? { ...row, items: JSON.parse(row.items) } : null,
      };
    }),
  };
}

export function generatePlan(day, meal) {
  checkDay(day);
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');

  const target = targetState().active;
  if (!target) throw badRequest('Imposta prima il target in Peso e target');

  const targetKcal = Math.round(target.kcal * SHARE[meal]);
  const targetProtein = Math.round(target.protein * SHARE[meal]);

  const foods = db.prepare('SELECT * FROM foods WHERE kcal IS NOT NULL AND kcal > 0').all();
  const inStock = new Set(
    db.prepare('SELECT food_id FROM stock_lots WHERE grams > 0 GROUP BY food_id').all().map((row) => row.food_id),
  );
  const stocked = foods.filter((food) => inStock.has(food.id));
  const pool = pools(stocked.length >= 6 ? stocked : foods);

  if (pool.protein.length === 0 || pool.carb.length === 0) {
    throw badRequest('Servono alimenti con proteine e carboidrati');
  }

  const counts = recentSignatures();
  const recipeCandidates = [];
  const comboCandidates = [];

  // Le ricette sono piatti completi: la porzione si taglia sul target del pasto.
  for (const recipe of db.prepare('SELECT id, name FROM recipes ORDER BY id').all()) {
    if ((counts.get(`r${recipe.id}`) ?? 0) >= REPEAT_LIMIT) continue;
    const plan = recipePlan(recipe, targetKcal);
    if (!plan) continue;
    if (Math.abs(plan.kcal - targetKcal) / targetKcal <= 0.1) {
      recipeCandidates.push({ plan, signature: `r${recipe.id}` });
    }
  }

  let best = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const protein = pick(pool.protein);
    const carb = pick(pool.carb);
    const signature = `${protein.id}-${carb.id}`;

    // Le prime volte evito le coppie già usate troppe volte nella settimana.
    if (attempt < 60 && (counts.get(signature) ?? 0) >= REPEAT_LIMIT) continue;

    const veg = pool.veg.length > 0 ? pick(pool.veg) : null;
    const fat = pool.fat.length > 0 ? pick(pool.fat) : null;
    const plan = build(protein, carb, veg, fat, targetKcal, targetProtein);
    const diff = Math.abs(plan.kcal - targetKcal) / targetKcal;

    if (!best || diff < best.diff) best = { plan, diff };
    if (diff <= 0.1) comboCandidates.push({ plan, signature });
  }

  if (comboCandidates.length === 0 && best) comboCandidates.push({ plan: best.plan, signature: 'fallback' });
  if (recipeCandidates.length === 0 && comboCandidates.length === 0) {
    throw badRequest('Non riesco a comporre un menu con questi alimenti');
  }

  // Metà delle volte provo una tua ricetta, se ce n'è una adatta.
  const useRecipe = recipeCandidates.length > 0 && (comboCandidates.length === 0 || Math.random() < 0.5);
  const plan = useRecipe ? pick(recipeCandidates).plan : pick(comboCandidates).plan;
  db.prepare(`
    INSERT INTO menu_plans (day, meal, items, kcal, protein, carbs, fat)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, meal) DO UPDATE SET
      items = excluded.items, kcal = excluded.kcal, protein = excluded.protein,
      carbs = excluded.carbs, fat = excluded.fat, created_at = datetime('now')
  `).run(day, meal, JSON.stringify(plan.items), plan.kcal, plan.protein, plan.carbs, plan.fat);

  return { ...menuState(day), generated: meal };
}

// Ingredienti di una voce del menu: alimento diretto o ingredienti della ricetta.
// Per una ricetta li scalo alla porzione scelta, non alla ricetta intera.
function entryIngredients(entry) {
  if (entry.foodId) return [{ foodId: entry.foodId, grams: entry.grams }];
  if (!entry.recipeId) return [];

  const recipe = db.prepare('SELECT yield_g FROM recipes WHERE id = ?').get(entry.recipeId);
  const factor = recipe && recipe.yield_g > 0 ? entry.grams / recipe.yield_g : 1;

  const rows = db
    .prepare('SELECT food_id, grams FROM recipe_items WHERE recipe_id = ? AND food_id IS NOT NULL')
    .all(entry.recipeId);
  return rows.map((row) => ({ foodId: row.food_id, grams: row.grams * factor }));
}

// Mette in lista solo gli ingredienti del menu che non hai abbastanza in dispensa.
export function menuToShopping(day) {
  checkDay(day);
  const rows = db.prepare('SELECT items FROM menu_plans WHERE day = ?').all(day);
  if (rows.length === 0) throw badRequest('Prima proponi un menu');

  // Prima allineo la lista: così non conto voci vecchie che stanno per uscire.
  syncShopping();

  const need = new Map();
  for (const row of rows) {
    for (const entry of JSON.parse(row.items)) {
      for (const part of entryIngredients(entry)) {
        need.set(part.foodId, (need.get(part.foodId) ?? 0) + part.grams);
      }
    }
  }

  const stock = db
    .prepare('SELECT food_id, SUM(grams) AS total FROM stock_lots WHERE grams > 0 GROUP BY food_id')
    .all();
  const have = new Map(stock.map((row) => [row.food_id, row.total]));

  let added = 0;
  for (const [foodId, grams] of need) {
    if ((have.get(foodId) ?? 0) >= grams) continue;
    const existing = db.prepare('SELECT id FROM shopping_items WHERE food_id = ?').get(foodId);
    if (existing) continue;
    db.prepare("INSERT INTO shopping_items (food_id, origin) VALUES (?, 'menu')").run(foodId);
    added += 1;
  }

  return added;
}

export function applyPlan(day, meal) {
  checkDay(day);
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');

  const row = db.prepare('SELECT * FROM menu_plans WHERE day = ? AND meal = ?').get(day, meal);
  if (!row) throw badRequest('Prima proponi un menu');

  let missing = 0;
  for (const entry of JSON.parse(row.items)) {
    const result = addEntry({
      day,
      meal,
      foodId: entry.foodId ?? null,
      recipeId: entry.recipeId ?? null,
      grams: entry.grams,
      source: 'menu',
    });
    missing += result.missing;
  }

  return { ...listDay(day), missing: round(missing) };
}
