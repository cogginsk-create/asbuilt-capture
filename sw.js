// Offline cache for the app shell and viewed map tiles. Bump VERSION on every release.
const VERSION = 'asbuilt-v3';
const TILES = 'asbuilt-tiles-v1';
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.openstreetmap.org'];
const MAX_TILES = 4000;
const SHELL = ['./', 'index.html', 'app.js?v=3', 'lib.js?v=3', 'map.js?v=3', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/fonts/inter-tight-latin-wght-normal.woff2', 'vendor/fonts/jetbrains-mono-latin-500-normal.woff2', 'vendor/fonts/jetbrains-mono-latin-700-normal.woff2', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function trimTiles() {
  const c = await caches.open(TILES), keys = await c.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES + 500).map(k => c.delete(k)));
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Map tiles: cache first, so areas already viewed still show with no signal
  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(TILES).then(c => c.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok || r.type === 'opaque') { c.put(e.request, r.clone()); trimTiles(); }
      return r;
    }))));
    return;
  }
  if (url.origin !== location.origin) return;
  // App files: network first so updates arrive when online; cache when offline
  e.respondWith(
    fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
