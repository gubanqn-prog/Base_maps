// Mi Mapa — web app con OpenStreetMap, rutas, navegación por voz y mapas offline
'use strict';

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_CACHE = 'mimapa-tiles-v1';
const OVERPASS = 'https://overpass-api.de/api/interpreter';
// Ruteo con Valhalla (servidor público de FOSSGIS, el mismo que usa openstreetmap.org)
const VALHALLA = 'https://valhalla1.openstreetmap.de/route?json=';
const COSTING = { car: 'auto', bike: 'bicycle', foot: 'pedestrian' };
// Tipos de maniobra de Valhalla → [tipo, giro] usados por las indicaciones
const TIPOS_VH = {
  1: ['depart', ''], 2: ['depart', ''], 3: ['depart', ''], 4: ['arrive', ''], 5: ['arrive', ''], 6: ['arrive', ''],
  7: ['continue', 'straight'], 8: ['continue', 'straight'], 9: ['turn', 'slight right'], 10: ['turn', 'right'],
  11: ['turn', 'sharp right'], 12: ['turn', 'uturn'], 13: ['turn', 'uturn'], 14: ['turn', 'sharp left'],
  15: ['turn', 'left'], 16: ['turn', 'slight left'], 17: ['continue', 'straight'], 18: ['on ramp', 'right'],
  19: ['on ramp', 'left'], 20: ['off ramp', 'right'], 21: ['off ramp', 'left'], 22: ['continue', 'straight'],
  23: ['fork', 'slight right'], 24: ['fork', 'slight left'], 25: ['merge', ''], 26: ['roundabout', ''],
  27: ['exit roundabout', ''], 28: ['ferry', ''], 29: ['ferry exit', ''],
};
// Opciones para evitar (se guardan en el celular)
let evitar = (() => { try { return JSON.parse(localStorage.getItem('evitar')) || {}; } catch (e) { return {}; } })();
function opcionesCosto() {
  const o = {};
  if (modo === 'car') {
    if (evitar.peajes) { o.use_tolls = 0; o.exclude_tolls = true; }
    if (evitar.autopistas) { o.use_highways = 0; o.exclude_highways = true; }
    if (evitar.ripio) o.exclude_unpaved = true;
    if (evitar.ferry) { o.use_ferry = 0; o.exclude_ferries = true; }
  } else {
    if (evitar.ripio) { o.exclude_unpaved = true; if (modo === 'bike') o.avoid_bad_surfaces = 1; }
    if (evitar.ferry) { o.use_ferry = 0; o.exclude_ferries = true; }
  }
  return o;
}
// Distancias (m) para avisar por voz según el modo
const AVISOS = {
  car:  { lejos: 400, cerca: 60, llegada: 30 },
  bike: { lejos: 150, cerca: 30, llegada: 20 },
  foot: { lejos: 80,  cerca: 15, llegada: 15 },
};
const DESVIO_M = 50;            // metros fuera de la ruta para recalcular

// Categorías de "lugares cercanos"
const CATS = [
  { k: 'nafta',    ico: '⛽', txt: 'Nafta',      ov: 'nwr["amenity"="fuel"]',                              m: t => t.amenity === 'fuel' },
  { k: 'farmacia', ico: '💊', txt: 'Farmacia',   ov: 'nwr["amenity"="pharmacy"]',                          m: t => t.amenity === 'pharmacy' },
  { k: 'comida',   ico: '🍔', txt: 'Comida',     ov: 'nwr["amenity"~"^(restaurant|fast_food|cafe)$"]',      m: t => /^(restaurant|fast_food|cafe)$/.test(t.amenity || '') },
  { k: 'cajero',   ico: '🏧', txt: 'Cajero',     ov: 'nwr["amenity"~"^(atm|bank)$"]',                       m: t => /^(atm|bank)$/.test(t.amenity || '') },
  { k: 'super',    ico: '🛒', txt: 'Súper',      ov: 'nwr["shop"~"^(supermarket|convenience)$"]',           m: t => /^(supermarket|convenience)$/.test(t.shop || '') },
  { k: 'salud',    ico: '🏥', txt: 'Hospital',   ov: 'nwr["amenity"~"^(hospital|clinic)$"]',                m: t => /^(hospital|clinic)$/.test(t.amenity || '') },
  { k: 'estac',    ico: '🅿️', txt: 'Estacionar', ov: 'nwr["amenity"="parking"]',                           m: t => t.amenity === 'parking' },
  { k: 'hotel',    ico: '🏨', txt: 'Hotel',      ov: 'nwr["tourism"~"^(hotel|hostel|motel|guest_house)$"]', m: t => /^(hotel|hostel|motel|guest_house)$/.test(t.tourism || '') },
];
const TIPOS = {
  fuel: 'Estación de servicio', pharmacy: 'Farmacia', restaurant: 'Restaurante', fast_food: 'Comida rápida', cafe: 'Café',
  atm: 'Cajero', bank: 'Banco', supermarket: 'Supermercado', convenience: 'Almacén', hospital: 'Hospital', clinic: 'Clínica',
  parking: 'Estacionamiento', hotel: 'Hotel', hostel: 'Hostel', motel: 'Motel', guest_house: 'Hospedaje', school: 'Escuela',
  police: 'Policía', park: 'Plaza / parque', bar: 'Bar', pub: 'Bar', bakery: 'Panadería', hardware: 'Ferretería',
  place_of_worship: 'Templo', townhall: 'Municipalidad', bus_station: 'Terminal', university: 'Universidad',
  museum: 'Museo', ice_cream: 'Heladería', kiosk: 'Kiosco', butcher: 'Carnicería', car_repair: 'Taller mecánico',
};

// ---------- Estado ----------
let modo = localStorage.getItem('modo') || 'car';
let miPos = null;            // L.LatLng
let precision = null;
let destino = null;          // {latlng, nombre}
let ruta = null;             // {coords:[[lat,lng]], steps:[], distance, duration}
let navegando = false;
let paso = 1;                // índice del próximo maneuver
let avisado = {};            // avisos ya dichos por paso
let fueraCount = 0;
let vozOn = localStorage.getItem('voz') !== '0';
let seguir = true;
let wakeLock = null;
let recalculando = false;
let descargando = false;  // descarga de zona en curso

// ---------- Mapa ----------
const map = L.map('map', { zoomControl: false }).setView([-34.6037, -58.3816], 13);
L.tileLayer(TILE_URL, {
  maxZoom: 19, crossOrigin: true,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

const yoMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="yo"></div>', iconSize: [24, 24] }) });
const precCirc = L.circle([0, 0], { radius: 1, weight: 1, fillOpacity: .1 });
const capaResultados = L.layerGroup().addTo(map);
let capaZonas = null;
let destMarker = null;
let lineaRuta = null;
let alternativas = [];   // rutas posibles; ruta = la elegida
const capaAlt = L.layerGroup().addTo(map);

map.on('dragstart', () => { seguir = false; });
map.on('click', () => { if (!navegando) cerrarResultados(); });

// ---------- Utilidades ----------
const $ = (id) => document.getElementById(id);
function toast(msg, ms = 2500) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('oculto');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('oculto'), ms);
}
function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : (Math.round(m / 10) * 10) + ' m'; }
function fmtTiempo(s) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; }
function fmtMB(b) { return b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(1) + ' MB'; }
function norm(s) { return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function dist(a, b) { // metros, a y b = [lat,lng]
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function distASegmento(p, a, b) { // proyección local en metros
  const r = Math.PI / 180, k = Math.cos(p[0] * r) * 111320, kl = 110540;
  const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * kl;
  const bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * kl;
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function acumulados(c) { const cum = [0]; for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + dist(c[i - 1], c[i])); return cum; }
// Devuelve {d: metros fuera de la ruta, along: metros desde el inicio de la ruta}
function proyectar(p) {
  const c = ruta.coords, cum = ruta.cum || (ruta.cum = acumulados(c));
  const r = Math.PI / 180, k = Math.cos(p[0] * r) * 111320, kl = 110540;
  let best = { d: Infinity, along: 0 };
  for (let i = 0; i < c.length - 1; i++) {
    const ax = (c[i][1] - p[1]) * k, ay = (c[i][0] - p[0]) * kl;
    const bx = (c[i + 1][1] - p[1]) * k, by = (c[i + 1][0] - p[0]) * kl;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, along: cum[i] + t * (cum[i + 1] - cum[i]) };
  }
  return best;
}
function refPos() { const c = miPos || map.getCenter(); return [c.lat, c.lng]; }

// ---------- Voz ----------
function hablar(txt) {
  if (!vozOn || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(txt);
  const voces = speechSynthesis.getVoices();
  u.voice = voces.find(v => v.lang === 'es-AR') || voces.find(v => v.lang.startsWith('es')) || null;
  u.lang = u.voice ? u.voice.lang : 'es-AR';
  speechSynthesis.speak(u);
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => {};

// ---------- Indicaciones en castellano ----------
const GIROS = {
  'uturn': 'Pegá la vuelta en U', 'sharp right': 'Doblá cerrado a la derecha', 'right': 'Doblá a la derecha',
  'slight right': 'Mantenete a la derecha', 'straight': 'Seguí derecho', 'slight left': 'Mantenete a la izquierda',
  'left': 'Doblá a la izquierda', 'sharp left': 'Doblá cerrado a la izquierda',
};
const ORD = ['', 'primera', 'segunda', 'tercera', 'cuarta', 'quinta', 'sexta', 'séptima', 'octava'];
function lado(mod) { return (mod || '').includes('left') ? 'izquierda' : 'derecha'; }
function indicacion(step) {
  const m = step.maneuver, mod = m.modifier, nombre = step.name || step.ref || '';
  const por = nombre ? ` por ${nombre}` : '';
  switch (m.type) {
    case 'depart': return `Arrancá${por}`;
    case 'arrive': return 'Llegaste a destino';
    case 'roundabout': case 'rotary':
      return m.exit ? `En la rotonda, tomá la ${ORD[m.exit] || m.exit + 'ª'} salida${por}` : `Entrá a la rotonda${por}`;
    case 'roundabout turn': return `En la rotonda, ${(GIROS[mod] || 'seguí').toLowerCase()}${por}`;
    case 'exit roundabout': case 'exit rotary': return `Salí de la rotonda${por}`;
    case 'fork': return `En la bifurcación, mantenete a la ${lado(mod)}${por}`;
    case 'merge': return `Incorporate${por}`;
    case 'on ramp': return `Tomá la rampa${por}`;
    case 'off ramp': return `Tomá la salida a la ${lado(mod)}${por}`;
    case 'end of road': return `Al final de la calle, doblá a la ${lado(mod)}${por}`;
    case 'new name': case 'continue':
      if (!mod || mod === 'straight') return `Seguí derecho${por}`;
      return (GIROS[mod] || 'Seguí') + por;
    case 'ferry': return `Tomá el ferry${por}`;
    case 'ferry exit': return `Bajá del ferry${por}`;
    default: return GIROS[mod] ? GIROS[mod] + por : (step.instruccion || 'Seguí' + por);
  }
}

// ---------- Ubicación ----------
function iniciarGPS() {
  if (!('geolocation' in navigator)) { toast('Tu navegador no soporta GPS'); return; }
  navigator.geolocation.watchPosition(onPos, (e) => toast('GPS: ' + e.message), {
    enableHighAccuracy: true, maximumAge: 2000, timeout: 20000,
  });
}
let ultimaLect = null;   // {lat,lng,t} para calcular velocidad
let velocidad = 0;       // m/s, suavizada
let recorrido = 0;       // metros recorridos desde que arrancó la navegación
function onPos(p) {
  const primera = !miPos;
  const ahora = [p.coords.latitude, p.coords.longitude], t = p.timestamp || Date.now();
  if (ultimaLect && p.coords.accuracy < 50) {
    const d = dist([ultimaLect.lat, ultimaLect.lng], ahora), dt = (t - ultimaLect.t) / 1000;
    const v = (p.coords.speed != null && !isNaN(p.coords.speed)) ? p.coords.speed : (dt > 0 ? d / dt : 0);
    velocidad = v < 0.5 ? 0 : velocidad * 0.5 + v * 0.5;
    if (navegando && d > 3 && d < 500) recorrido += d;  // ignora ruido y saltos del GPS
  }
  if (p.coords.accuracy < 50) ultimaLect = { lat: ahora[0], lng: ahora[1], t };
  miPos = L.latLng(ahora[0], ahora[1]);
  precision = p.coords.accuracy;
  yoMarker.setLatLng(miPos).addTo(map);
  precCirc.setLatLng(miPos).setRadius(precision).addTo(map);
  if (primera && !ruta) map.setView(miPos, 16);
  if (navegando) { if (seguir) map.panTo(miPos); actualizarNav(); }
}
$('btnUbicar').onclick = () => {
  seguir = true;
  if (miPos) map.setView(miPos, Math.max(map.getZoom(), 16)); else toast('Buscando tu ubicación…');
};

// ---------- Base de datos local (IndexedDB) ----------
const dbP = new Promise((res, rej) => {
  const r = indexedDB.open('mimapa', 1);
  r.onupgradeneeded = () => {
    const db = r.result;
    db.createObjectStore('zonas', { keyPath: 'id' });
    db.createObjectStore('lugares', { autoIncrement: true }).createIndex('zona', 'z');
  };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function dbGetAll(store) { const db = await dbP; return req2p(db.transaction(store).objectStore(store).getAll()); }
async function dbPut(store, v) { const db = await dbP; return req2p(db.transaction(store, 'readwrite').objectStore(store).put(v)); }
async function dbAddMany(store, vals) {
  const db = await dbP;
  return new Promise((res, rej) => {
    const t = db.transaction(store, 'readwrite'), s = t.objectStore(store);
    vals.forEach(v => s.add(v)); t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}
async function dbBorrarZona(id) {
  const db = await dbP;
  return new Promise((res, rej) => {
    const t = db.transaction(['zonas', 'lugares'], 'readwrite'), lug = t.objectStore('lugares');
    t.objectStore('zonas').delete(id);
    const c = lug.index('zona').openKeyCursor(IDBKeyRange.only(id));
    c.onsuccess = () => { const cur = c.result; if (cur) { lug.delete(cur.primaryKey); cur.continue(); } };
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}
async function dbBorrarTodo() {
  const db = await dbP;
  return new Promise((res, rej) => {
    const t = db.transaction(['zonas', 'lugares'], 'readwrite');
    t.objectStore('zonas').clear(); t.objectStore('lugares').clear();
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}
let lugaresCache = null;
async function lugaresLocales() { if (!lugaresCache) lugaresCache = await dbGetAll('lugares'); return lugaresCache; }

// ---------- Favoritos e historial ----------
const leer = (k) => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch (e) { return []; } };
const guardar = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const cerca = (a, b) => dist([a.lat, a.lng], [b.lat, b.lng]) < 30;

function agregarReciente(nombre, ll) {
  const r = leer('recientes').filter(x => !cerca(x, ll));
  r.unshift({ nombre, lat: ll.lat, lng: ll.lng });
  guardar('recientes', r.slice(0, 15));
}
function esFavorito(ll) { return leer('favoritos').some(f => cerca(f, ll)); }
function actualizarEstrella() { $('btnFav').textContent = destino && esFavorito(destino.latlng) ? '★' : '☆'; }
$('btnFav').onclick = () => {
  if (!destino) return;
  let favs = leer('favoritos');
  if (esFavorito(destino.latlng)) {
    favs = favs.filter(f => !cerca(f, destino.latlng)); toast('Quitado de favoritos');
  } else {
    const nombre = prompt('Nombre del favorito (ej: Casa, Trabajo):', destino.nombre);
    if (!nombre) return;
    favs.push({ nombre, lat: destino.latlng.lat, lng: destino.latlng.lng }); toast('Guardado en favoritos ⭐');
  }
  guardar('favoritos', favs); actualizarEstrella();
};

// ---------- Lista de resultados ----------
function cerrarResultados() { $('resultados').innerHTML = ''; capaResultados.clearLayers(); }
function titulo(txt) { const d = document.createElement('div'); d.className = 'titulo'; d.textContent = txt; $('resultados').appendChild(d); }
function mensaje(txt) { const d = document.createElement('div'); d.textContent = txt; $('resultados').appendChild(d); }
function item(nombre, sub, lat, lng, onBorrar) {
  const d = document.createElement('div'); d.className = 'item';
  const a = document.createElement('span'); a.textContent = nombre; d.appendChild(a);
  const b = document.createElement('small'); b.textContent = sub || ''; d.appendChild(b);
  if (onBorrar) {
    const x = document.createElement('span'); x.className = 'borrar'; x.textContent = '✕';
    x.onclick = (e) => { e.stopPropagation(); onBorrar(); }; d.appendChild(x);
  }
  d.onclick = () => { cerrarResultados(); $('q').blur(); ponerDestino(L.latLng(lat, lng), nombre.replace(/^(⭐|🕘) /, '')); };
  $('resultados').appendChild(d);
}
function subDist(lat, lng) { return fmtDist(dist(refPos(), [lat, lng])); }

// Accesos rápidos: cercanos, favoritos, recientes
function mostrarAccesos() {
  cerrarResultados();
  titulo('Cerca tuyo');
  const chips = document.createElement('div'); chips.className = 'chips';
  CATS.forEach(c => {
    const b = document.createElement('button'); b.textContent = `${c.ico} ${c.txt}`;
    b.onclick = () => buscarCercanos(c); chips.appendChild(b);
  });
  $('resultados').appendChild(chips);
  const favs = leer('favoritos');
  if (favs.length) {
    titulo('Favoritos');
    favs.forEach((f, i) => item('⭐ ' + f.nombre, subDist(f.lat, f.lng), f.lat, f.lng, () => {
      const v = leer('favoritos'); v.splice(i, 1); guardar('favoritos', v); actualizarEstrella(); mostrarAccesos();
    }));
  }
  const rec = leer('recientes');
  if (rec.length) {
    titulo('Recientes');
    rec.slice(0, 8).forEach((r, i) => item('🕘 ' + r.nombre, subDist(r.lat, r.lng), r.lat, r.lng, () => {
      const v = leer('recientes'); v.splice(i, 1); guardar('recientes', v); mostrarAccesos();
    }));
  }
}
$('q').addEventListener('focus', () => { if (!$('q').value.trim()) mostrarAccesos(); });
$('q').addEventListener('input', () => { if (!$('q').value.trim()) mostrarAccesos(); });

// ---------- Búsqueda ----------
async function buscar() {
  const q = $('q').value.trim(); if (!q) { mostrarAccesos(); return; }
  cerrarResultados();
  // Favoritos que coinciden, siempre primero
  const nq = norm(q);
  leer('favoritos').filter(f => norm(f.nombre).includes(nq))
    .forEach(f => item('⭐ ' + f.nombre, subDist(f.lat, f.lng), f.lat, f.lng));

  if (navigator.onLine) {
    mensaje('Buscando…');
    try {
      const b = map.getBounds();
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=10&accept-language=es&q=' +
        encodeURIComponent(q) + `&viewbox=${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`;
      const data = await (await fetch(url)).json();
      $('resultados').lastChild.remove(); // "Buscando…"
      if (!data.length) mensaje('No encontré nada en internet');
      data.forEach(d => item(d.display_name.split(',').slice(0, 2).join(','), subDist(+d.lat, +d.lon), +d.lat, +d.lon));
      return;
    } catch (e) {
      $('resultados').lastChild.remove();
      // sin respuesta: sigue con la búsqueda local
    }
  }
  await buscarLocal(q);
}
async function buscarLocal(q) {
  const lugares = await lugaresLocales();
  if (!lugares.length) { mensaje('Sin internet y sin zonas descargadas. Descargá zonas desde 🗺️.'); return; }
  const ABREV = { av: 'avenida', 'av.': 'avenida', gral: 'general', 'gral.': 'general', pte: 'presidente', 'pte.': 'presidente', dr: 'doctor', 'dr.': 'doctor', sta: 'santa', 'sta.': 'santa' };
  const palabras = norm(q).split(/\s+/).filter(Boolean).map(w => ABREV[w] || w), p0 = palabras[0], ref = refPos();
  const res = lugares.filter(l => palabras.every(w => l.s.includes(w)))
    .map(l => ({ l, d: dist(ref, [l.lat, l.lng]), pri: l.s.startsWith(p0) ? 0 : 1 }))
    .sort((a, b) => a.pri - b.pri || a.d - b.d).slice(0, 25);
  titulo('Sin internet · zonas descargadas');
  if (!res.length) { mensaje('No encontré nada en tus zonas descargadas'); return; }
  res.forEach(({ l, d }) => item(`${l.n} · ${l.d}`, fmtDist(d), l.lat, l.lng));
}
$('btnBuscar').onclick = buscar;
$('q').addEventListener('keydown', e => { if (e.key === 'Enter') { buscar(); $('q').blur(); } });

// ---------- Lugares cercanos ----------
function tipoDe(t) {
  if (t.highway) return 'Calle';
  if (t.place) return 'Localidad';
  const v = t.amenity || t.shop || t.tourism || t.leisure || '';
  return TIPOS[v] || v.replace(/_/g, ' ');
}
function aLugar(el, zona) {
  const t = el.tags || {}, c = el.center || el;
  if (c.lat == null) return null;
  const cat = CATS.find(x => x.m(t));
  const n = t.name || t.brand || t.operator || (cat ? cat.txt : '');
  if (!n) return null;
  return { z: zona, n, d: tipoDe(t), k: cat ? cat.k : '', lat: c.lat, lng: c.lon, s: norm(n) };
}
async function overpass(q) {
  const r = await fetch(OVERPASS, {
    method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!r.ok) throw new Error('Overpass ' + r.status);
  return (await r.json()).elements || [];
}
async function buscarCercanos(cat) {
  cerrarResultados(); $('q').blur();
  const ref = refPos();
  let lista = [], local = false;
  if (navigator.onLine) {
    mensaje(`Buscando ${cat.txt.toLowerCase()} cerca…`);
    try {
      const radio = modo === 'foot' ? 1500 : 5000;
      const els = await overpass(`[out:json][timeout:25];(${cat.ov}(around:${radio},${ref[0]},${ref[1]}););out tags center 100;`);
      lista = els.map(e => aLugar(e, '')).filter(Boolean);
    } catch (e) { local = true; }
    $('resultados').innerHTML = '';
  } else local = true;
  if (local) lista = (await lugaresLocales()).filter(l => l.k === cat.k);

  lista = lista.map(l => ({ ...l, dd: dist(ref, [l.lat, l.lng]) })).sort((a, b) => a.dd - b.dd).slice(0, 25);
  titulo(`${cat.ico} ${cat.txt}${local ? ' · sin internet' : ''}`);
  if (!lista.length) { mensaje(local ? 'Nada en tus zonas descargadas' : 'No encontré nada cerca'); return; }
  lista.forEach(l => {
    item(l.n, fmtDist(l.dd), l.lat, l.lng);
    const btn = document.createElement('button'); btn.textContent = 'Ir acá';
    btn.onclick = () => { cerrarResultados(); ponerDestino(L.latLng(l.lat, l.lng), l.n); };
    const cont = document.createElement('div'); cont.innerHTML = `<b></b><br>${fmtDist(l.dd)}<br>`;
    cont.querySelector('b').textContent = l.n; cont.appendChild(btn);
    L.circleMarker([l.lat, l.lng], { radius: 8, color: '#e65100', fillOpacity: .8 }).bindPopup(cont).addTo(capaResultados);
  });
  map.fitBounds(L.latLngBounds(lista.map(l => [l.lat, l.lng]).concat([ref])), { padding: [40, 40], maxZoom: 16 });
}

// Mantener apretado (o clic derecho) en el mapa = destino
map.on('contextmenu', e => ponerDestino(e.latlng, 'Punto elegido'));

function ponerDestino(latlng, nombre) {
  destino = { latlng, nombre };
  agregarReciente(nombre, latlng);
  if (destMarker) destMarker.remove();
  destMarker = L.marker(latlng).addTo(map).bindPopup(nombre);
  calcularRuta();
}

// ---------- Modos ----------
document.querySelectorAll('.modo').forEach(b => {
  b.classList.toggle('activo', b.dataset.modo === modo);
  b.onclick = () => {
    modo = b.dataset.modo; localStorage.setItem('modo', modo);
    document.querySelectorAll('.modo').forEach(x => x.classList.toggle('activo', x === b));
    if (destino) calcularRuta();
  };
});

// ---------- Evitar peajes, autopistas, ripio, ferry ----------
document.querySelectorAll('.ev').forEach(b => {
  b.classList.toggle('activo', !!evitar[b.dataset.ev]);
  b.onclick = () => {
    evitar[b.dataset.ev] = !evitar[b.dataset.ev];
    localStorage.setItem('evitar', JSON.stringify(evitar));
    b.classList.toggle('activo', evitar[b.dataset.ev]);
    if (destino && !navegando) calcularRuta();
  };
});

// ---------- Ruteo (OSRM) ----------
async function calcularRuta(silencioso = false) {
  if (!destino) return;
  if (!miPos) { toast('Todavía no tengo tu ubicación'); return; }
  if (!navigator.onLine) { ofrecerOtraApp('Sin internet no puedo calcular rutas nuevas.'); return; }
  const o = miPos, d = destino.latlng;
  const pedido = {
    locations: [{ lat: o.lat, lon: o.lng }, { lat: d.lat, lon: d.lng }],
    costing: COSTING[modo], costing_options: { [COSTING[modo]]: opcionesCosto() },
    language: 'es-ES', units: 'kilometers',
    alternates: silencioso ? 0 : 2,   // al recalcular en marcha, solo la mejor
  };
  if (!silencioso) toast('Calculando rutas…');
  try {
    const r = await fetch(VALHALLA + encodeURIComponent(JSON.stringify(pedido)));
    const data = await r.json();
    if (!data.trip) {
      const evita = Object.values(evitar).some(Boolean);
      throw new Error(evita ? 'no hay ruta con esas opciones (probá sacar alguna en ⚙️)' : (data.error || 'sin ruta'));
    }
    const viajes = [data.trip].concat((data.alternates || []).map(a => a.trip || a).filter(t => t && t.legs));
    alternativas = viajes.map(t => armarRuta(t, d));
    elegirRuta(0, !silencioso);
  } catch (e) { toast('No pude calcular la ruta: ' + e.message, 4000); }
}

// Convierte la respuesta de Valhalla al formato que usa la navegación
function armarRuta(trip, d) {
  const coords = [], steps = [];
  trip.legs.forEach(leg => {
    const base = coords.length, pts = decodificar(leg.shape);
    pts.forEach(p => coords.push(p));
    leg.maneuvers.forEach(m => {
      const [tipo, mod] = TIPOS_VH[m.type] || ['otro', ''];
      const ll = pts[m.begin_shape_index] || pts[0];
      steps.push({
        name: (m.street_names || [])[0] || '', distance: (m.length || 0) * 1000, instruccion: m.instruction,
        maneuver: { type: tipo, modifier: mod, exit: m.roundabout_exit_count, location: [ll[1], ll[0]] },
      });
    });
  });
  const s = trip.summary || {};
  return {
    coords, steps, distance: (s.length || 0) * 1000, duration: s.time || 0, modo,
    peaje: !!s.has_toll, autopista: !!s.has_highway, ferry: !!s.has_ferry,
    destino: { lat: d.lat, lng: d.lng, nombre: destino.nombre },
  };
}

// Polyline con 6 decimales (formato de Valhalla) → [[lat,lng], ...]
function decodificar(str) {
  const out = []; let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let res = 0, sh = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
      const v = (res & 1) ? ~(res >> 1) : (res >> 1);
      if (k === 0) lat += v; else lng += v;
    }
    out.push([lat / 1e6, lng / 1e6]);
  }
  return out;
}

function elegirRuta(i, encuadrar) {
  ruta = alternativas[i];
  localStorage.setItem('ultimaRuta', JSON.stringify(ruta));
  dibujarRuta(encuadrar);
}

function etiquetas(r) {
  return [r.peaje ? '💰 peaje' : 'sin peaje', r.autopista ? '🛣 autopista' : '', r.ferry ? '⛴ ferry' : ''].filter(Boolean).join(' · ');
}

function dibujarRuta(encuadrar) {
  ruta.cum = acumulados(ruta.coords);
  if (lineaRuta) lineaRuta.remove();
  capaAlt.clearLayers();
  // alternativas en gris, tocables
  alternativas.forEach((r, i) => {
    if (r === ruta) return;
    L.polyline(r.coords, { color: '#757575', weight: 6, opacity: .6 }).on('click', () => elegirRuta(i, false)).addTo(capaAlt);
  });
  lineaRuta = L.polyline(ruta.coords, { color: '#1565c0', weight: 7, opacity: .9 }).addTo(map);
  if (encuadrar) {
    const b = lineaRuta.getBounds(); alternativas.forEach(r => b.extend(L.latLngBounds(r.coords)));
    map.fitBounds(b, { padding: [40, 200] });
  }
  // tarjetas para elegir ruta
  const res = $('resumen'); res.innerHTML = '';
  const dest = document.createElement('div'); dest.className = 'destino'; dest.textContent = '→ ' + destino.nombre; res.appendChild(dest);
  (alternativas.length ? alternativas : [ruta]).forEach((r, i) => {
    const c = document.createElement('div'); c.className = 'opRuta' + (r === ruta ? ' sel' : '');
    c.innerHTML = '<b></b> · <span class="t"></span><div class="tags"></div>';
    c.querySelector('b').textContent = fmtTiempo(r.duration);
    c.querySelector('.t').textContent = fmtDist(r.distance) + (alternativas.length > 1 ? `  (ruta ${i + 1})` : '');
    c.querySelector('.tags').textContent = etiquetas(r);
    c.onclick = () => { if (r !== ruta) elegirRuta(i, false); };
    res.appendChild(c);
  });
  const ol = $('pasos'); ol.innerHTML = '';
  ruta.steps.forEach((s, i) => {
    const li = document.createElement('li'); li.id = 'p' + i;
    li.textContent = indicacion(s) + (s.distance ? ` (${fmtDist(s.distance)})` : '');
    li.onclick = () => map.setView([s.maneuver.location[1], s.maneuver.location[0]], 17);
    ol.appendChild(li);
  });
  $('panel').classList.remove('oculto'); document.body.classList.add('con-panel');
  $('btnVoz').textContent = vozOn ? '🔊' : '🔇';
  actualizarEstrella();
}

// ---------- Navegación ----------
function locStep(i) { const l = ruta.steps[i].maneuver.location; return [l[1], l[0]]; }

function iniciarNav() {
  if (!ruta) return;
  navegando = true; seguir = true; paso = 1; avisado = {}; fueraCount = 0; recorrido = 0;
  $('stats').classList.remove('oculto'); $('resumen').classList.add('oculto');
  cerrarResultados();
  $('top').classList.add('oculto'); $('banner').classList.remove('oculto');
  $('btnNavegar').textContent = '⏸ Pausar';
  if (miPos) map.setView(miPos, 17);
  pedirWakeLock();
  hablar(indicacion(ruta.steps[0]) + '. ' + (ruta.steps[1] ? 'Después, ' + indicacion(ruta.steps[1]).toLowerCase() : ''));
  actualizarNav();
}
function pararNav() {
  navegando = false;
  $('stats').classList.add('oculto'); $('resumen').classList.remove('oculto');
  $('top').classList.remove('oculto'); $('banner').classList.add('oculto');
  $('btnNavegar').textContent = '▶ Iniciar';
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

function actualizarNav() {
  if (!ruta || !miPos || paso >= ruta.steps.length) return;
  const p = [miPos.lat, miPos.lng], cfg = AVISOS[ruta.modo || modo];

  // ¿Pasamos algún giro? (también salta si ya estamos más cerca del siguiente)
  while (paso < ruta.steps.length - 1 &&
         (dist(p, locStep(paso)) < cfg.llegada || (dist(p, locStep(paso + 1)) < dist(p, locStep(paso)) && dist(p, locStep(paso)) < 60))) {
    paso++;
  }
  const s = ruta.steps[paso], d = dist(p, locStep(paso)), txt = indicacion(s);
  $('bannerDist').textContent = fmtDist(d);
  $('bannerTxt').textContent = txt;
  document.querySelectorAll('#pasos li').forEach((li, i) => li.classList.toggle('actual', i === paso));

  const a = avisado[paso] || (avisado[paso] = {});
  if (s.maneuver.type === 'arrive' && d < cfg.llegada) {
    hablar('Llegaste a destino'); toast('¡Llegaste! 🎉', 4000); pararNav(); return;
  }
  if (d <= cfg.cerca && !a.cerca) { a.cerca = a.lejos = true; hablar(txt); }
  else if (d <= cfg.lejos && d > cfg.cerca * 2 && !a.lejos) { a.lejos = true; hablar(`En ${fmtDist(d)}, ${txt.charAt(0).toLowerCase() + txt.slice(1)}`); }

  // Desvío: recalcular si estamos lejos de la ruta varias lecturas seguidas
  const pr = proyectar(p);
  actualizarStats(pr.along);
  if ((precision || 0) < 40 && pr.d > DESVIO_M) fueraCount++; else fueraCount = 0;
  if (fueraCount >= 3 && !recalculando) {
    fueraCount = 0;
    if (navigator.onLine) {
      recalculando = true; hablar('Recalculando');
      calcularRuta(true).then(() => { paso = 1; avisado = {}; }).finally(() => { recalculando = false; });
    } else ofrecerOtraApp('Te saliste de la ruta y no hay internet para recalcular.');
  }
}

// ---------- Velocidad, llegada, recorridos y faltantes ----------
function actualizarStats(along) {
  const falta = Math.max(0, ruta.distance - along);
  // tiempo que falta: el estimado por la ruta, proporcional a lo que queda
  const seg = ruta.distance ? ruta.duration * falta / ruta.distance : 0;
  const llegada = new Date(Date.now() + seg * 1000);
  $('stVel').textContent = Math.round(velocidad * 3.6);
  $('stEta').textContent = llegada.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  $('stEtaSub').textContent = 'en ' + fmtTiempo(seg);
  $('stRec').textContent = (recorrido / 1000).toFixed(1);
  $('stFal').textContent = (falta / 1000).toFixed(1);
}

// ---------- Seguir en otra app (Organic Maps / OsmAnd) ----------
const TIPO_OM = { car: 'vehicle', bike: 'bicycle', foot: 'pedestrian' };
function abrirOrganic() {
  if (!destino) return;
  const d = destino.latlng, o = miPos;
  const q = 'v=1' + (o ? `&sll=${o.lat},${o.lng}&saddr=${encodeURIComponent('Mi ubicación')}` : '') +
    `&dll=${d.lat},${d.lng}&daddr=${encodeURIComponent(destino.nombre)}&type=${TIPO_OM[modo]}`;
  const fallback = encodeURIComponent('https://play.google.com/store/apps/details?id=app.organicmaps');
  location.href = `intent://route?${q}#Intent;scheme=om;package=app.organicmaps;S.browser_fallback_url=${fallback};end`;
}
function abrirOtra() {
  if (!destino) return;
  const d = destino.latlng;
  location.href = `geo:${d.lat},${d.lng}?q=${d.lat},${d.lng}(${encodeURIComponent(destino.nombre)})`;
}
function ofrecerOtraApp(motivo) {
  $('otraTxt').textContent = motivo + ' ¿Seguís con una app de mapas offline?';
  $('otraApp').classList.remove('oculto');
  hablar(motivo);
}
$('btnOtra').onclick = () => { $('otraTxt').textContent = 'Abrir el destino en otra app:'; $('otraApp').classList.remove('oculto'); };
$('btnOM').onclick = () => { $('otraApp').classList.add('oculto'); abrirOrganic(); };
$('btnGeo').onclick = () => { $('otraApp').classList.add('oculto'); abrirOtra(); };
$('btnOtraCerrar').onclick = () => $('otraApp').classList.add('oculto');

async function pedirWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (navegando && document.visibilityState === 'visible') pedirWakeLock(); });

$('btnNavegar').onclick = () => navegando ? pararNav() : iniciarNav();
$('btnPasos').onclick = () => $('pasos').classList.toggle('oculto');
$('btnVoz').onclick = () => { vozOn = !vozOn; localStorage.setItem('voz', vozOn ? '1' : '0'); $('btnVoz').textContent = vozOn ? '🔊' : '🔇'; if (vozOn) hablar('Voz activada'); };
$('btnCancelar').onclick = () => {
  pararNav(); ruta = null; destino = null; localStorage.removeItem('ultimaRuta');
  if (lineaRuta) lineaRuta.remove(); if (destMarker) destMarker.remove(); capaAlt.clearLayers(); alternativas = [];
  $('panel').classList.add('oculto'); document.body.classList.remove('con-panel');
};

// ---------- Offline: datos para buscar sin internet ----------
// Importante: NO se descargan imágenes del mapa por adelantado. La política de
// tile.openstreetmap.org prohíbe la descarga masiva y el uso offline. Solo se
// guardan en caché las imágenes que ya viste (ver sw.js), y lo que se descarga
// acá son calles y lugares (vía Overpass) para la búsqueda sin internet.
const MAX_KM2_ZONA = 1500;

function areaKm2(bb) { // bb = [s, w, n, e]
  const lat = (bb[0] + bb[2]) / 2 * Math.PI / 180;
  return (bb[2] - bb[0]) * 111 * (bb[3] - bb[1]) * 111 * Math.cos(lat);
}

async function mostrarZonas() {
  $('zonas').classList.remove('oculto');
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    $('almacen').textContent = `Espacio usado por la app: ${fmtMB(e.usage || 0)}. ` +
      'Las zonas guardan calles y lugares para buscar sin internet; el mapa sin señal muestra solo lo que ya viste antes.';
  }
  const zonas = (await dbGetAll('zonas')).sort((a, b) => b.fecha - a.fecha);
  const cont = $('listaZonas'); cont.innerHTML = '';
  if (capaZonas) capaZonas.remove();
  capaZonas = L.layerGroup().addTo(map);
  if (!zonas.length) cont.innerHTML = '<p style="color:#666;font-size:14px">Todavía no guardaste ninguna zona. Mové el mapa a la zona que quieras y tocá el botón de arriba.</p>';
  zonas.forEach(z => {
    const bounds = [[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]];
    L.rectangle(bounds, { color: '#2e7d32', weight: 2, fillOpacity: .05 }).addTo(capaZonas);
    const d = document.createElement('div'); d.className = 'zona';
    d.innerHTML = '<b></b><div class="info"></div><div class="row"><button class="ver">👁 Ver</button><button class="act">🔄 Actualizar</button><button class="peligro bor">🗑 Borrar</button></div>';
    d.querySelector('b').textContent = z.nombre;
    d.querySelector('.info').textContent =
      `${z.lugares} calles y lugares · ${Math.round(areaKm2(z.bbox))} km² · ${new Date(z.fecha).toLocaleDateString('es-AR')}`;
    d.querySelector('.ver').onclick = () => { $('zonas').classList.add('oculto'); map.fitBounds(bounds); };
    d.querySelector('.act').onclick = () => descargarZona(z);
    d.querySelector('.bor').onclick = () => borrarZona(z);
    cont.appendChild(d);
  });
}
function cerrarZonas() { $('zonas').classList.add('oculto'); if (capaZonas) { capaZonas.remove(); capaZonas = null; } }
$('btnZonas').onclick = mostrarZonas;
$('btnCerrarZonas').onclick = cerrarZonas;

function progreso(txt, frac) {
  $('progreso').classList.remove('oculto');
  $('progTxt').textContent = txt;
  $('barra').style.width = Math.round((frac || 0) * 100) + '%';
}

// Descarga calles y lugares de una zona nueva (la visible) o actualiza una existente
async function descargarZona(existente) {
  if (descargando) { toast('Ya hay una descarga en curso'); return; }
  if (!navigator.onLine) { toast('Necesitás internet para descargar'); return; }
  let bb, nombre;
  if (existente) { bb = existente.bbox; nombre = existente.nombre; }
  else {
    const b = map.getBounds();
    bb = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
    if (areaKm2(bb) > MAX_KM2_ZONA) { toast(`La zona es muy grande (${Math.round(areaKm2(bb))} km²). Acercá el mapa y probá de nuevo.`, 4000); return; }
    nombre = prompt('Nombre para esta zona:', 'Mi zona');
    if (!nombre) return;
  }
  descargando = true;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const id = existente ? existente.id : String(Date.now());
  try {
    progreso('Descargando calles y lugares…', 0.3);
    const s = bb.map(v => v.toFixed(5)).join(',');
    const q = `[out:json][timeout:120];(way["highway"]["name"](${s});node["place"]["name"](${s});` +
      `nwr["name"]["amenity"](${s});nwr["name"]["shop"](${s});nwr["name"]["tourism"](${s});nwr["name"]["leisure"](${s});` +
      CATS.map(c => `${c.ov}(${s});`).join('') + ');out tags center qt;';
    const lugares = [], vistos = new Set();
    for (const el of await overpass(q)) {
      const l = aLugar(el, id); if (!l) continue;
      // una misma calle viene en muchos tramos: dejamos uno por nombre cada ~1 km
      const key = l.d === 'Calle' ? `${l.s}|${Math.round(l.lat * 100)}|${Math.round(l.lng * 100)}` : `${el.type}${el.id}`;
      if (vistos.has(key)) continue; vistos.add(key); lugares.push(l);
    }
    progreso('Guardando…', 0.9);
    if (existente) await dbBorrarZona(id);
    if (lugares.length) await dbAddMany('lugares', lugares);
    await dbPut('zonas', { id, nombre, bbox: bb, fecha: Date.now(), lugares: lugares.length });
    lugaresCache = null;
    toast(`Zona "${nombre}" lista ✅ (${lugares.length} calles y lugares)`, 4000);
  } catch (e) {
    toast('No pude descargar la zona (el servidor puede estar ocupado). Probá en un rato.', 4000);
  } finally {
    descargando = false;
    $('progreso').classList.add('oculto');
    if (!$('zonas').classList.contains('oculto')) mostrarZonas();
  }
}
$('btnDescargarZona').onclick = () => descargarZona(null);

async function borrarZona(z) {
  if (!confirm(`¿Borrar la zona "${z.nombre}"?`)) return;
  await dbBorrarZona(z.id); lugaresCache = null;
  toast('Zona borrada'); mostrarZonas();
}
$('btnBorrarTodo').onclick = async () => {
  if (!confirm('¿Borrar todas las zonas y el mapa guardado en caché? (los favoritos no se borran)')) return;
  await caches.delete(TILE_CACHE); await dbBorrarTodo(); lugaresCache = null;
  toast('Datos guardados borrados'); mostrarZonas();
};

// ---------- Estado de red ----------
function estadoRed() { $('estadoRed').textContent = navigator.onLine ? '🟢 online' : '🔴 sin internet (modo offline)'; }
window.addEventListener('online', estadoRed); window.addEventListener('offline', estadoRed); estadoRed();

// ---------- Arranque ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn(e));

// Recuperar la última ruta (sirve sin internet)
try {
  const r = JSON.parse(localStorage.getItem('ultimaRuta') || 'null');
  if (r) { ruta = r; destino = { latlng: L.latLng(r.destino.lat, r.destino.lng), nombre: r.destino.nombre };
    destMarker = L.marker(destino.latlng).addTo(map); dibujarRuta(true); }
} catch (e) {}

iniciarGPS();
