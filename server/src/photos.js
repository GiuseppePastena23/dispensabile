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

// Il tipo dichiarato nel data URL deve combaciare con i byte reali.
function imageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Le foto sono poche e piccole: una per pasto e utente.
export function listPhotos(ownerId, day) {
  const rows = db
    .prepare('SELECT meal, file FROM meal_photos WHERE owner_id = ? AND day = ?')
    .all(Number(ownerId), checkDay(day));
  return Object.fromEntries(rows.map((row) => [row.meal, `/api/photos/${row.file}`]));
}

export function savePhoto(ownerId, body) {
  const owner = Number(ownerId);
  const day = checkDay(body.day);
  const meal = checkMeal(body.meal);
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl ?? ''));
  if (!match) throw badRequest('Foto non valida');

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) throw badRequest('Foto vuota');
  if (buffer.length > MAX_BYTES) throw badRequest('La foto è troppo grande');

  const actual = imageType(buffer);
  if (!actual || actual !== match[1]) throw badRequest('Il contenuto della foto non è valido');

  mkdirSync(photoDir, { recursive: true });
  const ext = EXT[actual];
  const file = `${owner}-${day}-${meal}.${ext}`;
  const path = join(photoDir, file);

  const previous = db
    .prepare('SELECT file FROM meal_photos WHERE owner_id = ? AND day = ? AND meal = ?')
    .get(owner, day, meal);

  writeFileSync(path, buffer);
  try {
    db.prepare(`
      INSERT INTO meal_photos (owner_id, day, meal, file) VALUES (?, ?, ?, ?)
      ON CONFLICT(owner_id, day, meal) DO UPDATE SET file = excluded.file, created_at = datetime('now')
    `).run(owner, day, meal, file);
  } catch (error) {
    // Nessuna riga nel database: non lascio il file orfano.
    try {
      unlinkSync(path);
    } catch {
      // Il file potrebbe non essere stato scritto.
    }
    throw error;
  }

  if (previous?.file && previous.file !== file) {
    const oldPath = join(photoDir, previous.file);
    if (existsSync(oldPath)) unlinkSync(oldPath);
  }

  return { photos: listPhotos(owner, day) };
}

export function deletePhoto(ownerId, day, meal) {
  const owner = Number(ownerId);
  const cleanDay = checkDay(day);
  const cleanMeal = checkMeal(meal);
  const row = db
    .prepare('SELECT file FROM meal_photos WHERE owner_id = ? AND day = ? AND meal = ?')
    .get(owner, cleanDay, cleanMeal);
  if (!row) throw badRequest('Foto non trovata');

  const path = join(photoDir, row.file);
  if (existsSync(path)) unlinkSync(path);
  db.prepare('DELETE FROM meal_photos WHERE owner_id = ? AND day = ? AND meal = ?').run(owner, cleanDay, cleanMeal);

  return { photos: listPhotos(owner, cleanDay) };
}

// Trova il file sul disco solo se è registrato nel database per questo utente.
export function photoPath(ownerId, name) {
  const row = db
    .prepare('SELECT file FROM meal_photos WHERE owner_id = ? AND file = ?')
    .get(Number(ownerId), String(name ?? ''));
  if (!row) return null;

  const path = join(photoDir, row.file);
  const ext = row.file.split('.').pop();
  return existsSync(path) ? { path, type: MIME[ext] ?? 'application/octet-stream' } : null;
}
