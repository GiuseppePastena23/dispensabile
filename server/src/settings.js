import { db } from './db.js';

// owner_id 0 è riservato alle impostazioni globali (per esempio le chiavi VAPID).
export const GLOBAL_OWNER = 0;

export function readSetting(ownerId, key, fallback) {
  const row = db
    .prepare('SELECT value FROM settings WHERE owner_id = ? AND key = ?')
    .get(Number(ownerId), String(key));
  if (!row) return { ...fallback };
  try {
    return { ...fallback, ...JSON.parse(row.value) };
  } catch {
    return { ...fallback };
  }
}

export function writeSetting(ownerId, key, value) {
  db.prepare(`
    INSERT INTO settings (owner_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(owner_id, key) DO UPDATE SET value = excluded.value
  `).run(Number(ownerId), String(key), JSON.stringify(value));
}
