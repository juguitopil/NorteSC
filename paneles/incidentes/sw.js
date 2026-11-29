/**
 * Reemplazado por el service worker del sitio (/sw.js), que guarda los tres paneles.
 * Este archivo solo se da de baja para que el nuevo tome el control.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("nsc-incidentes")).map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
  );
});
