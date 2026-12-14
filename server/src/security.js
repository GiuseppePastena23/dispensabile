// Difese condivise: percorso canonico, limiti di frequenza, controllo push e registro azioni.
import { isIP } from 'node:net';
import { db } from './db.js';

// Un URL può arrivare percent-encoded una o più volte. Il router di Fastify usa
// il percorso decodificato: ogni decisione di sicurezza deve usare lo stesso.
export function safePath(rawUrl) {
  let path;
  try {
    path = new URL(String(rawUrl ?? ''), 'http://local').pathname;
    for (let i = 0; i < 3; i += 1) {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
  } catch {
    return '';
  }

  if (!path || path.includes('\0') || path.includes('\\') || path.split('/').includes('..')) return '';
  return path;
}

// Porte e indirizzi di riserva: non devono essere raggiungibili da una richiesta push.
const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\./,
];

function privateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (isIP(host) === 4) return PRIVATE_V4.some((pattern) => pattern.test(host));
  if (isIP(host) === 6) {
    return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80');
  }
  return false;
}

const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'push.apple.com',
];

export function allowedPushEndpoint(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (privateHost(url.hostname)) return false;

  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`) || host.endsWith('.notify.windows.com'));
}

// Contatori in memoria, separati per rotta/indirizzo/utente. Niente blocco globale.
const buckets = new Map();

export function rateLimit({ bucket, max, windowMs }) {
  return async (request, reply) => {
    const now = Date.now();
    const key = `${bucket}:${request.ip}:${request.user?.id ?? ''}`;
    let entry = buckets.get(key);

    if (!entry || now - entry.start >= windowMs) {
      entry = { start: now, count: 0 };
      buckets.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      return reply.code(429).send({ error: 'Troppe richieste. Riprova tra poco.' });
    }

    // Pulizia opportunistica per non far crescere la mappa all'infinito.
    if (buckets.size > 5000) {
      for (const [other, value] of buckets) {
        if (now - value.start >= windowMs) buckets.delete(other);
      }
    }
    return undefined;
  };
}

// Registro azioni sensibili (accessi, amministrazione, backup).
export function audit(actorId, action, detail = '') {
  try {
    db.prepare('INSERT INTO audit_log (actor_id, action, detail) VALUES (?, ?, ?)').run(
      actorId ?? null,
      String(action),
      String(detail).slice(0, 500),
    );
  } catch {
    // Il registro non deve mai far fallire la richiesta.
  }
}
