import { db } from './db.js';

export function readSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return { ...fallback };
  try {
    return { ...fallback, ...JSON.parse(row.value) };
  } catch {
    return { ...fallback };
  }
}

export function writeSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, JSON.stringify(value));
}
