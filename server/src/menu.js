import { db } from './db.js';
import { addEntry, listDay } from './diary.js';
import { syncShopping } from './shopping.js';
import { targetState } from './health.js';
import { allowedFor, tagsOf } from './tags.js';
import { badRequest, checkDay, round, toDay } from './util.js';

const MEALS = ['colazione', 'pranzo', 'cena', 'spuntino'];
const SHARE = { colazione: 0.25, pranzo: 0.35, cena: 0.3, spuntino: 0.1 };
const REPEAT_LIMIT = 2;
const REPEAT_DAYS = 7;

const DAIRY = /latte|yogurt|yoghurt|kefir|skyr|ricotta|mozzarella|stracchino|philadelphia/i;
const FRUIT = /mela|banana|pera|arancia|mandarino|kiwi|fragol|uva|pesca|albicocca|prugna|melone|anguria|ananas|frutti di bosco|mirtill|limone/i;
const NUTS = /mandorle|noci|nocciole|pistacchi|arachidi|anacardi|semi di|cocco/i;
const BREAD = /pane|fette biscottate|biscotti|cereali|fiocchi|muesli|corn flakes|gallette|cracker/i;

// Che cosa è un alimento, guardando nome e valori.
function kind(food) {
  const name = String(food.name ?? '');
  const kcal = food.kcal ?? 0;
  if (!(kcal > 0)) return null;
  if (DAIRY.test(name)) return 'dairy';
  if (FRUIT.test(name)) return 'fruit';
  if (NUTS.test(name)) return 'nuts';
  if (BREAD.test(name)) return 'carb';

  const protein = food.protein ?? 0;
  const carbs = food.carbs ?? 0;
  const fat = food.fat ?? 0;
  if (fat >= 50) return 'fat';
  if (protein >= 10 && (protein * 4) / kcal >= 0.25) return 'protein';
  if (carbs >= 40) return 'carb';
  if (kcal <= 60 && carbs < 20) return 'veg';
  return null;
}

// Alimenti adatti al pasto, divisi per ruolo.
function pools(foods, meal) {
  const out = { protein: [], carb: [], veg: [], fat: [], dairy: [], fruit: [], nuts: [] };
  for (const food of foods) {
    if (!allowedFor(tagsOf(food), meal)) continue;
    const role = kind(food);
    if (role) out[role].push(food);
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

function totals(items) {
  return {
    items,
    kcal: round(items.reduce((sum, row) => sum + row.kcal, 0), 1),
    protein: round(items.reduce((sum, row) => sum + row.protein, 0), 1),
    carbs: round(items.reduce((sum, row) => sum + row.carbs, 0), 1),
    fat: round(items.reduce((sum, row) => sum + row.fat, 0), 1),
  };
}

// Pranzo e cena: proteine, verdura, grassi e carboidrati per arrivare al target.
function buildMain(pool, targetKcal, targetProtein) {
  if (pool.protein.length === 0 || pool.carb.length === 0) return null;

  const items = [];
  const protein = pick(pool.protein);
  const proteinGrams = clamp(roundTo((targetProtein * 0.6) / ((protein.protein ?? 1) / 100), 10), 60, 300);
  items.push(item(protein, 'protein', proteinGrams));

  if (pool.veg.length > 0) items.push(item(pick(pool.veg), 'veg', 150));
  if (pool.fat.length > 0) items.push(item(pick(pool.fat), 'fat', 10));

  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  const carb = pick(pool.carb);
  items.push(item(carb, 'carb', clamp(roundTo((targetKcal - used) / ((carb.kcal ?? 1) / 100), 5), 20, 300)));

  return totals(items);
}

// Colazione: latticino, frutta e un carboidrato che chiude il conto.
function buildBreakfast(pool, targetKcal) {
  if (pool.carb.length === 0) return null;
  if (pool.dairy.length === 0 && pool.protein.length === 0) return null;

  const items = [];
  if (pool.dairy.length > 0) {
    const dairy = pick(pool.dairy);
    const grams = dairy.grams_per_piece
      ? clamp(roundTo(dairy.grams_per_piece, 10), 60, 250)
      : 200;
    items.push(item(dairy, 'dairy', grams));
  } else {
    items.push(item(pick(pool.protein), 'protein', 100));
  }

  if (pool.fruit.length > 0) items.push(item(pick(pool.fruit), 'fruit', 150));
  if (pool.nuts.length > 0) items.push(item(pick(pool.nuts), 'nuts', 10));

  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  const carb = pick(pool.carb);
  items.push(item(carb, 'carb', clamp(roundTo((targetKcal - used) / ((carb.kcal ?? 1) / 100), 5), 20, 200)));

  return totals(items);
}

// Spuntino: una cosa sola, leggera.
function buildSnack(pool, targetKcal) {
  const items = [];

  if (pool.fruit.length > 0) {
    const fruit = pick(pool.fruit);
    items.push(item(fruit, 'fruit', clamp(roundTo(targetKcal / ((fruit.kcal ?? 1) / 100), 10), 50, 300)));
  } else if (pool.dairy.length > 0) {
    const dairy = pick(pool.dairy);
    items.push(item(dairy, 'dairy', clamp(roundTo(targetKcal / ((dairy.kcal ?? 1) / 100), 10), 50, 300)));
  } else if (pool.nuts.length > 0) {
    const nuts = pick(pool.nuts);
    items.push(item(nuts, 'nuts', clamp(roundTo(targetKcal / ((nuts.kcal ?? 1) / 100), 5), 10, 60)));
  } else if (pool.carb.length > 0) {
    const carb = pick(pool.carb);
    items.push(item(carb, 'carb', clamp(roundTo(targetKcal / ((carb.kcal ?? 1) / 100), 5), 20, 150)));
  } else {
    return null;
  }

  // Con la frutta da sola non arrivo al target: aggiungo yogurt o altra frutta.
  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  if (used < targetKcal * 0.75) {
    const extra = [...pool.dairy, ...pool.fruit].find(
      (food) => !items.some((row) => row.foodId === food.id),
    );
    if (extra) {
      const grams = clamp(roundTo((targetKcal - used) / ((extra.kcal ?? 1) / 100), 10), 10, 200);
      items.push(item(extra, kind(extra) ?? 'extra', grams));
    }
  }

  return totals(items);
}

// Quante volte un alimento è già uscito in quel pasto negli ultimi giorni.
function recentUse() {
  const since = new Date();
  since.setDate(since.getDate() - (REPEAT_DAYS - 1));

  const counts = new Map();
  for (const row of db.prepare('SELECT meal, items FROM menu_plans WHERE day >= ?').all(toDay(since))) {
    for (const entry of JSON.parse(row.items)) {
      if (!entry.foodId) continue;
      const key = `${row.meal}:${entry.foodId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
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
  if (!target) throw badRequest('Imposta prima l\'obiettivo giornaliero nelle impostazioni');

  const targetKcal = Math.round(target.kcal * SHARE[meal]);
  const targetProtein = Math.round(target.protein * SHARE[meal]);

  const foods = db.prepare('SELECT * FROM foods WHERE kcal IS NOT NULL AND kcal > 0').all();
  const inStock = new Set(
    db.prepare('SELECT food_id FROM stock_lots WHERE grams > 0 GROUP BY food_id').all().map((row) => row.food_id),
  );
  const stocked = foods.filter((food) => inStock.has(food.id));
  const base = stocked.length >= 6 ? stocked : foods;

  // Prima scelgo alimenti non usciti troppo spesso in questo pasto.
  const counts = recentUse();
  const fresh = base.filter((food) => (counts.get(`${meal}:${food.id}`) ?? 0) < REPEAT_LIMIT);
  const source = fresh.length >= 4 ? fresh : base;

  const pool = pools(source, meal);
  let plan = null;
  if (meal === 'colazione') plan = buildBreakfast(pool, targetKcal);
  else if (meal === 'spuntino') plan = buildSnack(pool, targetKcal);
  else plan = buildMain(pool, targetKcal, targetProtein);

  if (!plan) {
    const reason =
      meal === 'spuntino'
        ? 'Servono frutta, yogurt o frutta secca per lo spuntino'
        : meal === 'colazione'
          ? 'Servono latte o yogurt, frutta e pane o cereali per la colazione'
          : `Servono alimenti adatti a ${meal}: proteine, carboidrati e verdura`;
    throw badRequest(reason);
  }

  db.prepare(`
    INSERT INTO menu_plans (day, meal, items, kcal, protein, carbs, fat)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, meal) DO UPDATE SET
      items = excluded.items, kcal = excluded.kcal, protein = excluded.protein,
      carbs = excluded.carbs, fat = excluded.fat, created_at = datetime('now')
  `).run(day, meal, JSON.stringify(plan.items), plan.kcal, plan.protein, plan.carbs, plan.fat);

  return { ...menuState(day), generated: meal };
}

// Ingredienti di una voce del menu: alimento diretto o ingredienti della ricetta vecchia.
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
