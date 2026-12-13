// Accesso con utenti e password.
// Password e gettoni non si salvano in chiaro: password con scrypt, gettoni casuali.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { readSetting, writeSetting } from './settings.js';
import { badRequest } from './util.js';

const ACCESS_MS = 15 * 60 * 1000;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const TENTATIVI = 10;
const FINESTRA_MS = 15 * 60 * 1000;

function impronta(password, salt) {
  return scryptSync(String(password), salt, 32).toString('hex');
}

function uguale(a, b) {
  const dato = Buffer.from(a, 'hex');
  const atteso = Buffer.from(b, 'hex');
  return dato.length === atteso.length && timingSafeEqual(dato, atteso);
}

export function usersCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function findUser(username) {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username ?? '').trim());
}

export function createUser({ username, password, role = 'user' }) {
  const nome = String(username ?? '').trim();
  if (nome.length < 3) throw badRequest('Il nome utente ha almeno 3 caratteri');
  if (nome.length > 40) throw badRequest('Il nome utente è troppo lungo');
  if (!/^[a-zA-Z0-9._-]+$/.test(nome)) throw badRequest('Nel nome utente usa solo lettere, numeri, punto, trattino');
  if (findUser(nome)) throw badRequest('Questo nome utente esiste già');

  const passwordTesto = String(password ?? '');
  if (passwordTesto.length < 8) throw badRequest('La password ha almeno 8 caratteri');
  if (passwordTesto.length > 200) throw badRequest('La password è troppo lunga');

  const salt = randomBytes(16).toString('hex');
  const info = db
    .prepare('INSERT INTO users (username, salt, hash, role) VALUES (?, ?, ?, ?)')
    .run(nome, salt, impronta(passwordTesto, salt), role === 'admin' ? 'admin' : 'user');
  return db.prepare('SELECT id, username, role, active, created_at FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function setPassword(id, password) {
  const testo = String(password ?? '');
  if (testo.length < 8) throw badRequest('La password ha almeno 8 caratteri');
  const salt = randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(salt, impronta(testo, salt), Number(id));
  revokeUserTokens(Number(id));
}

export function setActive(id, active) {
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, Number(id));
  if (!active) revokeUserTokens(Number(id));
}

export function deleteUser(id) {
  db.prepare('DELETE FROM users WHERE id = ?').run(Number(id));
}

export function listUsers() {
  return db
    .prepare('SELECT id, username, role, active, created_at FROM users ORDER BY id')
    .all()
    .map((row) => ({ ...row, active: Boolean(row.active) }));
}

// Controlla nome e password. Restituisce l'utente attivo, oppure null.
export function checkPassword(username, password) {
  const user = findUser(username);
  if (!user || !user.active) return null;
  if (!uguale(impronta(String(password ?? ''), user.salt), user.hash)) return null;
  return user;
}

function nuovoToken() {
  return randomBytes(32).toString('hex');
}

// Accesso breve più refresh lungo.
export function issueTokens(user) {
  const access = nuovoToken();
  const refresh = nuovoToken();
  const now = Date.now();
  db.prepare('INSERT INTO access_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    access,
    user.id,
    now + ACCESS_MS,
  );
  db.prepare('INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    refresh,
    user.id,
    now + REFRESH_MS,
  );
  return {
    access,
    refresh,
    expiresIn: Math.round(ACCESS_MS / 1000),
    user: { id: user.id, username: user.username, role: user.role },
  };
}

// Utente dietro un access token valido.
export function accessUser(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.active, a.expires_at
       FROM access_tokens a JOIN users u ON u.id = a.user_id
       WHERE a.token = ?`,
    )
    .get(String(token));
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM access_tokens WHERE token = ?').run(String(token));
    return null;
  }
  if (!row.active) return null;
  return { id: row.id, username: row.username, role: row.role };
}

// Cambia il refresh token con uno nuovo e restituisce anche un access token.
export function refreshTokens(token) {
  const row = db
    .prepare(
      `SELECT r.token, r.expires_at, u.id, u.username, u.role, u.active
       FROM refresh_tokens r JOIN users u ON u.id = r.user_id
       WHERE r.token = ?`,
    )
    .get(String(token ?? ''));
  if (!row || !row.active) return null;

  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(row.token);
  if (row.expires_at < Date.now()) return null;

  return issueTokens({ id: row.id, username: row.username, role: row.role });
}

export function revokeRefresh(token) {
  if (!token) return;
  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(String(token));
}

export function revokeUserTokens(userId) {
  db.prepare('DELETE FROM access_tokens WHERE user_id = ?').run(Number(userId));
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(Number(userId));
}

export function listSessions() {
  return db
    .prepare(
      `SELECT r.token, r.created_at, r.expires_at, u.username
       FROM refresh_tokens r JOIN users u ON u.id = r.user_id
       ORDER BY r.created_at DESC`,
    )
    .all()
    .map((row) => ({
      id: row.token.slice(0, 8),
      token: row.token,
      username: row.username,
      created_at: row.created_at,
      expires_at: new Date(row.expires_at).toISOString(),
    }));
}

export function revokeSession(token) {
  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(String(token ?? ''));
}

export function tokenFrom(request) {
  const header = String(request.headers?.authorization ?? '');
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return null;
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
  return tentativi().n >= TENTATIVI;
}

export function noteFailure() {
  const voce = tentativi();
  writeSetting(CHIAVE, { n: voce.n + 1, inizio: voce.inizio || Date.now() });
}

export function clearFailures() {
  writeSetting(CHIAVE, { n: 0, inizio: 0 });
}
