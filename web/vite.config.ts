import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Dopo la build scrivo nel service worker i file da tenere per l'uso offline.
function precacheServiceWorker(): Plugin {
  return {
    name: 'precache-service-worker',
    apply: 'build',
    closeBundle() {
      const dist = join(process.cwd(), 'dist');
      const html = readFileSync(join(dist, 'index.html'), 'utf8');
      const fromHtml = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
      const fromFolder = readdirSync(join(dist, 'assets'))
        .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
        .map((name) => `/assets/${name}`);
      const assets = [...new Set([...fromHtml, ...fromFolder])];
      const files = [
        '/', '/index.html', '/manifest.webmanifest',
        '/icon.svg', '/icon-180.png', '/icon-192.png', '/icon-512.png',
        ...assets,
      ];

      const swPath = join(dist, 'sw.js');
      const sw = readFileSync(swPath, 'utf8');
      writeFileSync(swPath, sw.replace(/const PRECACHE = \[[^\]]*\];/, `const PRECACHE = ${JSON.stringify(files)};`));
    },
  };
}

export default defineConfig({
  plugins: [react(), precacheServiceWorker()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
    },
  },
});
