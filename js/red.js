/**
 * Detector de señal de NorteSC.
 *
 * Clasifica la conexión en: "buena", "media", "lenta" o "sin".
 *  1. Sin red (navigator.onLine === false) → "sin".
 *  2. Ahorro de datos activado → "lenta".
 *  3. API de conexión (Chrome/Android): 2g → "lenta", 3g → "media".
 *  4. Donde esa API no existe (iPhone), mide el tiempo de respuesta del servidor
 *     con una petición HEAD de pocos bytes.
 * Los paneles usan el nivel para decidir qué cargar ("modo liviano").
 */
(function () {
  "use strict";

  const listeners = new Set();
  let medicion = null; // { rtt, fallo, at }
  let urlMedicion = null;

  const conexion = () => navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;

  function nivel() {
    if (navigator.onLine === false) return "sin";
    if (medicion && medicion.fallo && Date.now() - medicion.at < 60000) return "sin";
    const c = conexion();
    if (c && c.saveData) return "lenta";
    if (c && c.effectiveType) {
      if (/2g$/.test(c.effectiveType)) return "lenta";
      if (c.effectiveType === "3g") return "media";
    }
    if (medicion && !medicion.fallo) {
      if (medicion.rtt > 1500) return "lenta";
      if (medicion.rtt > 600) return "media";
    }
    return "buena";
  }

  function estado() {
    const c = conexion();
    const n = nivel();
    return {
      nivel: n,
      enLinea: n !== "sin",
      liviano: n !== "buena",
      ahorro: Boolean(c && c.saveData),
      tipo: c && c.effectiveType ? c.effectiveType : null,
    };
  }

  function avisar() {
    const actual = estado();
    for (const fn of listeners) fn(actual);
  }

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  /** Mide la latencia contra un archivo pequeño del propio sitio (no usa la caché). */
  async function medir(url) {
    if (url) urlMedicion = url;
    if (!urlMedicion || !location.protocol.startsWith("http") || navigator.onLine === false) {
      avisar();
      return estado();
    }
    const inicio = performance.now();
    try {
      const response = await fetch(`${urlMedicion}${urlMedicion.includes("?") ? "&" : "?"}r=${Date.now()}`, {
        method: "HEAD",
        cache: "no-store",
        signal: timeoutSignal(6000),
      });
      medicion = { rtt: performance.now() - inicio, fallo: !response.ok && response.status >= 500, at: Date.now() };
    } catch (_) {
      medicion = { fallo: true, at: Date.now() };
    }
    avisar();
    return estado();
  }

  const TEXTOS = {
    buena: "Señal buena",
    media: "Señal media",
    lenta: "Señal débil · modo liviano",
    sin: "Sin señal · modo sin conexión",
  };

  /** Pinta un indicador (ícono de barras + texto) en el elemento dado. */
  function pintar(el, extra) {
    if (!el) return;
    const actual = estado();
    const icono = window.NorteIconos ? window.NorteIconos.svg(actual.nivel === "sin" ? "sin-senal" : "senal") : "";
    el.innerHTML = `${icono}<span></span>`;
    el.lastChild.textContent = extra ? `${TEXTOS[actual.nivel]} · ${extra}` : TEXTOS[actual.nivel];
    el.dataset.nivel = actual.nivel;
  }

  /** Registra el service worker del sitio (guarda los paneles para abrirlos sin señal). */
  function registrarSW(ruta) {
    if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http")) return;
    const url = new URL(ruta, location.href);
    navigator.serviceWorker.register(url.href, { scope: new URL("./", url).href }).catch(() => {});
  }

  window.addEventListener("online", () => medir());
  window.addEventListener("offline", avisar);
  const c = conexion();
  if (c && typeof c.addEventListener === "function") c.addEventListener("change", avisar);

  window.NorteRed = {
    estado,
    medir,
    pintar,
    registrarSW,
    textos: TEXTOS,
    alCambiar(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
