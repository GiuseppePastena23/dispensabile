import { createRequire } from 'node:module';
import { db } from './db.js';
import { waterState } from './health.js';
import { readSetting, writeSetting } from './settings.js';
import { badRequest, daysUntil, toDay } from './util.js';

// web-push è un modulo CommonJS: lo carico con require.
const webpush = createRequire(import.meta.url)('web-push');

const WATER_SHARE = 0.6;
const DEFAULT_NOTIFY = { digestOn: true, digestTime: '08:00', waterOn: true, waterTime: '15:00' };

function validTime(text) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(text ?? '').trim());
}

// Orari e interruttori scelti dall'utente.
export function notifySettings() {
  const stored = readSetting('notify', DEFAULT_NOTIFY);
  return {
    digestOn: stored.digestOn ?? DEFAULT_NOTIFY.digestOn,
    digestTime: validTime(stored.digestTime) ? stored.digestTime : DEFAULT_NOTIFY.digestTime,
    waterOn: stored.waterOn ?? DEFAULT_NOTIFY.waterOn,
    waterTime: validTime(stored.waterTime) ? stored.waterTime : DEFAULT_NOTIFY.waterTime,
  };
}

export function saveNotifySettings(body) {
  const current = notifySettings();
  const next = {
    digestOn: body.digestOn === undefined ? current.digestOn : Boolean(body.digestOn),
    digestTime: validTime(body.digestTime) ? String(body.digestTime).trim() : current.digestTime,
    waterOn: body.waterOn === undefined ? current.waterOn : Boolean(body.waterOn),
    waterTime: validTime(body.waterTime) ? String(body.waterTime).trim() : current.waterTime,
  };

  writeSetting('notify', next);
  return next;
}

// L'ora è passata? Lavoro in minuti dalla mezzanotte.
function reached(now, hhmm) {
  const [hour, minute] = hhmm.split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
}

let vapid = null;

// Le chiavi si creano una volta e restano nel database.
function keys() {
  if (vapid) return vapid;

  const stored = readSetting('vapid', { publicKey: null, privateKey: null });
  if (stored.publicKey && stored.privateKey) {
    vapid = stored;
  } else {
    const generated = webpush.generateVAPIDKeys();
    vapid = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    writeSetting('vapid', vapid);
  }

  webpush.setVapidDetails('mailto:spesa@localhost', vapid.publicKey, vapid.privateKey);
  return vapid;
}

export function pushState() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n;
  return { publicKey: keys().publicKey, subscriptions: count };
}

export function subscribe(body) {
  const endpoint = String(body.endpoint ?? '').trim();
  const p256dh = String(body.keys?.p256dh ?? '').trim();
  const auth = String(body.keys?.auth ?? '').trim();
  if (!endpoint || !p256dh || !auth) throw badRequest('Iscrizione non valida');

  db.prepare(`
    INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth
  `).run(endpoint, p256dh, auth);

  return pushState();
}

export function unsubscribe(body) {
  const endpoint = String(body.endpoint ?? '').trim();
  if (endpoint) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  return pushState();
}

export async function sendToAll(payload) {
  keys();

  const rows = db.prepare('SELECT * FROM push_subscriptions').all();
  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    const subscription = { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } };
    try {
      await webpush.sendNotification(subscription, JSON.stringify(payload));
      sent += 1;
    } catch (error) {
      failed += 1;
      // Iscrizione scaduta: la tolgo.
      if (error.statusCode === 404 || error.statusCode === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(row.id);
      }
    }
  }

  return { sent, failed, subscriptions: rows.length };
}

function digestMessage() {
  const rows = db
    .prepare(`
      SELECT f.name, f.min_stock, COALESCE(s.total, 0) AS stock_g, s.nearest_expiry
      FROM foods f
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total, MIN(expires_on) AS nearest_expiry
        FROM stock_lots WHERE grams > 0 GROUP BY food_id
      ) s ON s.food_id = f.id
    `)
    .all();

  const expiring = [];
  const low = [];

  for (const row of rows) {
    const days = daysUntil(row.nearest_expiry);
    if (row.stock_g > 0 && days !== null && days <= 3) expiring.push(row.name);
    if (row.min_stock > 0 && row.stock_g <= row.min_stock) low.push(row.name);
  }

  const parts = [];
  if (expiring.length > 0) parts.push(`Scadono presto: ${expiring.slice(0, 4).join(', ')}.`);
  if (low.length > 0) parts.push(`Da comprare: ${low.slice(0, 4).join(', ')}.`);
  if (parts.length === 0) return null;

  return { title: 'Spesa di oggi', body: parts.join(' '), url: '/' };
}

function waterMessage() {
  const water = waterState(toDay());
  if (!(water.goal_ml > 0)) return null;
  if (water.total_ml >= water.goal_ml * WATER_SHARE) return null;

  return {
    title: 'Acqua',
    body: `Hai bevuto ${Math.round(water.total_ml)} ml su ${water.goal_ml}. Bevi un bicchiere.`,
    url: '/',
  };
}

// Un giro al giorno: riepilogo al mattino, promemoria acqua al pomeriggio.
export async function runDaily(now = new Date()) {
  const today = toDay(now);
  const last = readSetting('notify_last', { digest: null, water: null });
  const notify = notifySettings();
  const results = [];

  if (notify.digestOn && reached(now, notify.digestTime) && last.digest !== today) {
    const message = digestMessage();
    if (message) results.push(await sendToAll(message));
    last.digest = today;
    writeSetting('notify_last', last);
  }

  if (notify.waterOn && reached(now, notify.waterTime) && last.water !== today) {
    const message = waterMessage();
    if (message) results.push(await sendToAll(message));
    last.water = today;
    writeSetting('notify_last', last);
  }

  return results;
}

export function startScheduler() {
  const tick = () => {
    runDaily().catch((error) => console.error('Avvisi:', error.message));
  };

  setTimeout(tick, 10_000);
  setInterval(tick, 15 * 60 * 1000);
}
