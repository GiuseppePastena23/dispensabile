// Accesso con utenti e password.
// Password con scrypt asincrono; gettoni salvati solo come hash SHA-256.
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { claimLegacyData, db, seedFoodsFor } from './db.js';
import { badRequest } from './util.js';

const ACCESS_MS = 15 * 60 * 1000;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 128;
const TENTATIVI = 10;
const FINESTRA_MS = 15 * 60 * 1000;

function impronta(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(String(password), salt, 32, (error, key) => {
      if (error) reject(error);
      else resolve(key.toString('hex'));
    });
  });
}

// Hash finto per allineare i tempi quando l'utente non esiste o è disattivo.
const DUMMY_SALT = '0123456789abcdef0123456789abcdef';
const DUMMY_HASH = scryptSync('utente-inesistente', DUMMY_SALT, 32).toString('hex');

function uguale(a, b) {
  const dato = Buffer.from(a, 'hex');
  const atteso = Buffer.from(b, 'hex');
  return dato.length === atteso.length && timingSafeEqual(dato, atteso);
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function checkPasswordPolicy(password) {
  const testo = String(password ?? '');
  if (testo.length < PASSWORD_MIN) throw badRequest('La password ha almeno 12 caratteri');
  if (testo.length > PASSWORD_MAX) throw badRequest('La password è troppo lunga');
  if (!/[a-zA-Z]/.test(testo) || !/[0-9]/.test(testo)) {
    throw badRequest('La password deve contenere almeno una lettera e un numero');
  }
  return testo;
}

function checkUsername(username) {
  const nome = String(username ?? '').trim();
  if (nome.length < 3) throw badRequest('Il nome utente ha almeno 3 caratteri');
  if (nome.length > 40) throw badRequest('Il nome utente è troppo lungo');
  if (!/^[a-zA-Z0-9._-]+$/.test(nome)) throw badRequest('Nel nome utente usa solo lettere, numeri, punto, trattino');
  return nome;
}

export function usersCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function findUser(username) {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username ?? '').trim());
}

export async function createUser({ username, password, role = 'user' }) {
  const nome = checkUsername(username);
  if (findUser(nome)) throw badRequest('Questo nome utente esiste già');
  const passwordTesto = checkPasswordPolicy(password);

  const salt = randomBytes(16).toString('hex');
  const hash = await impronta(passwordTesto, salt);
  const info = db
    .prepare('INSERT INTO users (username, salt, hash, role) VALUES (?, ?, ?, ?)')
    .run(nome, salt, hash, role === 'admin' ? 'admin' : 'user');
  const id = Number(info.lastInsertRowid);
  seedFoodsFor(id);
  return db.prepare('SELECT id, username, role, active, created_at FROM users WHERE id = ?').get(id);
}

// Creazione atomica del primo amministratore: nessuna corsa fra richieste.
export async function createFirstAdmin({ username, password }) {
  const nome = checkUsername(username);
  const passwordTesto = checkPasswordPolicy(password);
  const salt = randomBytes(16).toString('hex');
  const hash = await impronta(passwordTesto, salt);

  let info;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (usersCount() > 0) throw badRequest('L\u2019amministratore c\u2019è già');
    info = db
      .prepare("INSERT INTO users (username, salt, hash, role) VALUES (?, ?, ?, 'admin')")
      .run(nome, salt, hash);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const id = Number(info.lastInsertRowid);
  claimLegacyData(id);
  seedFoodsFor(id);
  return db.prepare('SELECT id, username, role, active, created_at FROM users WHERE id = ?').get(id);
}

export async function setPassword(id, password) {
  const testo = checkPasswordPolicy(password);
  const salt = randomBytes(16).toString('hex');
  const hash = await impronta(testo, salt);
  db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(salt, hash, Number(id));
  revokeUserTokens(Number(id));
}

export function setActive(id, active) {
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, Number(id));
  if (!active) revokeUserTokens(Number(id));
}

export function deleteUser(id) {
  db.prepare('DELETE FROM users WHERE id = ?').run(Number(id));
}

export function activeAdminCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
}

export function userById(id) {
  return db.prepare('SELECT id, username, role, active FROM users WHERE id = ?').get(Number(id));
}

export function listUsers() {
  return db
    .prepare('SELECT id, username, role, active, created_at FROM users ORDER BY id')
    .all()
    .map((row) => ({ ...row, active: Boolean(row.active) }));
}

// Controlla nome e password. Restituisce l'utente attivo, oppure null.
export async function checkPassword(username, password) {
  const testo = String(password ?? '');
  if (testo.length > PASSWORD_MAX) return null;

  const user = findUser(username);
  if (!user || !user.active) {
    // Stesso costo di scrypt anche per utenti inesistenti: niente enumerazione.
    await uguale(await impronta(testo, DUMMY_SALT), DUMMY_HASH);
    return null;
  }

  if (!uguale(await impronta(testo, user.salt), user.hash)) return null;
  return user;
}

function nuovoToken() {
  return randomBytes(32).toString('hex');
}

// Accesso breve più refresh lungo. Al client va il gettono in chiaro, al database l'hash.
export function issueTokens(user) {
  const access = nuovoToken();
  const refresh = nuovoToken();
  const now = Date.now();
  // Pulizia opportunistica: evito che le tabelle dei gettoni crescano all'infinito.
  db.prepare('DELETE FROM access_tokens WHERE expires_at < ?').run(now);
  db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO access_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    hashToken(access),
    user.id,
    now + ACCESS_MS,
  );
  db.prepare('INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    hashToken(refresh),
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
  const hashed = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.active, a.expires_at
       FROM access_tokens a JOIN users u ON u.id = a.user_id
       WHERE a.token = ?`,
    )
    .get(hashed);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM access_tokens WHERE token = ?').run(hashed);
    return null;
  }
  if (!row.active) return null;
  return { id: row.id, username: row.username, role: row.role };
}

// Cambia il refresh token con uno nuovo e restituisce anche un access token.
export function refreshTokens(token) {
  if (!token) return null;
  const hashed = hashToken(token);
  const row = db
    .prepare(
      `SELECT r.token, r.expires_at, u.id, u.username, u.role, u.active
       FROM refresh_tokens r JOIN users u ON u.id = r.user_id
       WHERE r.token = ?`,
    )
    .get(hashed);
  if (!row || !row.active) return null;

  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(row.token);
  if (row.expires_at < Date.now()) return null;

  return issueTokens({ id: row.id, username: row.username, role: row.role });
}

export function revokeRefresh(token) {
  if (!token) return;
  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(hashToken(token));
}

export function revokeUserTokens(userId) {
  db.prepare('DELETE FROM access_tokens WHERE user_id = ?').run(Number(userId));
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(Number(userId));
}

// Elenco sessioni: espongo solo l'identificativo (hash), mai il gettone in chiaro.
export function listSessions() {
  return db
    .prepare(
      `SELECT r.token, r.created_at, r.expires_at, u.username
       FROM refresh_tokens r JOIN users u ON u.id = r.user_id
       ORDER BY r.created_at DESC`,
    )
    .all()
    .map((row) => ({
      id: row.token,
      username: row.username,
      created_at: row.created_at,
      expires_at: new Date(row.expires_at).toISOString(),
    }));
}

export function revokeSession(id) {
  if (!id) return;
  db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(String(id));
}

export function tokenFrom(request) {
  const header = String(request.headers?.authorization ?? '');
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return null;
}

// Poche prove sbagliate: contatori separati per indirizzo e nome utente.
// Un account non può bloccare gli altri.
const attempts = new Map();

function attemptKey(ip, username) {
  return `${String(ip ?? '')}|${String(username ?? '').trim().toLowerCase()}`;
}

export function loginAllowed(ip, username) {
  const key = attemptKey(ip, username);
  const entry = attempts.get(key);
  if (!entry) return true;
  if (Date.now() - entry.start > FINESTRA_MS) {
    attempts.delete(key);
    return true;
  }
  return entry.count < TENTATIVI;
}

export function noteFailure(ip, username) {
  const key = attemptKey(ip, username);
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.start > FINESTRA_MS) {
    attempts.set(key, { count: 1, start: Date.now() });
    return;
  }
  entry.count += 1;
}

export function clearFailures(ip, username) {
  attempts.delete(attemptKey(ip, username));
}
