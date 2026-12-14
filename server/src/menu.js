import { db } from './db.js';
import { addEntry, breakfastTemplate, listDay } from './diary.js';
import { syncShopping } from './shopping.js';
import { targetState } from './health.js';
import { readSetting, writeSetting } from './settings.js';
import { allowedFor, tagsOf } from './tags.js';
import { categoryOf } from './categories.js';
import { badRequest, checkDay, round, toDay, toNumber } from './util.js';

export const MEALS = ['colazione', 'pranzo', 'cena', 'spuntino'];

// Quanto pesa ogni pasto sulla giornata, prima di togliere i pasti spenti.
const SHARE = { colazione: 0.25, pranzo: 0.35, cena: 0.3, spuntino: 0.1 };
const REPEAT_DAYS = 7;

// Impostazioni della generazione. Le salva l'utente dalla pagina del menu.
export const DEFAULT_MENU = {
  meals: [...MEALS],
  proteinMin: 30,
  proteinMax: 40,
  preferStock: true,
  useBreakfast: true,
  maxRepeat: 2,
};

// Le categorie che il menu può usare per costruire un pasto.
const POOL_FOR = { protein: 'protein', carb: 'carb', veg: 'veg', fat: 'fat', dairy: 'dairy', fruit: 'fruit', nuts: 'nuts' };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value, step) {
  return Math.round(value / step) * step;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// --- Impostazioni ---------------------------------------------------------

export function menuSettings(ownerId) {
  const saved = readSetting(ownerId, 'menu', DEFAULT_MENU);
  const list = Array.isArray(saved.meals) ? saved.meals : MEALS;
  const meals = MEALS.filter((meal) => list.includes(meal));
  const proteinMin = clamp(toNumber(saved.proteinMin) ?? DEFAULT_MENU.proteinMin, 0, 200);
  const proteinMax = clamp(toNumber(saved.proteinMax) ?? DEFAULT_MENU.proteinMax, proteinMin, 300);

  return {
    meals: meals.length > 0 ? meals : [...MEALS],
    proteinMin,
    proteinMax,
    preferStock: saved.preferStock !== false,
    useBreakfast: saved.useBreakfast !== false,
    maxRepeat: clamp(toNumber(saved.maxRepeat) ?? DEFAULT_MENU.maxRepeat, 1, 7),
  };
}

export function saveMenuSettings(ownerId, body) {
  const current = menuSettings(ownerId);
  const list = Array.isArray(body.meals) ? body.meals : current.meals;
  const meals = MEALS.filter((meal) => list.includes(meal));
  if (meals.length === 0) throw badRequest('Tieni almeno un pasto');

  const proteinMin = clamp(toNumber(body.proteinMin) ?? current.proteinMin, 0, 200);
  const proteinMax = clamp(toNumber(body.proteinMax) ?? current.proteinMax, proteinMin, 300);

  const next = {
    meals,
    proteinMin,
    proteinMax,
    preferStock: body.preferStock === undefined ? current.preferStock : Boolean(body.preferStock),
    useBreakfast: body.useBreakfast === undefined ? current.useBreakfast : Boolean(body.useBreakfast),
    maxRepeat: clamp(toNumber(body.maxRepeat) ?? current.maxRepeat, 1, 7),
  };

  writeSetting(ownerId, 'menu', next);
  return next;
}

// --- Ruoli degli alimenti -------------------------------------------------

// Che cosa è un alimento: uso la categoria salvata (o stimata).
function kind(food) {
  if (!(food.kcal > 0)) return null;
  return POOL_FOR[categoryOf(food)] ?? null;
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

// Prima la dispensa, poi l'archivio.
function pickFrom(list, preferStock) {
  if (list.length === 0) return null;
  if (preferStock) {
    const stocked = list.filter((food) => (food.stock_g ?? 0) > 0);
    if (stocked.length > 0) return pick(stocked);
  }
  return pick(list);
}

function item(food, role, grams) {
  const factor = grams / 100;
  return {
    foodId: food.id,
    name: food.name,
    unit: food.unit,
    role,
    category: categoryOf(food),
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

// --- Costruzione dei pasti ------------------------------------------------

// Pranzo e cena: proteine, verdura, grassi e carboidrati per arrivare al target.
function buildMain(pool, goal, settings) {
  const protein = pickFrom(pool.protein, settings.preferStock);
  const carb = pickFrom(pool.carb, settings.preferStock);
  if (!protein || !carb) return null;

  const items = [];
  const proteinGrams = clamp(
    roundTo((goal.protein * 0.85) / ((protein.protein ?? 1) / 100), 10),
    60,
    300,
  );
  items.push(item(protein, 'protein', proteinGrams));

  const veg = pickFrom(pool.veg, settings.preferStock);
  if (veg) items.push(item(veg, 'veg', 150));

  const fatFood = pickFrom(pool.fat, settings.preferStock);
  const fatSoFar = items.reduce((sum, row) => sum + row.fat, 0);
  if (fatFood && fatSoFar < goal.fat) {
    const grams = clamp(roundTo((goal.fat - fatSoFar) / ((fatFood.fat ?? 1) / 100), 5), 5, 40);
    items.push(item(fatFood, 'fat', grams));
  }

  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  const carbGrams = clamp(roundTo((goal.kcal - used) / ((carb.kcal ?? 1) / 100), 5), 20, 300);
  items.push(item(carb, 'carb', carbGrams));

  return totals(items);
}

// Colazione: latticino, frutta e un carboidrato che chiude il conto.
function buildBreakfast(pool, goal, settings) {
  if (pool.carb.length === 0) return null;
  if (pool.dairy.length === 0 && pool.protein.length === 0) return null;

  const items = [];
  const dairy = pickFrom(pool.dairy, settings.preferStock);
  if (dairy) {
    const grams = dairy.grams_per_piece
      ? clamp(roundTo(dairy.grams_per_piece, 10), 60, 250)
      : 200;
    items.push(item(dairy, 'dairy', grams));
  } else {
    items.push(item(pickFrom(pool.protein, settings.preferStock), 'protein', 100));
  }

  const fruit = pickFrom(pool.fruit, settings.preferStock);
  if (fruit) items.push(item(fruit, 'fruit', 150));

  const nuts = pickFrom(pool.nuts, settings.preferStock);
  if (nuts) items.push(item(nuts, 'nuts', 10));

  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  const carb = pickFrom(pool.carb, settings.preferStock);
  const carbGrams = clamp(roundTo((goal.kcal - used) / ((carb.kcal ?? 1) / 100), 5), 20, 200);
  items.push(item(carb, 'carb', carbGrams));

  return totals(items);
}

// Spuntino: una cosa sola, leggera.
function buildSnack(pool, goal, settings) {
  const items = [];

  const fruit = pickFrom(pool.fruit, settings.preferStock);
  if (fruit) {
    items.push(item(fruit, 'fruit', clamp(roundTo(goal.kcal / ((fruit.kcal ?? 1) / 100), 10), 50, 300)));
  } else {
    const dairy = pickFrom(pool.dairy, settings.preferStock);
    if (dairy) {
      items.push(item(dairy, 'dairy', clamp(roundTo(goal.kcal / ((dairy.kcal ?? 1) / 100), 10), 50, 300)));
    } else {
      const nuts = pickFrom(pool.nuts, settings.preferStock);
      if (nuts) {
        items.push(item(nuts, 'nuts', clamp(roundTo(goal.kcal / ((nuts.kcal ?? 1) / 100), 5), 10, 60)));
      } else {
        const carb = pickFrom(pool.carb, settings.preferStock);
        if (!carb) return null;
        items.push(item(carb, 'carb', clamp(roundTo(goal.kcal / ((carb.kcal ?? 1) / 100), 5), 20, 150)));
      }
    }
  }

  // Con la frutta da sola non arrivo al target: aggiungo yogurt o altra frutta.
  const used = items.reduce((sum, row) => sum + row.kcal, 0);
  if (used < goal.kcal * 0.75) {
    const extra = [...pool.dairy, ...pool.fruit].find(
      (food) => !items.some((row) => row.foodId === food.id),
    );
    if (extra) {
      const grams = clamp(roundTo((goal.kcal - used) / ((extra.kcal ?? 1) / 100), 10), 10, 200);
      items.push(item(extra, kind(extra) ?? 'extra', grams));
    }
  }

  return totals(items);
}

// Quanto è lontano un piano dal target. Più basso è, meglio è.
function score(plan, goal, settings, meal) {
  const kcalErr = Math.abs(plan.kcal - goal.kcal) / Math.max(goal.kcal, 1);
  const fatErr = Math.abs(plan.fat - goal.fat) / Math.max(goal.fat, 1);

  let proteinErr;
  if (meal === 'pranzo' || meal === 'cena') {
    if (plan.protein < settings.proteinMin) {
      proteinErr = (settings.proteinMin - plan.protein) / Math.max(settings.proteinMin, 1);
    } else if (plan.protein > settings.proteinMax) {
      proteinErr = (plan.protein - settings.proteinMax) / Math.max(settings.proteinMax, 1);
    } else {
      proteinErr = 0;
    }
  } else {
    proteinErr = Math.abs(plan.protein - goal.protein) / Math.max(goal.protein, 1);
  }

  return kcalErr + fatErr * 0.6 + proteinErr * 1.5;
}

// --- Target dei pasti -----------------------------------------------------

function shares(meals) {
  const total = meals.reduce((sum, meal) => sum + SHARE[meal], 0) || 1;
  const out = {};
  for (const meal of meals) out[meal] = SHARE[meal] / total;
  return out;
}

// Calorie della colazione automatica, se è accesa.
function breakfastKcal(ownerId) {
  const template = breakfastTemplate(ownerId);
  if (!template.active) return 0;
  return template.items.reduce((sum, item) => sum + (item.macros?.kcal ?? 0), 0);
}

function mealTargets(ownerId, meal, settings, target) {
  const share = shares(settings.meals);
  let kcal = target.kcal * (share[meal] ?? 0);
  let protein = target.protein * (share[meal] ?? 0);
  let fat = target.fat * (share[meal] ?? 0);

  // La colazione automatica è già nel diario: il resto si divide su meno calorie.
  const auto = settings.useBreakfast && settings.meals.includes('colazione') ? breakfastKcal(ownerId) : 0;
  if (auto > 0 && meal !== 'colazione') {
    const others = settings.meals.filter((item) => item !== 'colazione');
    const otherShare = shares(others)[meal] ?? 0;
    const rest = Math.max(target.kcal - auto, target.kcal * 0.35);
    kcal = rest * otherShare;
    protein = target.protein * otherShare;
    fat = target.fat * otherShare;
  }

  if (meal === 'pranzo' || meal === 'cena') {
    protein = clamp(protein, settings.proteinMin, settings.proteinMax);
  }

  return { kcal: Math.round(kcal), protein: Math.round(protein), fat: Math.round(fat) };
}

// --- Stato del menu -------------------------------------------------------

export function menuState(ownerId, day) {
  const owner = Number(ownerId);
  const target = targetState(owner).active;
  const settings = menuSettings(owner);
  const rows = db.prepare('SELECT * FROM menu_plans WHERE owner_id = ? AND day = ?').all(owner, day);
  const byMeal = new Map(rows.map((row) => [row.meal, row]));
  const auto = settings.useBreakfast ? breakfastKcal(owner) : 0;

  return {
    day,
    target,
    settings,
    breakfast_kcal: Math.round(auto),
    meals: MEALS.map((meal) => {
      const row = byMeal.get(meal);
      const goal = target ? mealTargets(owner, meal, settings, target) : null;
      return {
        meal,
        enabled: settings.meals.includes(meal),
        target_kcal: goal ? (meal === 'colazione' && auto > 0 ? Math.round(auto) : goal.kcal) : null,
        target_protein: goal ? goal.protein : null,
        target_fat: goal ? goal.fat : null,
        plan: row ? { ...row, items: JSON.parse(row.items) } : null,
      };
    }),
  };
}

// Quante volte un alimento è già uscito in quel pasto negli ultimi giorni.
function recentUse(ownerId) {
  const owner = Number(ownerId);
  const since = new Date();
  since.setDate(since.getDate() - (REPEAT_DAYS - 1));

  const counts = new Map();
  for (const row of db
    .prepare('SELECT meal, items FROM menu_plans WHERE owner_id = ? AND day >= ?')
    .all(owner, toDay(since))) {
    for (const entry of JSON.parse(row.items)) {
      if (!entry.foodId) continue;
      const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(entry.foodId, owner);
      if (!food) continue;
      const key = `${row.meal}:${entry.foodId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function generatePlan(ownerId, day, meal) {
  const owner = Number(ownerId);
  checkDay(day);
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');

  const settings = menuSettings(owner);
  if (!settings.meals.includes(meal)) {
    throw badRequest('Questo pasto è spento nelle impostazioni del menu');
  }

  const target = targetState(owner).active;
  if (!target) throw badRequest('Imposta prima l\'obiettivo giornaliero nelle impostazioni');

  const goal = mealTargets(owner, meal, settings, target);

  const foods = db
    .prepare(`
      SELECT f.*, COALESCE(s.total, 0) AS stock_g
      FROM foods f
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total FROM stock_lots WHERE grams > 0 AND owner_id = ? GROUP BY food_id
      ) s ON s.food_id = f.id
      WHERE f.owner_id = ? AND f.kcal IS NOT NULL AND f.kcal > 0
    `)
    .all(owner, owner);

  // Prima scelgo alimenti non usciti troppo spesso in questo pasto.
  const counts = recentUse(owner);
  const fresh = foods.filter((food) => (counts.get(`${meal}:${food.id}`) ?? 0) < settings.maxRepeat);
  const source = fresh.length >= 4 ? fresh : foods;

  const pool = pools(source, meal);

  let best = null;
  let bestScore = Infinity;
  for (let attempt = 0; attempt < 18; attempt += 1) {
    const plan =
      meal === 'colazione'
        ? buildBreakfast(pool, goal, settings)
        : meal === 'spuntino'
          ? buildSnack(pool, goal, settings)
          : buildMain(pool, goal, settings);
    if (!plan) continue;

    const value = score(plan, goal, settings, meal);
    if (value < bestScore) {
      best = plan;
      bestScore = value;
    }
    if (bestScore <= 0.15) break;
  }

  if (!best) {
    const reason =
      meal === 'spuntino'
        ? 'Servono frutta, yogurt o frutta secca per lo spuntino'
        : meal === 'colazione'
          ? 'Servono latte o yogurt, frutta e pane o cereali per la colazione'
          : `Servono alimenti adatti a ${meal}: proteine, carboidrati e verdura`;
    throw badRequest(reason);
  }

  db.prepare(`
    INSERT INTO menu_plans (owner_id, day, meal, items, kcal, protein, carbs, fat)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, day, meal) DO UPDATE SET
      items = excluded.items, kcal = excluded.kcal, protein = excluded.protein,
      carbs = excluded.carbs, fat = excluded.fat, created_at = datetime('now')
  `).run(owner, day, meal, JSON.stringify(best.items), best.kcal, best.protein, best.carbs, best.fat);

  return { ...menuState(owner, day), generated: meal };
}

// Ingredienti di una voce del menu: alimento diretto o ingredienti della ricetta vecchia.
function entryIngredients(ownerId, entry) {
  const owner = Number(ownerId);
  if (entry.foodId) {
    const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(entry.foodId, owner);
    if (!food) return [];
    return [{ foodId: entry.foodId, grams: entry.grams }];
  }
  if (!entry.recipeId) return [];

  const recipe = db.prepare('SELECT yield_g FROM recipes WHERE id = ? AND owner_id = ?').get(entry.recipeId, owner);
  const factor = recipe && recipe.yield_g > 0 ? entry.grams / recipe.yield_g : 1;

  const rows = db
    .prepare('SELECT food_id, grams FROM recipe_items WHERE recipe_id = ? AND owner_id = ? AND food_id IS NOT NULL')
    .all(entry.recipeId, owner);
  return rows
    .map((row) => ({ foodId: row.food_id, grams: row.grams * factor }))
    .filter((part) => Boolean(db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(part.foodId, owner)));
}

// Mette in lista solo gli ingredienti del menu che non hai abbastanza in dispensa.
export function menuToShopping(ownerId, day) {
  const owner = Number(ownerId);
  checkDay(day);
  const rows = db.prepare('SELECT items FROM menu_plans WHERE owner_id = ? AND day = ?').all(owner, day);
  if (rows.length === 0) throw badRequest('Prima proponi un menu');

  syncShopping(owner);

  const need = new Map();
  for (const row of rows) {
    for (const entry of JSON.parse(row.items)) {
      for (const part of entryIngredients(owner, entry)) {
        need.set(part.foodId, (need.get(part.foodId) ?? 0) + part.grams);
      }
    }
  }

  const stock = db
    .prepare('SELECT food_id, SUM(grams) AS total FROM stock_lots WHERE owner_id = ? AND grams > 0 GROUP BY food_id')
    .all(owner);
  const have = new Map(stock.map((row) => [row.food_id, row.total]));

  let added = 0;
  for (const [foodId, grams] of need) {
    if ((have.get(foodId) ?? 0) >= grams) continue;
    const existing = db.prepare('SELECT id FROM shopping_items WHERE food_id = ? AND owner_id = ?').get(foodId, owner);
    if (existing) continue;
    db.prepare("INSERT INTO shopping_items (owner_id, food_id, origin) VALUES (?, ?, 'menu')").run(owner, foodId);
    added += 1;
  }

  return added;
}

export function applyPlan(ownerId, day, meal) {
  const owner = Number(ownerId);
  checkDay(day);
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');

  const row = db.prepare('SELECT * FROM menu_plans WHERE owner_id = ? AND day = ? AND meal = ?').get(owner, day, meal);
  if (!row) throw badRequest('Prima proponi un menu');

  let missing = 0;
  for (const entry of JSON.parse(row.items)) {
    if (entry.foodId) {
      const food = db.prepare('SELECT id FROM foods WHERE id = ? AND owner_id = ?').get(entry.foodId, owner);
      if (!food) continue;
    }
    if (entry.recipeId) {
      const recipe = db.prepare('SELECT id FROM recipes WHERE id = ? AND owner_id = ?').get(entry.recipeId, owner);
      if (!recipe) continue;
    }
    const result = addEntry(owner, {
      day,
      meal,
      foodId: entry.foodId ?? null,
      recipeId: entry.recipeId ?? null,
      grams: entry.grams,
      source: 'menu',
    });
    missing += result.missing;
  }

  return { ...listDay(owner, day), missing: round(missing) };
}
