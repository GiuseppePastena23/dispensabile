import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routes } from './routes.js';
import { startScheduler } from './push.js';
import { dailyBackup } from './backup.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);

// Le foto arrivano come testo nel corpo della richiesta: alzo il limite a 8 MB.
const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 8 * 1024 * 1024 });

// Difese di base per ogni risposta.
app.addHook('onSend', async (request, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  // La fotocamera serve allo scanner barcode: consento solo a questa app.
  reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=(self)');
  return payload;
});

// Il tunnel espone solo le API. Se una richiesta arriva da Cloudflare (header cf-ray)
// e non è /api, rispondo 404: il sito resta raggiungibile solo in rete locale.
app.addHook('onRequest', async (request, reply) => {
  const viaCloudflare = Boolean(request.headers['cf-ray']);
  if (viaCloudflare && !request.url.startsWith('/api/')) {
    return reply.code(404).send({ error: 'Rotta non trovata' });
  }
});

app.setErrorHandler((error, request, reply) => {
  const status = error.statusCode ?? 500;
  if (status >= 500) request.log.error(error);
  reply.code(status).send({ error: error.message });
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
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Rotta non trovata' });
    return reply.sendFile('index.html');
  });
  app.log.warn(`Frontend servito da ${webDist}`);
} else {
  app.log.warn('Frontend non compilato: solo API');
}

await app.listen({ port, host: '0.0.0.0' });
const address = app.server.address();
const boundPort = typeof address === 'object' && address ? address.port : port;
console.log(`Spesa-App in ascolto su http://127.0.0.1:${boundPort}`);

dailyBackup();
// La copia del giorno si fa anche a server acceso, non solo all'avvio.
setInterval(() => dailyBackup(), 6 * 60 * 60 * 1000);
startScheduler();
