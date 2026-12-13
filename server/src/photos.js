import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, db } from './db.js';
import { badRequest } from './util.js';

export const photoDir = join(dataDir, 'photos');
const MEALS = ['colazione', 'pranzo', 'cena', 'spuntino'];
const MAX_BYTES = 4_000_000;

function checkDay(value) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('Data non valida');
  return day;
}

function checkMeal(value) {
  const meal = String(value ?? '');
  if (!MEALS.includes(meal)) throw badRequest('Pasto non valido');
  return meal;
}

// Le foto sono poche e piccole: una per pasto.
export function listPhotos(day) {
  const rows = db.prepare('SELECT meal, file FROM meal_photos WHERE day = ?').all(checkDay(day));
  return Object.fromEntries(rows.map((row) => [row.meal, `/api/photos/${row.file}`]));
}

export function savePhoto(body) {
  const day = checkDay(body.day);
  const meal = checkMeal(body.meal);
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl ?? ''));
  if (!match) throw badRequest('Foto non valida');

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) throw badRequest('Foto vuota');
  if (buffer.length > MAX_BYTES) throw badRequest('La foto è troppo grande');

  mkdirSync(photoDir, { recursive: true });
  const ext = match[1] === 'png' ? 'png' : match[1] === 'webp' ? 'webp' : 'jpg';
  const file = `${day}-${meal}.${ext}`;

  writeFileSync(join(photoDir, file), buffer);
  db.prepare(`
    INSERT INTO meal_photos (day, meal, file) VALUES (?, ?, ?)
    ON CONFLICT(day, meal) DO UPDATE SET file = excluded.file, created_at = datetime('now')
  `).run(day, meal, file);

  return { photos: listPhotos(day) };
}

export function deletePhoto(day, meal) {
  const cleanDay = checkDay(day);
  const cleanMeal = checkMeal(meal);
  const row = db.prepare('SELECT file FROM meal_photos WHERE day = ? AND meal = ?').get(cleanDay, cleanMeal);
  if (!row) throw badRequest('Foto non trovata');

  const path = join(photoDir, row.file);
  if (existsSync(path)) unlinkSync(path);
  db.prepare('DELETE FROM meal_photos WHERE day = ? AND meal = ?').run(cleanDay, cleanMeal);

  return { photos: listPhotos(cleanDay) };
}

// Trova il file sul disco solo se è registrato nel database.
export function photoPath(name) {
  const row = db.prepare('SELECT file FROM meal_photos WHERE file = ?').get(String(name ?? ''));
  if (!row) return null;

  const path = join(photoDir, row.file);
  return existsSync(path) ? { path, type: row.file.endsWith('.png') ? 'image/png' : 'image/jpeg' } : null;
}
