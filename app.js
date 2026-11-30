// Mi Mapa — web app con OpenStreetMap, rutas y navegación por voz
'use strict';

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ROUTERS = {
  car:  'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/',
};
// Distancias (m) para avisar por voz según el modo
const AVISOS = {
  car:  { lejos: 400, cerca: 60, llegada: 30 },
  bike: { lejos: 150, cerca: 30, llegada: 20 },
  foot: { lejos: 80,  cerca: 15, llegada: 15 },
};
const DESVIO_M = 50;       // metros fuera de la ruta para recalcular
const MAX_TILES = 2500;    // límite de descarga offline (política de uso de OSM)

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

// ---------- Mapa ----------
const map = L.map('map', { zoomControl: false }).setView([-34.6037, -58.3816], 13);
L.tileLayer(TILE_URL, {
  maxZoom: 19, crossOrigin: true,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

const yoMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="yo"></div>', iconSize: [24, 24] }) });
const precCirc = L.circle([0, 0], { radius: 1, weight: 1, fillOpacity: .1 });
let destMarker = null;
let lineaRuta = null;

map.on('dragstart', () => { seguir = false; });

// ---------- Utilidades ----------
const $ = (id) => document.getElementById(id);
function toast(msg, ms = 2500) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('oculto');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('oculto'), ms);
}
function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : (Math.round(m / 10) * 10) + ' m'; }
function fmtTiempo(s) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; }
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
function distARuta(p) {
  let min = Infinity; const c = ruta.coords;
  for (let i = 0; i < c.length - 1; i++) min = Math.min(min, distASegmento(p, c[i], c[i + 1]));
  return min;
}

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
    default: return (GIROS[mod] || 'Seguí') + por;
  }
}

// ---------- Ubicación ----------
function iniciarGPS() {
  if (!('geolocation' in navigator)) { toast('Tu navegador no soporta GPS'); return; }
  navigator.geolocation.watchPosition(onPos, (e) => toast('GPS: ' + e.message), {
    enableHighAccuracy: true, maximumAge: 2000, timeout: 20000,
  });
}
function onPos(p) {
  const primera = !miPos;
  miPos = L.latLng(p.coords.latitude, p.coords.longitude);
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

// ---------- Búsqueda (Nominatim) ----------
async function buscar() {
  const q = $('q').value.trim(); if (!q) return;
  if (!navigator.onLine) { toast('Sin internet: tocá el mapa (mantener apretado) para elegir destino'); return; }
  const b = map.getBounds();
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=es&q=' +
    encodeURIComponent(q) + `&viewbox=${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`;
  $('resultados').innerHTML = '<div>Buscando…</div>';
  try {
    const r = await fetch(url); const data = await r.json();
    $('resultados').innerHTML = '';
    if (!data.length) { $('resultados').innerHTML = '<div>No encontré nada</div>'; return; }
    data.forEach(d => {
      const el = document.createElement('div'); el.textContent = d.display_name;
      el.onclick = () => { $('resultados').innerHTML = ''; $('q').blur();
        ponerDestino(L.latLng(+d.lat, +d.lon), d.display_name.split(',').slice(0, 2).join(',')); };
      $('resultados').appendChild(el);
    });
  } catch (e) { $('resultados').innerHTML = '<div>Error buscando. ¿Tenés internet?</div>'; }
}
$('btnBuscar').onclick = buscar;
$('q').addEventListener('keydown', e => { if (e.key === 'Enter') buscar(); });

// Mantener apretado (o clic derecho) en el mapa = destino
map.on('contextmenu', e => ponerDestino(e.latlng, 'Punto elegido'));

function ponerDestino(latlng, nombre) {
  destino = { latlng, nombre };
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

// ---------- Ruteo (OSRM) ----------
async function calcularRuta(silencioso = false) {
  if (!destino) return;
  if (!miPos) { toast('Todavía no tengo tu ubicación'); return; }
  if (!navigator.onLine) { toast('Sin internet no puedo calcular rutas nuevas'); return; }
  const o = miPos, d = destino.latlng;
  const url = `${ROUTERS[modo]}${o.lng},${o.lat};${d.lng},${d.lat}?overview=full&geometries=geojson&steps=true`;
  if (!silencioso) toast('Calculando ruta…');
  try {
    const r = await fetch(url); const data = await r.json();
    if (data.code !== 'Ok' || !data.routes.length) throw new Error(data.message || 'sin ruta');
    const rt = data.routes[0];
    ruta = {
      coords: rt.geometry.coordinates.map(c => [c[1], c[0]]),
      steps: rt.legs[0].steps,
      distance: rt.distance, duration: rt.duration, modo, destino: { lat: d.lat, lng: d.lng, nombre: destino.nombre },
    };
    localStorage.setItem('ultimaRuta', JSON.stringify(ruta));
    dibujarRuta(!silencioso);
    descargarTilesRuta(); // en segundo plano, para poder seguir sin internet
  } catch (e) { toast('No pude calcular la ruta: ' + e.message); }
}

function dibujarRuta(encuadrar) {
  if (lineaRuta) lineaRuta.remove();
  lineaRuta = L.polyline(ruta.coords, { color: '#1565c0', weight: 7, opacity: .8 }).addTo(map);
  if (encuadrar) map.fitBounds(lineaRuta.getBounds(), { padding: [40, 160] });
  $('resumen').innerHTML = `<b>${fmtDist(ruta.distance)}</b> · ${fmtTiempo(ruta.duration)} → ${destino.nombre}`;
  const ol = $('pasos'); ol.innerHTML = '';
  ruta.steps.forEach((s, i) => {
    const li = document.createElement('li'); li.id = 'p' + i;
    li.textContent = indicacion(s) + (s.distance ? ` (${fmtDist(s.distance)})` : '');
    li.onclick = () => map.setView([s.maneuver.location[1], s.maneuver.location[0]], 17);
    ol.appendChild(li);
  });
  $('panel').classList.remove('oculto'); document.body.classList.add('con-panel');
  $('btnVoz').textContent = vozOn ? '🔊' : '🔇';
}

// ---------- Navegación ----------
function locStep(i) { const l = ruta.steps[i].maneuver.location; return [l[1], l[0]]; }

function iniciarNav() {
  if (!ruta) return;
  navegando = true; seguir = true; paso = 1; avisado = {}; fueraCount = 0;
  $('top').classList.add('oculto'); $('banner').classList.remove('oculto');
  $('btnNavegar').textContent = '⏸ Pausar';
  if (miPos) map.setView(miPos, 17);
  pedirWakeLock();
  hablar(indicacion(ruta.steps[0]) + '. ' + (ruta.steps[1] ? 'Después, ' + indicacion(ruta.steps[1]).toLowerCase() : ''));
  actualizarNav();
}
function pararNav() {
  navegando = false;
  $('top').classList.remove('oculto'); $('banner').classList.add('oculto');
  $('btnNavegar').textContent = '▶ Iniciar';
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

function actualizarNav() {
  if (!ruta || !miPos || paso >= ruta.steps.length) return;
  const p = [miPos.lat, miPos.lng], cfg = AVISOS[ruta.modo || modo];

  // ¿Pasamos algún giro? (también salta si ya estamos más cerca del siguiente)
  while (paso < ruta.steps.length - 1 &&
         (dist(p, locStep(paso)) < cfg.llegada || dist(p, locStep(paso + 1)) < dist(p, locStep(paso)) && dist(p, locStep(paso)) < 60)) {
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
  if ((precision || 0) < 40 && distARuta(p) > DESVIO_M) fueraCount++; else fueraCount = 0;
  if (fueraCount >= 3 && !recalculando) {
    fueraCount = 0;
    if (navigator.onLine) {
      recalculando = true; hablar('Recalculando');
      calcularRuta(true).then(() => { paso = 1; avisado = {}; }).finally(() => { recalculando = false; });
    } else toast('Te saliste de la ruta y no hay internet para recalcular');
  }
}

async function pedirWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (navegando && document.visibilityState === 'visible') pedirWakeLock(); });

$('btnNavegar').onclick = () => navegando ? pararNav() : iniciarNav();
$('btnPasos').onclick = () => $('pasos').classList.toggle('oculto');
$('btnVoz').onclick = () => { vozOn = !vozOn; localStorage.setItem('voz', vozOn ? '1' : '0'); $('btnVoz').textContent = vozOn ? '🔊' : '🔇'; if (vozOn) hablar('Voz activada'); };
$('btnCancelar').onclick = () => {
  pararNav(); ruta = null; destino = null; localStorage.removeItem('ultimaRuta');
  if (lineaRuta) lineaRuta.remove(); if (destMarker) destMarker.remove();
  $('panel').classList.add('oculto'); document.body.classList.remove('con-panel');
};

// ---------- Offline: descarga de mapas ----------
function lon2x(lon, z) { return Math.floor((lon + 180) / 360 * 2 ** z); }
function lat2y(lat, z) { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); }
function urlTile(z, x, y) { return TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y); }

async function bajarTiles(lista, mostrar) {
  let hechos = 0, i = 0;
  const worker = async () => {
    while (i < lista.length) {
      const u = lista[i++];
      try { await fetch(u, { mode: 'cors' }); } catch (e) {}
      hechos++;
      if (mostrar && hechos % 50 === 0) toast(`Descargando mapa… ${hechos}/${lista.length}`, 4000);
    }
  };
  await Promise.all([worker(), worker(), worker()]); // pocas conexiones, para no abusar del servidor
  return hechos;
}

// Tiles a lo largo de la ruta (zoom 13 a 17), así la navegación sigue sin señal
function descargarTilesRuta() {
  if (!ruta || !navigator.onLine) return;
  const set = new Set();
  for (const z of [13, 14, 15, 16, 17]) {
    for (let i = 0; i < ruta.coords.length; i++) {
      const [lat, lng] = ruta.coords[i];
      const x = lon2x(lng, z), y = lat2y(lat, z);
      const r = z >= 16 ? 1 : 0; // un margen alrededor en zooms altos
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) set.add(urlTile(z, x + dx, y + dy));
    }
  }
  const lista = [...set].slice(0, MAX_TILES);
  bajarTiles(lista, false).then(n => console.log('Tiles de ruta guardados:', n));
}

// Botón ⬇️: guarda la zona visible desde el zoom actual hasta 17
$('btnOffline').onclick = async () => {
  if (!navigator.onLine) { toast('Necesitás internet para descargar'); return; }
  const b = map.getBounds(), z0 = Math.max(10, map.getZoom());
  const lista = [];
  for (let z = z0; z <= 17; z++) {
    const x1 = lon2x(b.getWest(), z), x2 = lon2x(b.getEast(), z);
    const y1 = lat2y(b.getNorth(), z), y2 = lat2y(b.getSouth(), z);
    for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) lista.push(urlTile(z, x, y));
  }
  if (lista.length > MAX_TILES) { toast(`Zona muy grande (${lista.length} imágenes). Acercá el mapa y probá de nuevo.`, 4000); return; }
  if (!confirm(`Se van a descargar ${lista.length} imágenes de mapa (~${Math.round(lista.length * 0.02)} MB). ¿Seguimos?`)) return;
  const n = await bajarTiles(lista, true);
  toast(`Listo: ${n} imágenes guardadas para usar sin internet`, 4000);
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
