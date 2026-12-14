export const DAY_MS = 24 * 60 * 60 * 1000;

export const MACRO_KEYS = ['kcal', 'protein', 'carbs', 'sugars', 'fat', 'saturated_fat', 'fiber', 'salt'];

export function toDay(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function today() {
  return toDay();
}

export function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function toText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

export function daysUntil(dateText) {
  if (!dateText) return null;
  const then = new Date(`${dateText}T00:00:00`).getTime();
  const now = new Date(`${today()}T00:00:00`).getTime();
  return Math.round((then - now) / DAY_MS);
}

export function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function macrosZero() {
  return { kcal: 0, protein: 0, carbs: 0, sugars: 0, fat: 0, saturated_fat: 0, fiber: 0, salt: 0 };
}

export function roundMacros(macros) {
  const out = {};
  for (const key of MACRO_KEYS) out[key] = round(macros[key] ?? 0, 1);
  return out;
}

export function checkDay(value) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('Data non valida');
  // Il 31 febbraio esiste per Date: lo scarto se il giorno non torna uguale.
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime()) || toDay(date) !== day) throw badRequest('Data non valida');
  return day;
}

export function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

export function notFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  return error;
}
