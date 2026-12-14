import { db } from './db.js';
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

function daysInMonth(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(year, monthNumber, 0).getDate();
}

// Il budget dell'ultimo mese salvato: il mese nuovo parte da lì.
function lastBudgetCents() {
  const row = db.prepare('SELECT amount_cents FROM budgets ORDER BY month DESC LIMIT 1').get();
  return row ? row.amount_cents : DEFAULT_BUDGET_CENTS;
}

// Riga del mese, anche se non è ancora salvata.
function budgetRow(month) {
  const row = db.prepare('SELECT month, amount_cents, start_cents FROM budgets WHERE month = ?').get(month);
  if (row) return row;
  return { month, amount_cents: lastBudgetCents(), start_cents: 0 };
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

function expenseOut(row) {
  return {
    id: row.id,
    day: row.day,
    amount: round(row.amount_cents / 100, 2),
    store: row.store ?? null,
    category: row.category,
    note: row.note ?? null,
    source: row.source,
    created_at: row.created_at,
  };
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
export function setBudget(monthValue, body = {}) {
  const month = checkMonth(monthValue);
  const current = budgetRow(month);
  const amount = body.amount === undefined ? current.amount_cents : centsFromEuro(body.amount);
  const start = body.startSpent === undefined
    ? current.start_cents
    : centsFromEuro(body.startSpent, { allowZero: true });

  db.prepare(`
    INSERT INTO budgets (month, amount_cents, start_cents) VALUES (?, ?, ?)
    ON CONFLICT(month) DO UPDATE SET amount_cents = excluded.amount_cents, start_cents = excluded.start_cents
  `).run(month, amount, start);

  return budgetMonth(month);
}

// Aggiunge uno scontrino o una spesa scritta a mano.
export function addExpense(body = {}) {
  const day = checkDay(body.day ?? today());
  const cents = centsFromEuro(body.amount);
  const store = checkStore(body.store);
  const note = checkNote(body.note);
  const category = categoryOf(body.category);
  const source = body.source === 'receipt' ? 'receipt' : 'manual';

  const info = db
    .prepare('INSERT INTO expenses (day, amount_cents, store, category, note, source) VALUES (?, ?, ?, ?, ?, ?)')
    .run(day, cents, store, category, note, source);

  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(info.lastInsertRowid));
  return { ...expenseOut(row), month: monthOf(day) };
}

export function updateExpense(idValue, body = {}) {
  const id = Number(idValue);
  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  if (!row) throw notFound('Spesa non trovata');

  const day = body.day === undefined ? row.day : checkDay(body.day);
  const cents = body.amount === undefined ? row.amount_cents : centsFromEuro(body.amount);
  const store = body.store === undefined ? row.store : checkStore(body.store);
  const note = body.note === undefined ? row.note : checkNote(body.note);
  const category = body.category === undefined ? row.category : categoryOf(body.category);

  db.prepare('UPDATE expenses SET day = ?, amount_cents = ?, store = ?, category = ?, note = ? WHERE id = ?')
    .run(day, cents, store, category, note, id);

  const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  return { ...expenseOut(updated), month: monthOf(day) };
}

export function deleteExpense(idValue) {
  const id = Number(idValue);
  const row = db.prepare('SELECT id, day FROM expenses WHERE id = ?').get(id);
  if (!row) throw notFound('Spesa non trovata');
  db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
  return { id, month: monthOf(row.day) };
}

// Stato del mese: soldi, dove e come li hai spesi, consigli.
export function budgetMonth(monthValue) {
  const month = checkMonth(monthValue);
  const budget = budgetRow(month);

  const rows = db
    .prepare('SELECT * FROM expenses WHERE substr(day, 1, 7) = ? ORDER BY day DESC, id DESC')
    .all(month);
  const expenses = rows.map(expenseOut);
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
  const currentMonth = monthOf(now);
  const total = daysInMonth(month);
  let daysLeft = 0;
  let elapsedDays = total;

  if (month === currentMonth) {
    const dayNumber = Number(now.slice(8, 10));
    daysLeft = total - dayNumber + 1;
    elapsedDays = dayNumber;
  } else if (month > currentMonth) {
    daysLeft = total;
    elapsedDays = 0;
  }

  // Media degli scontrini degli ultimi 60 giorni, per i consigli.
  const from = toDay(new Date(Date.now() - AVERAGE_DAYS * 86400000));
  const recent = db
    .prepare('SELECT amount_cents FROM expenses WHERE day >= ? AND day <= ?')
    .all(from, now);
  const recentCents = recent.reduce((sum, row) => sum + row.amount_cents, 0);

  return {
    month,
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
      forecast: month === currentMonth && elapsedDays >= 3
        ? round(spentCents / 100 / elapsedDays * total, 2)
        : null,
      receiptCount: recent.length,
    },
  };
}
