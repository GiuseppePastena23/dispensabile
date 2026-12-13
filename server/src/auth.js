// Blocco dell'app con un PIN. Il PIN non si salva in chiaro: resta solo il suo hash.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, db } from './db.js';
import { readSetting, writeSetting } from './settings.js';
import { badRequest } from './util.js';

const FILE = join(dataDir, 'pin.json');
const COOKIE = 'spesa-blocco';
const SESSION_DAYS = 180;
const TENTATIVI = 10;
const FINESTRA_MS = 15 * 60 * 1000;

function leggiPin() {
  try {
    if (!existsSync(FILE)) return null;
    const data = JSON.parse(readFileSync(FILE, 'utf8'));
    return data?.salt && data?.hash ? data : null;
  } catch {
    return null;
  }
}

function impronta(pin, salt) {
  return scryptSync(String(pin), salt, 32).toString('hex');
}

export function lockIsSet() {
  return leggiPin() !== null;
}

export function setPin(pin) {
  const testo = String(pin ?? '').trim();
  if (testo.length < 4) throw badRequest('Il PIN deve avere almeno 4 caratteri');
  if (testo.length > 100) throw badRequest('Il PIN è troppo lungo');

  const salt = randomBytes(16).toString('hex');
  writeFileSync(FILE, JSON.stringify({ salt, hash: impronta(testo, salt) }), { mode: 0o600 });
  // Un PIN nuovo chiude tutte le sessioni aperte.
  db.prepare('DELETE FROM sessions').run();
}

// Con il PIN giusto apre una sessione e restituisce il gettone. Con quello sbagliato, null.
export function unlock(pin) {
  const salvato = leggiPin();
  if (!salvato) return null;

  const dato = Buffer.from(impronta(String(pin ?? '').trim(), salvato.salt), 'hex');
  const atteso = Buffer.from(salvato.hash, 'hex');
  if (dato.length !== atteso.length || !timingSafeEqual(dato, atteso)) return null;

  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token) VALUES (?)').run(token);
  return token;
}

export function sessionOk(token) {
  if (!token) return false;
  const row = db.prepare('SELECT created_at FROM sessions WHERE token = ?').get(String(token));
  if (!row) return false;

  const nato = new Date(`${String(row.created_at).replace(' ', 'T')}Z`).getTime();
  if (Number.isFinite(nato) && Date.now() - nato > SESSION_DAYS * 86400000) {
    closeSession(token);
    return false;
  }
  return true;
}

export function closeSession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
}

export function tokenFrom(request) {
  const header = request.headers?.cookie ?? '';
  for (const parte of header.split(';')) {
    const pezzi = parte.trim().split('=');
    if (pezzi[0] === COOKIE) return pezzi.slice(1).join('=');
  }
  return null;
}

// Il cookie viaggia solo su HTTPS, quando la richiesta arriva dal tunnel.
function secure(request) {
  const proto = request.headers?.['x-forwarded-proto'];
  return String(proto ?? request.protocol ?? '').split(',')[0].trim() === 'https';
}

export function cookieHeader(token, request) {
  const bits = [
    `${COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_DAYS * 86400}`,
  ];
  if (secure(request)) bits.push('Secure');
  return bits.join('; ');
}

export function clearCookie(request) {
  const bits = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure(request)) bits.push('Secure');
  return bits.join('; ');
}

// Poche prove sbagliate di fila: poi aspetto. Il conteggio sta nel database,
// così vale anche per tutti gli indirizzi insieme e non riparte da zero a ogni riavvio.
const CHIAVE = 'blocco-tentativi';

function tentativi() {
  const voce = readSetting(CHIAVE, { n: 0, inizio: 0 });
  if (!voce.inizio || Date.now() - voce.inizio > FINESTRA_MS) return { n: 0, inizio: 0 };
  return { n: Number(voce.n) || 0, inizio: voce.inizio };
}

export function tooMany() {
  const voce = tentativi();
  return voce.n >= TENTATIVI;
}

export function noteFailure() {
  const voce = tentativi();
  writeSetting(CHIAVE, { n: voce.n + 1, inizio: voce.inizio || Date.now() });
}

export function clearFailures() {
  writeSetting(CHIAVE, { n: 0, inizio: 0 });
}
