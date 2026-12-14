import { db } from './db.js';
import { readSetting, writeSetting } from './settings.js';
import { badRequest, checkDay, notFound, round, toDay, toNumber, toText, today } from './util.js';

// Categorie della spesa: alimentari, casa, altro.
export const EXPENSE_CATEGORIES = ['food', 'home', 'other'];

const DEFAULT_BUDGET_CENTS = 20000;
const MAX_CENTS = 10000000;
const AVERAGE_DAYS = 60;

function checkMonth(value) {
  const month = String(value ?? '');
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw badRequest('Mese non valido');
  }
  return month;
}

export function monthOf(day) {
  return String(day ?? '').slice(0, 7);
}

// Il budget può ripartire in un giorno diverso dal primo.
export function budgetSettings(ownerId) {
  const saved = readSetting(ownerId, 'budget', { startDay: 1 });
  const day = Number(saved.startDay);
  return { startDay: Number.isInteger(day) && day >= 1 && day <= 28 ? day : 1 };
}

export function saveBudgetSettings(ownerId, body = {}) {
  const startDay = body.startDay === undefined ? budgetSettings(ownerId).startDay : Number(body.startDay);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 28) {
    throw badRequest('Scegli un giorno da 1 a 28');
  }
  writeSetting(ownerId, 'budget', { startDay });
  return { startDay };
}

function monthBefore(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return toDay(new Date(year, monthNumber - 2, 1)).slice(0, 7);
}

// Dal giorno scelto fino al giorno prima del mese dopo.
function periodOf(month, startDay) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${month}-${String(startDay).padStart(2, '0')}`;
  const to = toDay(new Date(year, monthNumber, startDay - 1));
  return { from, to };
}

// Il budget dell'ultimo mese salvato: il mese nuovo parte da lì.
function lastBudgetCents(ownerId) {
  const row = db
    .prepare('SELECT amount_cents FROM budgets WHERE owner_id = ? ORDER BY month DESC LIMIT 1')
    .get(Number(ownerId));
  return row ? row.amount_cents : DEFAULT_BUDGET_CENTS;
}

// Riga del mese, anche se non è ancora salvata.
function budgetRow(ownerId, month) {
  const row = db
    .prepare('SELECT month, amount_cents, start_cents FROM budgets WHERE owner_id = ? AND month = ?')
    .get(Number(ownerId), month);
  if (row) return row;
  return { month, amount_cents: lastBudgetCents(ownerId), start_cents: 0 };
}

function centsFromEuro(value, { allowZero = false } = {}) {
  const euro = toNumber(value);
  if (euro === null) throw badRequest('Scrivi un importo');
  const cents = Math.round(euro * 100);
  if (cents < 0) throw badRequest('L\u2019importo non può essere negativo');
  if (!allowZero && cents === 0) throw badRequest('L\u2019importo deve essere maggiore di zero');
  if (cents > MAX_CENTS) throw badRequest('L\u2019importo è troppo grande');
  return cents;
}

function categoryOf(value) {
  if (value === undefined || value === null || value === '') return 'food';
  const category = String(value);
  if (!EXPENSE_CATEGORIES.includes(category)) throw badRequest('Categoria non valida');
  return category;
}

function expenseOut(row, items = []) {
  return {
    id: row.id,
    day: row.day,
    amount: round(row.amount_cents / 100, 2),
    store: row.store ?? null,
    category: row.category,
    note: row.note ?? null,
    source: row.source,
    created_at: row.created_at,
    items,
  };
}

// Prodotti comprati: nome e prezzo. Il prezzo può mancare: vale 0.
// Il prezzo di riga a volte è sbagliato: l'app lo mostra come proposta.
function checkItems(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw badRequest('Elenco dei prodotti non valido');
  const out = [];
  for (const raw of value) {
    const object = raw !== null && typeof raw === 'object';
    const name = toText(object ? raw.name : raw);
    if (!name) continue;
    if (name.length > 60) throw badRequest('Il nome del prodotto è troppo lungo');

    let cents = 0;
    if (object && raw.price !== undefined && raw.price !== null && raw.price !== '') {
      const price = toNumber(raw.price);
      if (price === null || price < 0) throw badRequest('Prezzo del prodotto non valido');
      cents = Math.round(price * 100);
      if (cents > MAX_CENTS) throw badRequest('Prezzo del prodotto troppo grande');
    }

    out.push({ name, cents });
  }
  if (out.length > 100) throw badRequest('Troppi prodotti in una spesa');
  return out;
}

function itemsOut(items) {
  return items.map((item) => ({ name: item.name, price: round(item.cents / 100, 2) }));
}

// Prodotti di più spese in una query sola.
function itemsFor(ownerId, ids) {
  const map = new Map();
  if (ids.length === 0) return map;
  const marks = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT expense_id, name, price_cents FROM expense_items WHERE owner_id = ? AND expense_id IN (${marks}) ORDER BY id`)
    .all(Number(ownerId), ...ids);
  for (const row of rows) {
    const list = map.get(row.expense_id) ?? [];
    list.push({ name: row.name, price: round(row.price_cents / 100, 2) });
    map.set(row.expense_id, list);
  }
  return map;
}

function saveItems(ownerId, expenseId, items) {
  const owner = Number(ownerId);
  db.prepare('DELETE FROM expense_items WHERE expense_id = ? AND owner_id = ?').run(expenseId, owner);
  const insert = db.prepare('INSERT INTO expense_items (owner_id, expense_id, name, price_cents) VALUES (?, ?, ?, ?)');
  for (const item of items) insert.run(owner, expenseId, item.name, item.cents);
}

// Negozi già usati: aiutano a riconoscere il nome dallo scontrino.
export function knownStores(ownerId) {
  return db
    .prepare(`
      SELECT store, COUNT(*) AS count FROM expenses
      WHERE owner_id = ? AND store IS NOT NULL AND store <> ''
      GROUP BY store ORDER BY count DESC, store LIMIT 50
    `)
    .all(Number(ownerId));
}

// Prodotti già comprati: aiutano a leggere gli scontrini nuovi.
// Con il prezzo più recente: la prossima volta lo scontrino non lo ripete.
export function knownProducts(ownerId) {
  const owner = Number(ownerId);
  const rows = db
    .prepare(`
      SELECT name, COUNT(*) AS count,
             (SELECT i2.price_cents FROM expense_items i2
                JOIN expenses e2 ON e2.id = i2.expense_id
               WHERE i2.name = i.name AND i2.price_cents > 0 AND i2.owner_id = ?
               ORDER BY e2.day DESC, e2.id DESC LIMIT 1) AS last_cents
        FROM expense_items i
       WHERE i.owner_id = ?
       GROUP BY name
       ORDER BY count DESC, name
       LIMIT 500
    `)
    .all(owner, owner);

  return rows.map((row) => ({
    name: row.name,
    count: row.count,
    price: row.last_cents ? round(row.last_cents / 100, 2) : null,
  }));
}

function checkStore(value) {
  const store = toText(value);
  if (store && store.length > 60) throw badRequest('Il negozio è troppo lungo');
  return store;
}

function checkNote(value) {
  const note = toText(value);
  if (note && note.length > 200) throw badRequest('La nota è troppo lunga');
  return note;
}

// Cambia il budget del mese o quanto era già speso.
export function setBudget(ownerId, monthValue, body = {}) {
  const owner = Number(ownerId);
  const month = checkMonth(monthValue);
  const current = budgetRow(owner, month);
  const amount = body.amount === undefined ? current.amount_cents : centsFromEuro(body.amount);
  const start = body.startSpent === undefined
    ? current.start_cents
    : centsFromEuro(body.startSpent, { allowZero: true });

  db.prepare(`
    INSERT INTO budgets (owner_id, month, amount_cents, start_cents) VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_id, month) DO UPDATE SET amount_cents = excluded.amount_cents, start_cents = excluded.start_cents
  `).run(owner, month, amount, start);

  return budgetMonth(owner, month);
}

// Aggiunge uno scontrino o una spesa scritta a mano.
export function addExpense(ownerId, body = {}) {
  const owner = Number(ownerId);
  const day = checkDay(body.day ?? today());
  const cents = centsFromEuro(body.amount);
  const store = checkStore(body.store);
  const note = checkNote(body.note);
  const category = categoryOf(body.category);
  const source = body.source === 'receipt' ? 'receipt' : 'manual';

  const items = checkItems(body.items) ?? [];

  const info = db
    .prepare('INSERT INTO expenses (owner_id, day, amount_cents, store, category, note, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(owner, day, cents, store, category, note, source);

  const id = Number(info.lastInsertRowid);
  saveItems(owner, id, items);

  const row = db.prepare('SELECT * FROM expenses WHERE id = ? AND owner_id = ?').get(id, owner);
  return { ...expenseOut(row, itemsOut(items)), month: monthOf(day) };
}

export function updateExpense(ownerId, idValue, body = {}) {
  const owner = Number(ownerId);
  const id = Number(idValue);
  const row = db.prepare('SELECT * FROM expenses WHERE id = ? AND owner_id = ?').get(id, owner);
  if (!row) throw notFound('Spesa non trovata');

  const day = body.day === undefined ? row.day : checkDay(body.day);
  const cents = body.amount === undefined ? row.amount_cents : centsFromEuro(body.amount);
  const store = body.store === undefined ? row.store : checkStore(body.store);
  const note = body.note === undefined ? row.note : checkNote(body.note);
  const category = body.category === undefined ? row.category : categoryOf(body.category);

  const items = checkItems(body.items);

  db.prepare('UPDATE expenses SET day = ?, amount_cents = ?, store = ?, category = ?, note = ? WHERE id = ? AND owner_id = ?')
    .run(day, cents, store, category, note, id, owner);
  if (items !== null) saveItems(owner, id, items);

  const updated = db.prepare('SELECT * FROM expenses WHERE id = ? AND owner_id = ?').get(id, owner);
  const saved = items !== null ? itemsOut(items) : (itemsFor(owner, [id]).get(id) ?? []);
  return { ...expenseOut(updated, saved), month: monthOf(day) };
}

export function deleteExpense(ownerId, idValue) {
  const owner = Number(ownerId);
  const id = Number(idValue);
  const row = db.prepare('SELECT id, day FROM expenses WHERE id = ? AND owner_id = ?').get(id, owner);
  if (!row) throw notFound('Spesa non trovata');
  db.prepare('DELETE FROM expenses WHERE id = ? AND owner_id = ?').run(id, owner);
  return { id, month: monthOf(row.day) };
}

// Stato del mese: soldi, dove e come li hai spesi, consigli.
export function budgetMonth(ownerId, monthValue) {
  const owner = Number(ownerId);
  let month = checkMonth(monthValue);
  const { startDay } = budgetSettings(owner);

  // Se il periodo di questo mese non è ancora iniziato (es. oggi 14, riparte il
  // 23), mostro il periodo in corso, che è cominciato il mese prima.
  if (startDay > 1 && month === monthOf(today()) && today() < periodOf(month, startDay).from) {
    month = monthBefore(month);
  }

  const budget = budgetRow(owner, month);
  const period = periodOf(month, startDay);

  const rows = db
    .prepare('SELECT * FROM expenses WHERE owner_id = ? AND day >= ? AND day <= ? ORDER BY day DESC, id DESC')
    .all(owner, period.from, period.to);
  const itemMap = itemsFor(owner, rows.map((row) => row.id));
  const expenses = rows.map((row) => expenseOut(row, itemMap.get(row.id) ?? []));
  const sumCents = rows.reduce((sum, row) => sum + row.amount_cents, 0);
  const spentCents = budget.start_cents + sumCents;
  const remainingCents = budget.amount_cents - spentCents;

  const stores = new Map();
  const categories = new Map();
  const days = new Map();

  for (const row of rows) {
    const storeKey = row.store ?? '';
    const store = stores.get(storeKey) ?? { store: row.store ?? null, cents: 0, count: 0 };
    store.cents += row.amount_cents;
    store.count += 1;
    stores.set(storeKey, store);

    const category = categories.get(row.category) ?? { cents: 0, count: 0 };
    category.cents += row.amount_cents;
    category.count += 1;
    categories.set(row.category, category);

    const day = days.get(row.day) ?? { cents: 0 };
    day.cents += row.amount_cents;
    days.set(row.day, day);
  }

  const byStore = [...stores.values()]
    .map((item) => ({ store: item.store, total: round(item.cents / 100, 2), count: item.count }))
    .sort((a, b) => b.total - a.total);

  const byCategory = EXPENSE_CATEGORIES.filter((key) => categories.has(key)).map((key) => ({
    category: key,
    total: round(categories.get(key).cents / 100, 2),
    count: categories.get(key).count,
  }));

  const byDay = [...days.entries()]
    .map(([day, item]) => ({ day, total: round(item.cents / 100, 2) }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));

  const now = today();
  const periodFrom = new Date(`${period.from}T00:00:00`);
  const periodTo = new Date(`${period.to}T00:00:00`);
  const todayDate = new Date(`${now}T00:00:00`);
  const total = Math.round((periodTo - periodFrom) / 86400000) + 1;
  let daysLeft = 0;
  let elapsedDays = total;

  if (todayDate < periodFrom) {
    daysLeft = total;
    elapsedDays = 0;
  } else if (todayDate <= periodTo) {
    daysLeft = Math.round((periodTo - todayDate) / 86400000) + 1;
    elapsedDays = Math.round((todayDate - periodFrom) / 86400000) + 1;
  }

  // Media degli scontrini degli ultimi 60 giorni, per i consigli.
  const from = toDay(new Date(Date.now() - AVERAGE_DAYS * 86400000));
  const recent = db
    .prepare('SELECT amount_cents FROM expenses WHERE owner_id = ? AND day >= ? AND day <= ?')
    .all(owner, from, now);
  const recentCents = recent.reduce((sum, row) => sum + row.amount_cents, 0);

  return {
    month,
    startDay,
    periodStart: period.from,
    periodEnd: period.to,
    budget: round(budget.amount_cents / 100, 2),
    startSpent: round(budget.start_cents / 100, 2),
    spent: round(spentCents / 100, 2),
    remaining: round(remainingCents / 100, 2),
    count: expenses.length,
    expenses,
    byStore,
    byCategory,
    byDay,
    advice: {
      daysLeft,
      dailyLeft: daysLeft > 0 ? round(Math.max(remainingCents, 0) / 100 / daysLeft, 2) : null,
      avgReceipt: recent.length > 0 ? round(recentCents / recent.length / 100, 2) : null,
      avgWeek: elapsedDays > 0 ? round(spentCents / 100 / (elapsedDays / 7), 2) : null,
      forecast: elapsedDays >= 3 ? round((spentCents / 100 / elapsedDays) * total, 2) : null,
      receiptCount: recent.length,
    },
  };
}
