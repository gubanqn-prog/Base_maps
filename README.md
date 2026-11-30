# Mi Mapa

Web app con OpenStreetMap: tu ubicación, búsqueda, rutas (auto/bici/a pie) y navegación por voz.

## Publicarla gratis (GitHub Pages)
El GPS y el modo offline solo funcionan con HTTPS, así que hay que subirla a algún lado:

1. Creá un repo en github.com (ej: `mi-mapa`) y subí todos estos archivos.
2. En el repo: **Settings → Pages → Branch: main / (root) → Save**.
3. En un minuto queda en `https://TU_USUARIO.github.io/mi-mapa/`.
4. Abrila con **Chrome en el Android** → menú ⋮ → **Agregar a pantalla principal / Instalar app**.

## Uso
- 🔍 Buscá el destino, o **mantené apretado** un punto del mapa.
- Elegí 🚗 / 🚲 / 🚶 y tocá **▶ Iniciar**: te avisa los giros por voz y recalcula si te desviás.
- ⬇️ Descarga la zona visible del mapa para usar sin internet.

## Sin internet
- Al calcular una ruta se guardan automáticamente los mapas del recorrido y la ruta: podés navegarla sin señal.
- La última ruta queda guardada aunque cierres la app.
- **Limitación:** calcular rutas nuevas y buscar direcciones necesita internet.

## Servicios que usa (gratis, de la comunidad OSM)
- Mapas: tile.openstreetmap.org
- Búsqueda: nominatim.openstreetmap.org
- Rutas: routing.openstreetmap.de (OSRM)

Son para uso personal y moderado; no los uses para una app con muchos usuarios.
