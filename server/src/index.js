import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routes } from './routes.js';
import { startScheduler } from './push.js';
import { dailyBackup } from './backup.js';
import { safePath } from './security.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

// Limite piccolo di default; la singola rotta delle foto alza il tetto a 8 MB.
const app = Fastify({
  logger: { level: 'warn' },
  bodyLimit: 1024 * 1024,
  maxParamLength: 200,
  trustProxy: false,
});

app.addHook('onRequest', async (request, reply) => {
  const percorso = safePath(request.url);
  if (!percorso) return reply.code(400).send({ error: 'Richiesta non valida' });
  request.safePath = percorso;

  // Il sito (file statici) è raggiungibile anche dal tunnel: gli utenti remoti
  // possono usare l'app. L'amministrazione resta bloccata dal tunnel (routes.js).

  // Difesa CSRF: le richieste che cambiano stato devono venire dalla stessa origine.
  const metodo = String(request.method ?? 'GET').toUpperCase();
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(metodo)) {
    const origin = String(request.headers?.origin ?? '').trim();
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = '';
      }
      const host = String(request.headers?.host ?? '').trim();
      if (!originHost || originHost !== host) {
        return reply.code(403).send({ error: 'Origine non consentita' });
      }
    }
  }
  return undefined;
});

app.addHook('onSend', async (request, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  reply.header('X-DNS-Prefetch-Control', 'off');
  reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  reply.header(
    'Permissions-Policy',
    'geolocation=(), microphone=(), camera=(self), payment=(), usb=()',
  );
  reply.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      // Tesseract (OCR) e CanvasKit di Flutter scaricano moduli da CDN.
      "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://www.gstatic.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https://cdn.jsdelivr.net https://www.gstatic.com https://fonts.gstatic.com",
      "worker-src 'self' blob: https://cdn.jsdelivr.net",
      "child-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );

  if (request.safePath?.startsWith('/api/')) {
    reply.header('Cache-Control', 'no-store');
  }
  return payload;
});

app.setErrorHandler((error, request, reply) => {
  const status = error.statusCode ?? 500;
  if (status >= 500) {
    request.log.error(error);
    return reply.code(500).send({ error: 'Errore interno del server' });
  }
  return reply.code(status).send({ error: error.message });
});

await app.register(routes);

const candidates = [
  process.env.WEB_DIST,
  join(here, '..', 'public'),
  join(here, '..', '..', 'web', 'dist'),
].filter(Boolean);

const webDist = candidates.find((path) => existsSync(join(path, 'index.html')));

if (webDist) {
  await app.register(fastifyStatic, { root: webDist, prefix: '/' });
  app.setNotFoundHandler((request, reply) => {
    if (request.safePath?.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Rotta non trovata' });
    }
    return reply.sendFile('index.html');
  });
  app.log.warn(`Frontend servito da ${webDist}`);
} else {
  app.log.warn('Frontend non compilato: solo API');
}

await app.listen({ port, host });
const address = app.server.address();
const boundPort = typeof address === 'object' && address ? address.port : port;
console.log(`Spesa-App in ascolto su http://127.0.0.1:${boundPort}`);

dailyBackup();
// La copia del giorno si fa anche a server acceso, non solo all'avvio.
setInterval(() => dailyBackup(), 6 * 60 * 60 * 1000);
startScheduler();
