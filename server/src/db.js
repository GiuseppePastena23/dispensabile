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
db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));

// Aggiunge una colonna alle tabelle già create nelle versioni precedenti.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((row) => row.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

ensureColumn('diary_entries', 'missing_g', 'REAL NOT NULL DEFAULT 0');

// Prezzo di ogni prodotto comprato: 0 quando non lo so.
ensureColumn('expense_items', 'price_cents', 'INTEGER NOT NULL DEFAULT 0');

// Tag dei pasti: per quali pasti va bene un alimento.
ensureColumn('foods', 'tags', 'TEXT');

// Categoria dell'alimento: proteico, carboidrato, contorno, ecc.
ensureColumn('foods', 'category', 'TEXT');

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
      food_id    INTEGER REFERENCES foods (id) ON DELETE CASCADE,
      name       TEXT,
      origin     TEXT    NOT NULL DEFAULT 'low',
      created_at TEXT    NOT NULL DEFAULT (datetime('now')),
      CHECK (food_id IS NOT NULL OR name IS NOT NULL)
    );
    INSERT INTO shopping_items_new (id, food_id, name, origin, created_at)
      SELECT id, food_id, NULL, origin, created_at FROM shopping_items;
    DROP TABLE shopping_items;
    ALTER TABLE shopping_items_new RENAME TO shopping_items;
    CREATE UNIQUE INDEX IF NOT EXISTS shopping_items_food_idx
      ON shopping_items (food_id) WHERE food_id IS NOT NULL;
  `);
}

migrateShoppingItems();

function migrateDiaryEntries() {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'diary_entries'").get();
  if (!row || !String(row.sql ?? '').includes('ON DELETE SET NULL')) return;

  db.exec(`
    CREATE TABLE diary_entries_new (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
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
    INSERT INTO diary_entries_new (id, day, meal, name, source, food_id, recipe_id, grams, consumed_g, missing_g, stock_taken, template_id, created_at)
      SELECT id, day, meal, name, source, food_id, recipe_id, grams, consumed_g, missing_g, stock_taken, template_id, created_at FROM diary_entries;
    DROP TABLE diary_entries;
    ALTER TABLE diary_entries_new RENAME TO diary_entries;
    CREATE INDEX IF NOT EXISTS diary_entries_day_idx ON diary_entries (day, meal);
  `);
}

migrateDiaryEntries();

function loadSeed() {
  const row = db.prepare('SELECT COUNT(*) AS n FROM foods').get();
  if (row.n > 0) return 0;

  const insert = db.prepare(`
          INSERT INTO foods (name, brand, unit, grams_per_piece, kcal, protein, carbs, sugars,
                       fat, saturated_fat, fiber, salt, source, min_stock, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const f of seedFoods) {
      insert.run(
        f.name, null, f.unit ?? 'g', f.gramsPerPiece ?? null,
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

const seeded = loadSeed();
if (seeded > 0) console.log(`Seed: inseriti ${seeded} alimenti base`);

// Stima la categoria degli alimenti che non ce l'hanno (anche quelli già salvati).
function fillCategories() {
  const rows = db.prepare("SELECT id, name, kcal, protein, carbs, fat FROM foods WHERE category IS NULL OR category = ''").all();
  const update = db.prepare('UPDATE foods SET category = ? WHERE id = ?');
  for (const row of rows) update.run(estimateCategory(row), row.id);
}

fillCategories();
