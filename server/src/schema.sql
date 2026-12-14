-- Account: l'amministratore e l'utente che usa l'app.
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  salt       TEXT    NOT NULL,
  hash       TEXT    NOT NULL,
  role       TEXT    NOT NULL DEFAULT 'user',
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Ogni dato appartiene a un utente. Nessuna riga è condivisa fra account.
CREATE TABLE IF NOT EXISTS foods (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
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
  tags           TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS foods_barcode_idx
  ON foods (owner_id, barcode) WHERE barcode IS NOT NULL AND barcode <> '';
CREATE INDEX IF NOT EXISTS foods_owner_idx ON foods (owner_id);

CREATE TABLE IF NOT EXISTS stock_lots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  food_id       INTEGER NOT NULL REFERENCES foods (id) ON DELETE CASCADE,
  grams         REAL    NOT NULL,
  initial_grams REAL    NOT NULL,
  expires_on    TEXT,
  bought_on     TEXT,
  note          TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS stock_lots_food_idx ON stock_lots (food_id, expires_on);
CREATE INDEX IF NOT EXISTS stock_lots_owner_idx ON stock_lots (owner_id);

-- Ricetta: ingredienti in grammi e resa in grammi (quanto pesa il piatto finito).
CREATE TABLE IF NOT EXISTS recipes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  note       TEXT,
  yield_g    REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS recipes_owner_idx ON recipes (owner_id);

CREATE TABLE IF NOT EXISTS recipe_items (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id            INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipe_id           INTEGER NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
  food_id             INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  component_recipe_id INTEGER REFERENCES recipes (id) ON DELETE CASCADE,
  grams               REAL    NOT NULL,
  CHECK ((food_id IS NOT NULL) <> (component_recipe_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS recipe_items_recipe_idx ON recipe_items (recipe_id);
CREATE INDEX IF NOT EXISTS recipe_items_component_idx ON recipe_items (component_recipe_id);
CREATE INDEX IF NOT EXISTS recipe_items_owner_idx ON recipe_items (owner_id);

-- Diario: una riga per ogni componente del pasto.
CREATE TABLE IF NOT EXISTS diary_entries (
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

CREATE INDEX IF NOT EXISTS diary_entries_day_idx ON diary_entries (day, meal);
CREATE INDEX IF NOT EXISTS diary_entries_owner_idx ON diary_entries (owner_id, day);

-- Pasto ricorrente: per ora uno solo, la colazione.
CREATE TABLE IF NOT EXISTS meal_templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  meal       TEXT    NOT NULL DEFAULT 'colazione',
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS meal_templates_owner_meal_idx ON meal_templates (owner_id, meal);

CREATE TABLE IF NOT EXISTS meal_template_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  template_id INTEGER NOT NULL REFERENCES meal_templates (id) ON DELETE CASCADE,
  food_id     INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  recipe_id   INTEGER REFERENCES recipes (id) ON DELETE CASCADE,
  grams       REAL    NOT NULL,
  CHECK ((food_id IS NOT NULL) <> (recipe_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS meal_template_items_owner_idx ON meal_template_items (owner_id);

-- Lista della spesa: le voci nascono da sole dalle soglie e dalle scadenze,
-- oppure le scrivi a mano (food_id vuoto, name compilato).
CREATE TABLE IF NOT EXISTS shopping_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  food_id    INTEGER REFERENCES foods (id) ON DELETE CASCADE,
  name       TEXT,
  origin     TEXT    NOT NULL DEFAULT 'low',
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (food_id IS NOT NULL OR name IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS shopping_items_food_idx
  ON shopping_items (owner_id, food_id) WHERE food_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shopping_items_owner_idx ON shopping_items (owner_id);

-- Foto dei piatti: una per pasto e utente.
CREATE TABLE IF NOT EXISTS meal_photos (
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  meal       TEXT NOT NULL,
  file       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_id, day, meal)
);

CREATE TABLE IF NOT EXISTS water_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day        TEXT    NOT NULL,
  ml         REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS water_logs_day_idx ON water_logs (day);
CREATE INDEX IF NOT EXISTS water_logs_owner_idx ON water_logs (owner_id, day);

-- Peso: un valore al giorno per utente.
CREATE TABLE IF NOT EXISTS weight_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day        TEXT    NOT NULL,
  kg         REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (owner_id, day)
);

-- Impostazioni: obiettivo acqua, profilo, target, ecc. Separate per utente.
-- owner_id 0 è riservato alle impostazioni globali (chiavi VAPID).
CREATE TABLE IF NOT EXISTS settings (
  owner_id INTEGER NOT NULL DEFAULT 0,
  key      TEXT    NOT NULL,
  value    TEXT    NOT NULL,
  PRIMARY KEY (owner_id, key)
);

-- Menu proposto per pranzo e cena: una riga per pasto, giorno e utente.
CREATE TABLE IF NOT EXISTS menu_plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day        TEXT    NOT NULL,
  meal       TEXT    NOT NULL,
  items      TEXT    NOT NULL,
  kcal       REAL    NOT NULL,
  protein    REAL    NOT NULL,
  carbs      REAL    NOT NULL,
  fat        REAL    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS menu_plans_day_meal_idx ON menu_plans (owner_id, day, meal);

-- Iscrizioni alle notifiche push: un dispositivo per riga.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint   TEXT    NOT NULL,
  p256dh     TEXT    NOT NULL,
  auth       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (owner_id, endpoint)
);

-- Gettoni brevi per le richieste: 15 minuti. In tabella c'è solo lo SHA-256.
CREATE TABLE IF NOT EXISTS access_tokens (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Gettoni lunghi per rinnovare l'accesso: 30 giorni. In tabella c'è solo lo SHA-256.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Segna i giorni in cui la colazione automatica è già stata aggiunta.
CREATE TABLE IF NOT EXISTS breakfast_runs (
  owner_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day         TEXT NOT NULL,
  template_id INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_id, day)
);

-- Segna quando un pasto ricorrente è già stato applicato in un giorno.
CREATE TABLE IF NOT EXISTS template_runs (
  owner_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day         TEXT    NOT NULL,
  template_id INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_id, day, template_id)
);

-- Budget della spesa: importo del mese e quanto era già speso all'inizio.
-- I soldi si salvano in centesimi, così le somme non perdono precisione.
CREATE TABLE IF NOT EXISTS budgets (
  owner_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  month        TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL,
  start_cents  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, month)
);

-- Spese della spesa: uno scontrino o una spesa scritta a mano.
CREATE TABLE IF NOT EXISTS expenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day          TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL,
  store        TEXT,
  category     TEXT    NOT NULL DEFAULT 'food',
  note         TEXT,
  source       TEXT    NOT NULL DEFAULT 'manual',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS expenses_day_idx ON expenses (day);
CREATE INDEX IF NOT EXISTS expenses_owner_idx ON expenses (owner_id, day);

-- Cosa è stato comprato: una riga per prodotto dello scontrino.
CREATE TABLE IF NOT EXISTS expense_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expense_id  INTEGER NOT NULL REFERENCES expenses (id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  price_cents INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS expense_items_expense_idx ON expense_items (expense_id);
CREATE INDEX IF NOT EXISTS expense_items_owner_idx ON expense_items (owner_id);

-- Registro delle azioni sensibili (accessi, amministrazione, backup).
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   INTEGER,
  action     TEXT    NOT NULL,
  detail     TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Segnalibri di migrazione (per esempio: gettoni già salvati come hash).
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
