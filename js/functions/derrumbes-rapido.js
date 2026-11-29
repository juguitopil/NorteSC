/**
 * Panel de derrumbes según la señal.
 *  - Señal buena: carga el mapa completo (Leaflet + tiles + muestras de NASA, ≈ 2 MB).
 *  - Señal débil o sin señal: "consulta rápida" sin mapa. Tres consultas de ≈ 1 KB
 *    (ayer, hoy, mañana) para un lugar o el GPS. Las últimas lecturas quedan guardadas
 *    en el teléfono para verlas sin señal.
 * El chofer siempre puede pedir el mapa con un botón.
 */
(function () {
  "use strict";
  const LHASA = window.NorteLHASA;
  const red = window.NorteRed;
  const icons = window.NorteIconos;
  const BASE = window.NORTE_ASSET || "../../";
  const HIST_KEY = "nsc-der-historial";
  const MAX_HIST = 8;

  /** Coordenadas aproximadas del centro de cada localidad. */
  const LUGARES = {
    valles: [
      { name: "Comarapa", lat: -17.9136, lon: -64.5303 },
      { name: "Saipina", lat: -18.086, lon: -64.605 },
      { name: "Mairana", lat: -18.1193, lon: -63.9573 },
      { name: "Samaipata", lat: -18.1797, lon: -63.8756 },
      { name: "Vallegrande", lat: -18.4897, lon: -64.1067 },
      { name: "Bermejo", lat: -18.153, lon: -63.628 },
      { name: "El Torno", lat: -17.989, lon: -63.386 },
    ],
    capitales: [
      { name: "La Paz", lat: -16.4955, lon: -68.1336 },
      { name: "Coroico (Yungas)", lat: -16.19, lon: -67.72 },
      { name: "Cochabamba", lat: -17.3895, lon: -66.1568 },
      { name: "Sucre", lat: -19.0333, lon: -65.2627 },
      { name: "Potosí", lat: -19.5836, lon: -65.7531 },
      { name: "Oruro", lat: -17.9667, lon: -67.1167 },
      { name: "Tarija", lat: -21.5355, lon: -64.7296 },
      { name: "Santa Cruz", lat: -17.7833, lon: -63.1821 },
      { name: "Trinidad", lat: -14.8333, lon: -64.9 },
      { name: "Cobija", lat: -11.0267, lon: -68.7692 },
    ],
  };

  const q = (selector) => document.querySelector(selector);
  const ui = {
    red: q("[data-red]"),
    modo: q("[data-modo]"),
    rapido: q("[data-rapido]"),
    mapa: q("[data-mapa]"),
    gps: q("[data-gps-rapido]"),
    valles: q("[data-lugares-valles]"),
    capitales: q("[data-lugares-capitales]"),
    lectura: q("[data-lectura]"),
    lugar: q("[data-lectura-lugar]"),
    valor: q("[data-lectura-valor]"),
    banda: q("[data-lectura-banda]"),
    ayer: q("[data-lectura-ayer]"),
    hoy: q("[data-lectura-hoy]"),
    manana: q("[data-lectura-manana]"),
    nota: q("[data-lectura-nota]"),
    estado: q("[data-estado-rapido]"),
    historial: q("[data-historial]"),
    lista: q("[data-historial-lista]"),
    cargar: q("[data-cargar-mapa]"),
  };

  // --- utilidades -----------------------------------------------------------------

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      // Sin almacenamiento: la consulta igual se muestra.
    }
  }

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  function hace(t) {
    const min = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (min < 1) return "recién";
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
  }

  function estado(texto, esError) {
    ui.estado.textContent = texto;
    ui.estado.classList.toggle("is-error", Boolean(esError));
  }

  // --- lectura ---------------------------------------------------------------------

  function mostrarLectura(lectura) {
    const band = LHASA.bandFor(lectura.today);
    ui.lectura.hidden = false;
    ui.lugar.textContent = lectura.name;
    ui.valor.textContent = LHASA.formatPercent(lectura.today);
    ui.banda.textContent = band ? `Riesgo hoy: ${band.label}` : LHASA.NO_DATA_LABEL;
    ui.banda.style.color = band ? band.color : "";
    ui.ayer.textContent = LHASA.formatPercent(lectura.yesterday);
    ui.hoy.textContent = LHASA.formatPercent(lectura.today);
    ui.manana.textContent = LHASA.formatPercent(lectura.tomorrow);
    let nota = `Consultado ${hace(lectura.t)}.`;
    if (lectura.today != null && lectura.tomorrow != null) {
      const delta = (lectura.tomorrow - lectura.today) * 100;
      if (Math.abs(delta) >= 0.5) nota += delta > 0 ? " Mañana sube el riesgo." : " Mañana baja el riesgo.";
    }
    ui.nota.textContent = nota;
  }

  function historial() {
    return load(HIST_KEY, []);
  }

  function pintarHistorial() {
    const items = historial();
    ui.historial.hidden = !items.length;
    ui.lista.replaceChildren(
      ...items.map((lectura) => {
        const band = LHASA.bandFor(lectura.today);
        const li = document.createElement("li");
        const boton = document.createElement("button");
        boton.type = "button";
        const punto = document.createElement("i");
        punto.className = "hist-punto";
        punto.style.background = band ? band.color : "transparent";
        const nombre = document.createElement("span");
        nombre.textContent = lectura.name;
        const dato = document.createElement("b");
        dato.textContent = band ? `${LHASA.formatPercent(lectura.today)} · ${band.label}` : "Sin dato (llano)";
        const cuando = document.createElement("small");
        cuando.textContent = hace(lectura.t);
        boton.append(punto, nombre, dato, cuando);
        boton.addEventListener("click", () => mostrarLectura(lectura));
        li.append(boton);
        return li;
      })
    );
  }

  async function consultar(lugar) {
    if (red.estado().nivel === "sin") {
      estado("Sin señal: abajo están tus últimas consultas guardadas.", true);
      return;
    }
    estado(`Consultando ${lugar.name}…`);
    const dias = ["yesterday", "today", "tomorrow"];
    const resultados = await Promise.allSettled(
      dias.map((day) => LHASA.identify(day, lugar.lat, lugar.lon, timeoutSignal(15000)))
    );
    const valor = (i) => (resultados[i].status === "fulfilled" ? resultados[i].value.probability : null);
    if (resultados.every((r) => r.status === "rejected")) {
      estado("NASA no respondió. Prueba de nuevo o mira tus consultas guardadas.", true);
      return;
    }
    const lectura = {
      name: lugar.name,
      lat: lugar.lat,
      lon: lugar.lon,
      yesterday: valor(0),
      today: valor(1),
      tomorrow: valor(2),
      t: Date.now(),
    };
    const items = historial().filter((item) => item.name !== lectura.name);
    items.unshift(lectura);
    save(HIST_KEY, items.slice(0, MAX_HIST));
    mostrarLectura(lectura);
    pintarHistorial();
    estado("");
  }

  function consultarGps() {
    if (!navigator.geolocation) {
      estado("Este equipo no tiene GPS.", true);
      return;
    }
    estado("Buscando GPS…");
    navigator.geolocation.getCurrentPosition(
      (pos) => consultar({ name: "Mi ubicación", lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => estado("No se obtuvo el GPS. Elige un lugar de la lista.", true),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 }
    );
  }

  // --- mapa completo (carga bajo pedido) -----------------------------------------------

  function cargarScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
      document.body.append(s);
    });
  }

  function cargarCss(href) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }

  let mapaListo = null;
  function cargarMapa() {
    if (!mapaListo) {
      ui.cargar.disabled = true;
      ui.cargar.lastChild.textContent = " Cargando mapa…";
      cargarCss(`${BASE}js/vendor/leaflet/leaflet.css`);
      mapaListo = cargarScript(`${BASE}js/vendor/leaflet/leaflet.js`)
        .then(() => cargarScript(`${BASE}js/map.js`))
        .then(() => cargarScript(`${BASE}js/functions/landslide.js`))
        .then(() => {
          mostrar("mapa");
          window.NorteSC.start();
        })
        .catch((error) => {
          mapaListo = null;
          ui.cargar.disabled = false;
          ui.cargar.lastChild.textContent = " Cargar mapa completo (≈ 2 MB)";
          estado(`${error.message}. Revisa la señal.`, true);
        });
      return mapaListo;
    }
    return mapaListo.then(() => mostrar("mapa"));
  }

  function mostrar(modo) {
    ui.rapido.hidden = modo !== "rapido";
    ui.mapa.hidden = modo !== "mapa";
    ui.modo.hidden = modo !== "mapa";
    if (modo === "mapa" && window.NorteSC && window.NorteSC.map) window.NorteSC.map.invalidateSize();
  }

  // --- señal ---------------------------------------------------------------------------

  function pintarRed(actual) {
    red.pintar(ui.red);
    const sin = actual.nivel === "sin";
    ui.cargar.disabled = sin || Boolean(mapaListo);
    ui.cargar.title = sin ? "El mapa necesita internet" : "";
    for (const boton of document.querySelectorAll("[data-lugar], [data-gps-rapido]")) boton.disabled = sin;
    if (sin && !ui.rapido.hidden) estado("Sin señal: abajo están tus últimas consultas guardadas.");
  }

  function decidir(actual) {
    if (actual.nivel === "buena") cargarMapa();
    else mostrar("rapido");
  }

  // --- inicio ----------------------------------------------------------------------------

  function botonLugar(lugar) {
    const boton = document.createElement("button");
    boton.type = "button";
    boton.className = "place-btn";
    boton.dataset.lugar = lugar.name;
    boton.textContent = lugar.name;
    boton.addEventListener("click", () => consultar(lugar));
    return boton;
  }

  LUGARES.valles.forEach((lugar) => ui.valles.append(botonLugar(lugar)));
  LUGARES.capitales.forEach((lugar) => ui.capitales.append(botonLugar(lugar)));
  ui.gps.prepend(icons.el("ubicacion"));
  ui.cargar.prepend(icons.el("mapa"));
  ui.gps.addEventListener("click", consultarGps);
  ui.cargar.addEventListener("click", cargarMapa);
  ui.modo.addEventListener("click", () => mostrar("rapido"));

  pintarHistorial();
  const ultima = historial()[0];
  if (ultima) mostrarLectura(ultima);

  red.alCambiar(pintarRed);
  pintarRed(red.estado());

  // Con la API de conexión (Android) se decide al instante; si no (iPhone), se mide primero.
  const c = navigator.connection;
  if (c && c.effectiveType) {
    decidir(red.estado());
    red.medir(`${BASE}css/app.css`);
  } else {
    mostrar("rapido");
    estado("Midiendo la señal…");
    red.medir(`${BASE}css/app.css`).then((actual) => {
      estado("");
      decidir(actual);
    });
  }
  red.registrarSW(`${BASE}sw.js`);
})();
