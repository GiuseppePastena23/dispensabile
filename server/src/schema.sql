CREATE TABLE IF NOT EXISTS foods (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  brand          TEXT,
  barcode        TEXT,
  unit           TEXT    NOT NULL DEFAULT 'g',
  grams_per_piece REAL,
  kcal           REAL,
  protein        REAL,
  carbs          REAL,
  sugars         REAL,
  fat            REAL,
  saturated_fat  REAL,
  fiber          REAL,
  salt           REAL,
  micros         TEXT,
  category       TEXT,
  source         TEXT,
  min_stock      REAL    NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS foods_barcode_idx
  ON foods (barcode) WHERE barcode IS NOT NULL AND barcode <> '';

CREATE TABLE IF NOT EXISTS stock_lots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  food_id       INTEGER NOT NULL REFERENCES foods (id) ON DELETE CASCADE,
  grams         REAL    NOT NULL,
  initial_grams REAL    NOT NULL,
  expires_on    TEXT,
  bought_on     TEXT,
  note          TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS stock_lots_food_idx ON stock_lots (food_id, expires_on);

-- Ricetta: ingredienti in grammi e resa in grammi (quanto pesa il piatto finito).
CREATE TABLE IF NOT EXISTS recipes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  note       TEXT,
  yield_g    REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS recipe_items (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id           INTEGER NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
  food_id             INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  component_recipe_id INTEGER REFERENCES recipes (id) ON DELETE CASCADE,
  grams               REAL    NOT NULL,
  CHECK ((food_id IS NOT NULL) <> (component_recipe_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS recipe_items_recipe_idx ON recipe_items (recipe_id);
CREATE INDEX IF NOT EXISTS recipe_items_component_idx ON recipe_items (component_recipe_id);

-- Diario: una riga per ogni componente del pasto.
CREATE TABLE IF NOT EXISTS diary_entries (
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

CREATE INDEX IF NOT EXISTS diary_entries_day_idx ON diary_entries (day, meal);

-- Pasto ricorrente: per ora uno solo, la colazione.
CREATE TABLE IF NOT EXISTS meal_templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  meal       TEXT    NOT NULL DEFAULT 'colazione',
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meal_template_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES meal_templates (id) ON DELETE CASCADE,
  food_id    INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  recipe_id  INTEGER REFERENCES recipes (id) ON DELETE CASCADE,
  grams      REAL    NOT NULL,
  CHECK ((food_id IS NOT NULL) <> (recipe_id IS NOT NULL))
);

-- Lista della spesa: le voci nascono da sole dalle soglie e dalle scadenze,
-- oppure le scrivi a mano (food_id vuoto, name compilato).
CREATE TABLE IF NOT EXISTS shopping_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  food_id    INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  name       TEXT,
  origin     TEXT    NOT NULL DEFAULT 'low',
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (food_id IS NOT NULL OR name IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS shopping_items_food_idx
  ON shopping_items (food_id) WHERE food_id IS NOT NULL;

-- Acqua: una riga per ogni bicchiere o bottiglia.
CREATE TABLE IF NOT EXISTS meal_photos (
  day        TEXT NOT NULL,
  meal       TEXT NOT NULL,
  file       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, meal)
);

CREATE TABLE IF NOT EXISTS water_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,
  ml         REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS water_logs_day_idx ON water_logs (day);

-- Peso: un valore al giorno.
CREATE TABLE IF NOT EXISTS weight_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL UNIQUE,
  kg         REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Impostazioni: obiettivo acqua, profilo e target, salvati come JSON.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Menu proposto per pranzo e cena: una riga per pasto e giorno.
CREATE TABLE IF NOT EXISTS menu_plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,
  meal       TEXT    NOT NULL,
  items      TEXT    NOT NULL,
  kcal       REAL    NOT NULL,
  protein    REAL    NOT NULL,
  carbs      REAL    NOT NULL,
  fat        REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS menu_plans_day_meal_idx ON menu_plans (day, meal);

-- Iscrizioni alle notifiche push: un dispositivo per riga.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT    NOT NULL UNIQUE,
  p256dh     TEXT    NOT NULL,
  auth       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Account: l'amministratore e l'utente che usa l'app.
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT    NOT NULL UNIQUE,
  salt       TEXT    NOT NULL,
  hash       TEXT    NOT NULL,
  role       TEXT    NOT NULL DEFAULT 'user',
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Gettoni brevi per le richieste: 15 minuti.
CREATE TABLE IF NOT EXISTS access_tokens (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Gettoni lunghi per rinnovare l'accesso: 30 giorni.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Segna i giorni in cui la colazione automatica è già stata aggiunta.
CREATE TABLE IF NOT EXISTS breakfast_runs (
  day         TEXT PRIMARY KEY,
  template_id INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Segna quando un pasto ricorrente è già stato applicato in un giorno.
CREATE TABLE IF NOT EXISTS template_runs (
  day        TEXT    NOT NULL,
  template_id INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, template_id)
);

-- Budget della spesa: importo del mese e quanto era già speso all'inizio.
-- I soldi si salvano in centesimi, così le somme non perdono precisione.
CREATE TABLE IF NOT EXISTS budgets (
  month        TEXT    PRIMARY KEY,
  amount_cents INTEGER NOT NULL,
  start_cents  INTEGER NOT NULL DEFAULT 0
);

-- Spese della spesa: uno scontrino o una spesa scritta a mano.
CREATE TABLE IF NOT EXISTS expenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  day          TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL,
  store        TEXT,
  category     TEXT    NOT NULL DEFAULT 'food',
  note         TEXT,
  source       TEXT    NOT NULL DEFAULT 'manual',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS expenses_day_idx ON expenses (day);

-- Cosa è stato comprato: una riga per prodotto dello scontrino.
CREATE TABLE IF NOT EXISTS expense_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id  INTEGER NOT NULL REFERENCES expenses (id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  price_cents INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS expense_items_expense_idx ON expense_items (expense_id);
