// Service worker: guarda la app y los mapas para usar sin internet
const APP = 'mimapa-app-v2';
const TILES = 'mimapa-tiles-v1';
const ARCHIVOS = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(
    ks.filter(k => k !== APP && k !== TILES).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Mapas: primero caché, si no hay, red y se guarda
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(e.request.url);
      if (hit) return hit;
      const r = await fetch(e.request.url, { mode: 'cors' });
      if (r.ok) c.put(e.request.url, r.clone());
      return r;
    }).catch(() => new Response('', { status: 504 })));
    return;
  }

  // Búsqueda, lugares y rutas: siempre red (necesitan internet)
  if (url.hostname.includes('nominatim') || url.hostname.includes('routing') || url.hostname.includes('overpass')) return;

  // App: red primero (para tener actualizaciones), caché si no hay señal
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) caches.open(APP).then(c => c.put(e.request, r.clone()));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
