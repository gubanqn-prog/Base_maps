// Service worker: guarda la app y los mapas para usar sin internet
const APP = 'mimapa-app-v5';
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

  // Mapas: solo se guardan las imágenes que ya viste (permitido por la política de OSM).
  // Se reusan hasta 7 días; después se piden de nuevo. Sin internet se muestra lo que haya.
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith((async () => {
      const c = await caches.open(TILES);
      const hit = await c.match(e.request.url);
      const edad = hit ? Date.now() - Number(hit.headers.get('x-guardado') || 0) : Infinity;
      if (hit && edad < 7 * 864e5) return hit;
      try {
        const r = await fetch(e.request.url, { mode: 'cors' });
        if (r.ok) {
          const h = new Headers(r.headers); h.set('x-guardado', String(Date.now()));
          const copia = new Response(await r.clone().blob(), { status: r.status, headers: h });
          c.put(e.request.url, copia);
        }
        return r;
      } catch (err) {
        return hit || new Response('', { status: 504 });
      }
    })());
    return;
  }

  // Búsqueda, lugares y rutas: siempre red (necesitan internet)
  if (url.hostname.includes('nominatim') || url.hostname.includes('routing') || url.hostname.includes('overpass') || url.hostname.includes('valhalla')) return;

  // App: red primero (para tener actualizaciones), caché si no hay señal
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) caches.open(APP).then(c => c.put(e.request, r.clone()));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
