import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedFoods } from './seed.js';
import { guessTags } from './tags.js';
import { estimateCategory } from './categories.js';

const here = dirname(fileURLToPath(import.meta.url));
export const dataDir = process.env.DATA_DIR || join(here, '..', '..', 'data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(join(dataDir, 'spesa.db'));

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

// Su un database vecchio alcuni indici citano colonne che stiamo per aggiungere:
// li salto qui e li ricreo dopo la migrazione.
function execSchema(sql) {
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
    try {
      db.exec(statement);
    } catch (error) {
      if (!/no such column|already exists/i.test(String(error.message))) throw error;
    }
  }
}

execSchema(readFileSync(join(here, 'schema.sql'), 'utf8'));

// Aggiunge una colonna alle tabelle già create nelle versioni precedenti.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((row) => row.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function tableSql(table) {
  return String(
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql ?? '',
  );
}

function firstUserId() {
  const row = db
    .prepare("SELECT id FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id LIMIT 1")
    .get();
  return row?.id ?? null;
}

// Le impostazioni passano da una chiave globale a una chiave per utente.
function migrateSettings() {
  const columns = db.prepare('PRAGMA table_info(settings)').all();
  if (columns.some((row) => row.name === 'owner_id')) return;

  const owner = firstUserId() ?? 0;
  const old = db.prepare('SELECT key, value FROM settings').all();

  db.exec('ALTER TABLE settings RENAME TO settings_old');
  db.exec(`
    CREATE TABLE settings (
      owner_id INTEGER NOT NULL DEFAULT 0,
      key      TEXT    NOT NULL,
      value    TEXT    NOT NULL,
      PRIMARY KEY (owner_id, key)
    )
  `);
  const insert = db.prepare('INSERT INTO settings (owner_id, key, value) VALUES (?, ?, ?)');
  for (const row of old) insert.run(row.key === 'vapid' ? 0 : owner, row.key, row.value);
  db.exec('DROP TABLE settings_old');
}

migrateSettings();

const OWNED_TABLES = [
  'foods',
  'stock_lots',
  'recipes',
  'recipe_items',
  'diary_entries',
  'meal_templates',
  'meal_template_items',
  'shopping_items',
  'meal_photos',
  'water_logs',
  'weight_logs',
  'menu_plans',
  'push_subscriptions',
  'breakfast_runs',
  'template_runs',
  'budgets',
  'expenses',
  'expense_items',
];

for (const table of OWNED_TABLES) {
  ensureColumn(table, 'owner_id', 'INTEGER REFERENCES users (id) ON DELETE CASCADE');
}
ensureColumn('foods', 'tags', 'TEXT');

// Vechi dati senza proprietario: li assegno al primo account disponibile.
const owner = firstUserId();
const hasOwner = owner !== null;
if (hasOwner) {
  for (const table of OWNED_TABLES) {
    db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id IS NULL`).run(owner);
  }
} else {
  // Un database vecchio può avere dati ma nessun account: le righe restano con
  // owner_id 0 finché non viene creato il primo amministratore.
  db.exec('PRAGMA foreign_keys = OFF');
}

function rebuild(table, createSql, copySql) {
  db.exec(`BEGIN`);
  try {
    db.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);
    db.exec(createSql);
    db.exec(copySql);
    db.exec(`DROP TABLE ${table}_old`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const ownerExpr = 'COALESCE(owner_id, ' + (owner ?? 0) + ')';

// Le vecchie tabelle avevano chiavi uniche globali: vanno riportate per utente,
// altrimenti due account non potrebbero avere lo stesso giorno o lo stesso pasto.
const legacy = [
  {
    table: 'weight_logs',
    stale: !tableSql('weight_logs').includes('UNIQUE (owner_id, day)'),
    create: `CREATE TABLE weight_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day TEXT NOT NULL, kg REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (owner_id, day))`,
    copy: `INSERT INTO weight_logs (id, owner_id, day, kg, created_at)
      SELECT id, ${ownerExpr}, day, kg, created_at FROM weight_logs_old`,
  },
  {
    table: 'meal_photos',
    stale: !tableSql('meal_photos').includes('PRIMARY KEY (owner_id, day, meal)'),
    create: `CREATE TABLE meal_photos (
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day TEXT NOT NULL, meal TEXT NOT NULL, file TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_id, day, meal))`,
    copy: `INSERT INTO meal_photos (owner_id, day, meal, file, created_at)
      SELECT ${ownerExpr}, day, meal, file, created_at FROM meal_photos_old`,
  },
  {
    table: 'budgets',
    stale: !tableSql('budgets').includes('PRIMARY KEY (owner_id, month)'),
    create: `CREATE TABLE budgets (
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      month TEXT NOT NULL, amount_cents INTEGER NOT NULL, start_cents INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner_id, month))`,
    copy: `INSERT INTO budgets (owner_id, month, amount_cents, start_cents)
      SELECT ${ownerExpr}, month, amount_cents, start_cents FROM budgets_old`,
  },
  {
    table: 'breakfast_runs',
    stale: !tableSql('breakfast_runs').includes('PRIMARY KEY (owner_id, day)'),
    create: `CREATE TABLE breakfast_runs (
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day TEXT NOT NULL, template_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_id, day))`,
    copy: `INSERT INTO breakfast_runs (owner_id, day, template_id, created_at)
      SELECT ${ownerExpr}, day, template_id, created_at FROM breakfast_runs_old`,
  },
  {
    table: 'template_runs',
    stale: !tableSql('template_runs').includes('PRIMARY KEY (owner_id, day, template_id)'),
    create: `CREATE TABLE template_runs (
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day TEXT NOT NULL, template_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_id, day, template_id))`,
    copy: `INSERT INTO template_runs (owner_id, day, template_id, created_at)
      SELECT ${ownerExpr}, day, template_id, created_at FROM template_runs_old`,
  },
  {
    table: 'menu_plans',
    stale: !tableSql('menu_plans').includes('UNIQUE (owner_id, day, meal)'),
    create: `CREATE TABLE menu_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day TEXT NOT NULL, meal TEXT NOT NULL, items TEXT NOT NULL,
      kcal REAL NOT NULL, protein REAL NOT NULL, carbs REAL NOT NULL, fat REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (owner_id, day, meal))`,
    copy: `INSERT INTO menu_plans (id, owner_id, day, meal, items, kcal, protein, carbs, fat, created_at)
      SELECT id, ${ownerExpr}, day, meal, items, kcal, protein, carbs, fat, created_at FROM menu_plans_old`,
  },
];

for (const item of legacy) {
  if (!item.stale) continue;
  rebuild(item.table, item.create, item.copy);
}

// Indici dipendenti da owner_id: li creo qui, dopo la migrazione delle colonne.
for (const statement of [
  'CREATE INDEX IF NOT EXISTS foods_owner_idx ON foods (owner_id)',
  'CREATE INDEX IF NOT EXISTS stock_lots_owner_idx ON stock_lots (owner_id)',
  'CREATE INDEX IF NOT EXISTS recipes_owner_idx ON recipes (owner_id)',
  'CREATE INDEX IF NOT EXISTS recipe_items_owner_idx ON recipe_items (owner_id)',
  'CREATE INDEX IF NOT EXISTS diary_entries_owner_idx ON diary_entries (owner_id, day)',
  'CREATE INDEX IF NOT EXISTS meal_template_items_owner_idx ON meal_template_items (owner_id)',
  'CREATE INDEX IF NOT EXISTS shopping_items_owner_idx ON shopping_items (owner_id)',
  'CREATE INDEX IF NOT EXISTS water_logs_owner_idx ON water_logs (owner_id, day)',
  'CREATE INDEX IF NOT EXISTS expenses_owner_idx ON expenses (owner_id, day)',
  'CREATE INDEX IF NOT EXISTS expense_items_owner_idx ON expense_items (owner_id)',
]) {
  try {
    db.exec(statement);
  } catch {
    // Indice non essenziale: la migrazione dei dati è già avvenuta.
  }
}

// Vecchi indici unici globali: li ricreo includendo il proprietario.
db.exec('DROP INDEX IF EXISTS foods_barcode_idx');
db.exec(`
  CREATE UNIQUE INDEX foods_barcode_idx
  ON foods (owner_id, barcode) WHERE barcode IS NOT NULL AND barcode <> ''
`);
db.exec('DROP INDEX IF EXISTS shopping_items_food_idx');
db.exec(`
  CREATE UNIQUE INDEX shopping_items_food_idx
  ON shopping_items (owner_id, food_id) WHERE food_id IS NOT NULL
`);
db.exec('DROP INDEX IF EXISTS menu_plans_day_meal_idx');
db.exec(`
  CREATE UNIQUE INDEX menu_plans_day_meal_idx ON menu_plans (owner_id, day, meal)
`);
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS meal_templates_owner_meal_idx ON meal_templates (owner_id, meal)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_username_nocase_idx ON users (username COLLATE NOCASE)');
} catch {
  // Duplicati storici: la migrazione manuale è documentata nel riepilogo.
}

// I gettoni sono ora salvati come hash SHA-256. Le sessioni in chiaro di una
// versione precedente vengono chiuse una volta sola.
const hashed = db.prepare("SELECT value FROM meta WHERE key = 'token_hash_v1'").get();
if (!hashed) {
  db.exec('DELETE FROM access_tokens');
  db.exec('DELETE FROM refresh_tokens');
  db.prepare("INSERT INTO meta (key, value) VALUES ('token_hash_v1', '1')").run();
}

// Riempie i tag mancanti dal nome, una volta sola.
function fillTags() {
  const rows = db.prepare('SELECT id, name FROM foods WHERE tags IS NULL').all();
  const update = db.prepare('UPDATE foods SET tags = ? WHERE id = ?');
  for (const row of rows) update.run(guessTags(row.name), row.id);
}

fillTags();

// La lista della spesa accetta anche voci scritte a mano: food_id può essere vuoto.
function migrateShoppingItems() {
  const columns = db.prepare('PRAGMA table_info(shopping_items)').all();
  const foodId = columns.find((column) => column.name === 'food_id');
  if (!foodId || !foodId.notnull) return;

  db.exec(`
    CREATE TABLE shopping_items_new (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      food_id    INTEGER REFERENCES foods (id) ON DELETE CASCADE,
      name       TEXT,
      origin     TEXT    NOT NULL DEFAULT 'low',
      created_at TEXT    NOT NULL DEFAULT (datetime('now')),
      CHECK (food_id IS NOT NULL OR name IS NOT NULL)
    );
    INSERT INTO shopping_items_new (id, owner_id, food_id, name, origin, created_at)
      SELECT id, ${ownerExpr}, food_id, NULL, origin, created_at FROM shopping_items;
    DROP TABLE shopping_items;
    ALTER TABLE shopping_items_new RENAME TO shopping_items;
    CREATE UNIQUE INDEX IF NOT EXISTS shopping_items_food_idx
      ON shopping_items (owner_id, food_id) WHERE food_id IS NOT NULL;
  `);
}

migrateShoppingItems();

function migrateDiaryEntries() {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'diary_entries'").get();
  if (!row || !String(row.sql ?? '').includes('ON DELETE SET NULL')) return;

  db.exec(`
    CREATE TABLE diary_entries_new (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      day         TEXT    NOT NULL,
      meal        TEXT    NOT NULL,
      name        TEXT    NOT NULL,
      source      TEXT    NOT NULL DEFAULT 'manual',
      food_id     INTEGER REFERENCES foods (id) ON DELETE CASCADE,
      recipe_id   INTEGER REFERENCES recipes (id) ON DELETE SET NULL,
      grams       REAL    NOT NULL,
      consumed_g  REAL    NOT NULL DEFAULT 0,
      missing_g   REAL    NOT NULL DEFAULT 0,
      stock_taken TEXT,
      template_id INTEGER,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO diary_entries_new (id, owner_id, day, meal, name, source, food_id, recipe_id, grams, consumed_g, missing_g, stock_taken, template_id, created_at)
      SELECT id, ${ownerExpr}, day, meal, name, source, food_id, recipe_id, grams, consumed_g, missing_g, stock_taken, template_id, created_at FROM diary_entries;
    DROP TABLE diary_entries;
    ALTER TABLE diary_entries_new RENAME TO diary_entries;
    CREATE INDEX IF NOT EXISTS diary_entries_day_idx ON diary_entries (day, meal);
    CREATE INDEX IF NOT EXISTS diary_entries_owner_idx ON diary_entries (owner_id, day);
  `);
}

migrateDiaryEntries();

if (!hasOwner) db.exec('PRAGMA foreign_keys = ON');

// Database creato prima degli account: il primo amministratore eredita i dati
// globali (cibo, diario, impostazioni), tranne le chiavi VAPID condivise.
export function claimLegacyData(ownerId) {
  const nuovo = Number(ownerId);
  db.exec('BEGIN');
  try {
    for (const table of OWNED_TABLES) {
      db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id IS NULL OR owner_id = 0`).run(nuovo);
    }
    db.prepare("UPDATE settings SET owner_id = ? WHERE owner_id = 0 AND key <> 'vapid'").run(nuovo);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Alimenti base per un account appena creato. Non sono condivisi fra utenti.
export function seedFoodsFor(ownerId) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM foods WHERE owner_id = ?').get(Number(ownerId)).n;
  if (count > 0) return 0;

  const insert = db.prepare(`
          INSERT INTO foods (owner_id, name, brand, unit, grams_per_piece, kcal, protein, carbs, sugars,
                       fat, saturated_fat, fiber, salt, source, min_stock, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const f of seedFoods) {
      insert.run(
        Number(ownerId), f.name, null, f.unit ?? 'g', f.gramsPerPiece ?? null,
        f.kcal, f.protein, f.carbs, f.sugars, f.fat, f.saturatedFat, f.fiber, f.salt,
        f.minStock ?? 0, guessTags(f.name),
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return seedFoods.length;
}

// Stima la categoria degli alimenti che non ce l'hanno (anche quelli già salvati).
function fillCategories() {
  const rows = db.prepare("SELECT id, name, kcal, protein, carbs, fat FROM foods WHERE category IS NULL OR category = ''").all();
  const update = db.prepare('UPDATE foods SET category = ? WHERE id = ?');
  for (const row of rows) update.run(estimateCategory(row), row.id);
}

fillCategories();
