import { createRequire } from 'node:module';
import { db } from './db.js';
import { waterState } from './health.js';
import { GLOBAL_OWNER, readSetting, writeSetting } from './settings.js';
import { allowedPushEndpoint } from './security.js';
import { badRequest, daysUntil, toDay } from './util.js';

// web-push è un modulo CommonJS: lo carico con require.
const webpush = createRequire(import.meta.url)('web-push');

const WATER_SHARE = 0.6;
const DEFAULT_NOTIFY = { digestOn: true, digestTime: '08:00', waterOn: true, waterTime: '15:00' };

function validTime(text) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(text ?? '').trim());
}

// Orari e interruttori scelti dall'utente.
export function notifySettings(ownerId) {
  const stored = readSetting(ownerId, 'notify', DEFAULT_NOTIFY);
  return {
    digestOn: stored.digestOn ?? DEFAULT_NOTIFY.digestOn,
    digestTime: validTime(stored.digestTime) ? stored.digestTime : DEFAULT_NOTIFY.digestTime,
    waterOn: stored.waterOn ?? DEFAULT_NOTIFY.waterOn,
    waterTime: validTime(stored.waterTime) ? stored.waterTime : DEFAULT_NOTIFY.waterTime,
  };
}

export function saveNotifySettings(ownerId, body) {
  const current = notifySettings(ownerId);
  const next = {
    digestOn: body.digestOn === undefined ? current.digestOn : Boolean(body.digestOn),
    digestTime: validTime(body.digestTime) ? String(body.digestTime).trim() : current.digestTime,
    waterOn: body.waterOn === undefined ? current.waterOn : Boolean(body.waterOn),
    waterTime: validTime(body.waterTime) ? String(body.waterTime).trim() : current.waterTime,
  };

  writeSetting(ownerId, 'notify', next);
  return next;
}

// L'ora è passata? Lavoro in minuti dalla mezzanotte.
function reached(now, hhmm) {
  const [hour, minute] = hhmm.split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
}

let vapid = null;

// Le chiavi si creano una volta e restano nel database (impostazione globale).
function keys() {
  if (vapid) return vapid;

  const stored = readSetting(GLOBAL_OWNER, 'vapid', { publicKey: null, privateKey: null });
  if (stored.publicKey && stored.privateKey) {
    vapid = stored;
  } else {
    const generated = webpush.generateVAPIDKeys();
    vapid = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    writeSetting(GLOBAL_OWNER, 'vapid', vapid);
  }

  webpush.setVapidDetails('mailto:spesa@localhost', vapid.publicKey, vapid.privateKey);
  return vapid;
}

export function pushState(ownerId) {
  const count = db
    .prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE owner_id = ?')
    .get(Number(ownerId)).n;
  return { publicKey: keys().publicKey, subscriptions: count };
}

export function subscribe(ownerId, body) {
  const owner = Number(ownerId);
  const endpoint = String(body.endpoint ?? '').trim();
  const p256dh = String(body.keys?.p256dh ?? '').trim();
  const auth = String(body.keys?.auth ?? '').trim();
  if (!endpoint || !p256dh || !auth) throw badRequest('Iscrizione non valida');
  if (endpoint.length > 1000 || p256dh.length > 200 || auth.length > 100) {
    throw badRequest('Iscrizione non valida');
  }
  if (!allowedPushEndpoint(endpoint)) throw badRequest('Endpoint push non consentito');

  db.prepare(`
    INSERT INTO push_subscriptions (owner_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth
  `).run(owner, endpoint, p256dh, auth);

  return pushState(owner);
}

export function unsubscribe(ownerId, body) {
  const endpoint = String(body.endpoint ?? '').trim();
  if (endpoint) {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND owner_id = ?').run(endpoint, Number(ownerId));
  }
  return pushState(ownerId);
}

export async function sendToAll(ownerId, payload) {
  keys();

  const rows = db
    .prepare('SELECT * FROM push_subscriptions WHERE owner_id = ?')
    .all(Number(ownerId));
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
        db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND owner_id = ?').run(row.id, row.owner_id);
      }
    }
  }

  return { sent, failed, subscriptions: rows.length };
}

// Solo l'amministratore: prova su tutti i dispositivi della casa.
export async function sendToAllUsers(payload) {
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
      if (error.statusCode === 404 || error.statusCode === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(row.id);
      }
    }
  }
  return { sent, failed, subscriptions: rows.length };
}

function digestMessage(ownerId) {
  const owner = Number(ownerId);
  const rows = db
    .prepare(`
      SELECT f.name, f.min_stock, COALESCE(s.total, 0) AS stock_g, s.nearest_expiry
      FROM foods f
      LEFT JOIN (
        SELECT food_id, SUM(grams) AS total, MIN(expires_on) AS nearest_expiry
        FROM stock_lots WHERE grams > 0 AND owner_id = ? GROUP BY food_id
      ) s ON s.food_id = f.id
      WHERE f.owner_id = ?
    `)
    .all(owner, owner);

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

function waterMessage(ownerId) {
  const water = waterState(ownerId, toDay());
  if (!(water.goal_ml > 0)) return null;
  if (water.total_ml >= water.goal_ml * WATER_SHARE) return null;

  return {
    title: 'Acqua',
    body: `Hai bevuto ${Math.round(water.total_ml)} ml su ${water.goal_ml}. Bevi un bicchiere.`,
    url: '/',
  };
}

// Un giro al giorno per ogni utente: riepilogo al mattino, promemoria acqua al pomeriggio.
export async function runDaily(now = new Date()) {
  const today = toDay(now);
  const results = [];
  const users = db.prepare('SELECT id FROM users WHERE active = 1').all();

  for (const user of users) {
    const notify = notifySettings(user.id);
    const last = readSetting(user.id, 'notify_last', { digest: null, water: null });

    if (notify.digestOn && reached(now, notify.digestTime) && last.digest !== today) {
      const message = digestMessage(user.id);
      if (message) results.push(await sendToAll(user.id, message));
      last.digest = today;
      writeSetting(user.id, 'notify_last', last);
    }

    if (notify.waterOn && reached(now, notify.waterTime) && last.water !== today) {
      const message = waterMessage(user.id);
      if (message) results.push(await sendToAll(user.id, message));
      last.water = today;
      writeSetting(user.id, 'notify_last', last);
    }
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
