/**
 * Service worker de NorteSC: los paneles abren sin señal.
 *
 * - Núcleo (≈35 KB comprimido): HTML, CSS y JS de los 3 paneles. Se guarda al instalar.
 * - Lo pesado (Leaflet, límites de Bolivia, portada 3D) se guarda recién la primera vez
 *   que se usa, para no gastar datos de quien no lo necesita.
 * - Tiles del mapa: se guardan los últimos 400 vistos, así las zonas visitadas se ven sin señal.
 * - APIs (NASA, rutas, clima, incidentes): siempre a la red; cada panel guarda lo suyo.
 */
const VERSION = "nsc-v4";
const NUCLEO = `${VERSION}-nucleo`;
const TILES = `${VERSION}-tiles`;
const MAX_TILES = 400;

const ARCHIVOS_NUCLEO = [
  "paneles/derrumbes/",
  "paneles/incidentes/",
  "paneles/trayectorias/",
  "css/app.css",
  "css/incidentes.css",
  "css/trayectorias.css",
  "js/red.js",
  "js/iconos.js",
  "js/map.js",
  "js/functions/lhasa.js",
  "js/functions/landslide.js",
  "js/functions/derrumbes-rapido.js",
  "js/incidentes/core.js",
  "js/incidentes/store.js",
  "js/incidentes/app.js",
  "js/trayectorias/model.js",
  "js/trayectorias/app.js",
  "data/ruta7-terreno.json", // relieve de los valles: respaldo de pendientes sin señal
];

self.addEventListener("install", (event) => {
  const base = self.registration.scope;
  event.waitUntil(
    caches
      .open(NUCLEO)
      .then((cache) => cache.addAll(ARCHIVOS_NUCLEO.map((path) => new URL(path, base).href)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function recortarTiles() {
  const cache = await caches.open(TILES);
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await cache.delete(key);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Tiles de OpenStreetMap: primero la copia guardada.
  if (url.hostname === "tile.openstreetmap.org") {
    event.respondWith(
      caches.open(TILES).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response.ok || response.type === "opaque") {
            cache.put(request, response.clone()).then(recortarTiles);
          }
          return response;
        } catch (_) {
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // Archivos del propio sitio (no API): responde con la copia y la actualiza en segundo plano.
  if (url.origin === self.location.origin && !url.pathname.startsWith("/api/")) {
    event.respondWith(
      caches.open(NUCLEO).then(async (cache) => {
        const cached = await cache.match(request, { ignoreSearch: true });
        const red = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => cached || new Response("Sin conexión", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
        return cached || red;
      })
    );
  }
});
