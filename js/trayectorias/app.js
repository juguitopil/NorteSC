/**
 * Panel de Cálculo de Trayectorias.
 * Ruta real (OSRM) + pendientes (Copernicus DEM) + consumo físico del camión
 * + clima en ruta + derrumbes (NASA LHASA) + incidentes reportados por choferes.
 */
(function () {
  "use strict";
  const M = window.NorteTrayectorias;
  const INC = window.NorteIncidentes;

  const OSRM = "https://router.project-osrm.org/route/v1/driving";
  const ELEVATION = "https://api.open-meteo.com/v1/elevation";
  const FORECAST = "https://api.open-meteo.com/v1/forecast";
  const LHASA = {
    today: "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Today/ImageServer/identify",
    tomorrow: "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Tomorrow/ImageServer/identify",
  };
  const ROUTE_CACHE_DAYS = 7;
  const icons = window.NorteIconos;
  const red = window.NorteRed;
  const PREFS_KEY = "nsc-tray-prefs";
  const INC_ROWS_KEY = "nsc-inc-rows";
  const ON_ROUTE_KM = 1;
  const RISK_POINTS = 8;

  const q = (selector) => document.querySelector(selector);
  const ui = {
    form: q("[data-form]"),
    from: q("[data-from]"),
    to: q("[data-to]"),
    swap: q("[data-swap]"),
    customWrap: q("[data-custom-wrap]"),
    custom: q("[data-custom]"),
    vehicles: q("[data-vehicles]"),
    load: q("[data-load]"),
    product: q("[data-product]"),
    returnButtons: [...document.querySelectorAll("[data-return]")],
    returnWrap: q("[data-return-wrap]"),
    returnLoad: q("[data-return-load]"),
    returnFreight: q("[data-return-freight]"),
    diesel: q("[data-diesel]"),
    freight: q("[data-freight]"),
    depart: q("[data-depart]"),
    tare: q("[data-tare]"),
    power: q("[data-power]"),
    tolls: q("[data-tolls]"),
    other: q("[data-other]"),
    wait: q("[data-wait]"),
    calc: q("[data-calc]"),
    status: q("[data-status]"),
    result: q("[data-result]"),
  };

  const state = { vehicle: "C3", returnMode: "empty", busy: false };

  // --- utilidades -------------------------------------------------------------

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
      return true;
    } catch (_) {
      return false;
    }
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "html") node.innerHTML = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child != null && child !== false) node.append(child);
    }
    return node;
  }

  const nf = (digits) => new Intl.NumberFormat("es-BO", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const bs = (value) => `Bs ${nf(0).format(Math.round(value))}`;
  const num = (value, digits) => nf(digits || 0).format(value);
  function duration(hours) {
    const total = Math.round(hours * 60);
    const hh = Math.floor(total / 60);
    const mm = total % 60;
    return hh ? `${hh} h ${String(mm).padStart(2, "0")} min` : `${mm} min`;
  }
  function clock(date) {
    return date.toLocaleString("es-BO", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  }
  const numberOf = (input, fallback) => {
    const value = parseFloat(String(input.value).replace(",", "."));
    return Number.isFinite(value) ? value : fallback;
  };

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  async function getJson(url, ms) {
    const response = await fetch(url, { signal: timeoutSignal(ms || 20000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function setStatus(text, isError) {
    ui.status.textContent = text;
    ui.status.classList.toggle("is-error", Boolean(isError));
  }

  // --- formulario ---------------------------------------------------------------

  function vehicle() {
    return M.VEHICLES[state.vehicle];
  }

  function placeById(id) {
    if (id === "otro") {
      const match = /(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)/.exec(ui.custom.value);
      if (!match) return null;
      const lat = parseFloat(match[1].replace(",", "."));
      const lon = parseFloat(match[2].replace(",", "."));
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
      return { id: "otro", name: `Punto ${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat, lon };
    }
    return M.PLACES.find((place) => place.id === id) || null;
  }

  function buildForm() {
    for (const select of [ui.from, ui.to]) {
      for (const place of M.PLACES) select.append(h("option", { value: place.id, text: place.name }));
      select.append(h("option", { value: "otro", text: "Otro (coordenadas)…" }));
    }
    for (const product of M.PRODUCTS) {
      ui.product.append(h("option", { value: product.id, text: product.label }));
    }
    for (const [id, item] of Object.entries(M.VEHICLES)) {
      ui.vehicles.append(
        h(
          "button",
          { type: "button", class: "chip", "data-vehicle": id, onclick: () => chooseVehicle(id, true) },
          item.short,
          h("small", { text: ` ${item.gvw} t` })
        )
      );
    }

    const prefs = load(PREFS_KEY, {});
    ui.from.value = M.PLACES.some((p) => p.id === prefs.from) || prefs.from === "otro" ? prefs.from : "comarapa";
    ui.to.value = M.PLACES.some((p) => p.id === prefs.to) || prefs.to === "otro" ? prefs.to : "scz";
    ui.custom.value = prefs.custom || "";
    ui.product.value = M.PRODUCTS.some((p) => p.id === prefs.product) ? prefs.product : "tomate";
    ui.diesel.value = prefs.diesel || M.DIESEL_PRICE_BS;
    ui.freight.value = prefs.freight || "";
    ui.tolls.value = prefs.tolls != null ? prefs.tolls : 0;
    ui.other.value = prefs.other != null ? prefs.other : 0;
    ui.wait.value = prefs.wait != null ? prefs.wait : 0;
    chooseVehicle(M.VEHICLES[prefs.vehicle] ? prefs.vehicle : "C3", false);
    if (prefs.tare) ui.tare.value = prefs.tare;
    if (prefs.power) ui.power.value = prefs.power;
    if (prefs.load != null) ui.load.value = prefs.load;
    chooseReturn(prefs.returnMode === "loaded" ? "loaded" : "empty");
    ui.returnLoad.value = prefs.returnLoad || "";
    ui.returnFreight.value = prefs.returnFreight || "";
    setDepartNow();
    toggleCustom();
  }

  function setDepartNow() {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    ui.depart.value = now.toISOString().slice(0, 16);
  }

  function chooseVehicle(id, resetValues) {
    state.vehicle = id;
    for (const button of ui.vehicles.children) {
      button.setAttribute("aria-pressed", String(button.dataset.vehicle === id));
    }
    const item = M.VEHICLES[id];
    if (resetValues || !ui.tare.value) {
      ui.tare.value = item.tare;
      ui.power.value = item.powerKw;
      ui.load.value = Math.max(0, item.gvw - item.tare);
    }
  }

  function chooseReturn(mode) {
    state.returnMode = mode;
    for (const button of ui.returnButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.return === mode));
    }
    ui.returnWrap.hidden = mode !== "loaded";
  }

  function toggleCustom() {
    ui.customWrap.hidden = ui.from.value !== "otro" && ui.to.value !== "otro";
  }

  function readInputs() {
    const item = vehicle();
    const tare = numberOf(ui.tare, item.tare);
    const maxLoad = Math.max(0, item.gvw - tare);
    const loadT = Math.max(0, numberOf(ui.load, maxLoad));
    const returnLoadT = state.returnMode === "loaded" ? Math.max(0, numberOf(ui.returnLoad, 0)) : 0;
    const inputs = {
      from: placeById(ui.from.value),
      to: placeById(ui.to.value),
      vehicleId: state.vehicle,
      tare,
      powerKw: numberOf(ui.power, item.powerKw),
      loadT,
      maxLoad,
      returnLoadT,
      product: M.PRODUCTS.find((p) => p.id === ui.product.value),
      dieselPrice: numberOf(ui.diesel, M.DIESEL_PRICE_BS),
      freightPerTon: numberOf(ui.freight, 0),
      returnFreightPerTon: state.returnMode === "loaded" ? numberOf(ui.returnFreight, 0) : 0,
      tolls: numberOf(ui.tolls, 0),
      otherPerKm: numberOf(ui.other, 0),
      waitHours: numberOf(ui.wait, 0),
      depart: ui.depart.value ? new Date(ui.depart.value) : new Date(),
    };
    save(PREFS_KEY, {
      from: ui.from.value,
      to: ui.to.value,
      custom: ui.custom.value,
      vehicle: state.vehicle,
      tare,
      power: inputs.powerKw,
      load: loadT,
      product: ui.product.value,
      returnMode: state.returnMode,
      returnLoad: ui.returnLoad.value,
      returnFreight: ui.returnFreight.value,
      diesel: ui.diesel.value,
      freight: ui.freight.value,
      tolls: inputs.tolls,
      other: inputs.otherPerKm,
      wait: inputs.waitHours,
    });
    return inputs;
  }

  // --- datos externos (con caché para gastar pocos datos) -------------------------------

  /**
   * Rutas según la señal:
   *  - "buena": ruta completa con velocidad por tramo, alternativas y 300 puntos de altura.
   *  - "liviano": una sola ruta simplificada (pocos KB) y 60 puntos de altura.
   *  - "sin": solo la copia guardada en el teléfono (aunque tenga más de 7 días).
   * Devuelve { routes, origen: "red" | "guardada", t, lite } o null si no hay nada.
   */
  async function fetchRoutes(from, to, modo) {
    const key = `nsc-tray-route:${from.lat.toFixed(4)},${from.lon.toFixed(4)}:${to.lat.toFixed(4)},${to.lon.toFixed(4)}`;
    const cached = load(key, null);
    const guardada = cached ? { routes: cached.routes, origen: "guardada", t: cached.t, lite: Boolean(cached.lite) } : null;
    if (modo === "sin") return guardada;
    const fresh = cached && Date.now() - cached.t < ROUTE_CACHE_DAYS * 864e5;
    if (fresh && (!cached.lite || modo !== "buena")) return guardada;

    const lite = modo !== "buena";
    const url = lite
      ? `${OSRM}/${from.lon},${from.lat};${to.lon},${to.lat}?alternatives=false&overview=simplified&geometries=polyline`
      : `${OSRM}/${from.lon},${from.lat};${to.lon},${to.lat}?alternatives=true&overview=full&geometries=polyline&annotations=distance,duration`;
    let data;
    try {
      data = await getJson(url, lite ? 30000 : 25000);
    } catch (error) {
      if (guardada) return guardada; // sin respuesta: mejor la copia vieja que nada
      throw error;
    }
    if (data.code !== "Ok" || !data.routes || !data.routes.length) {
      throw new Error("No se encontró una ruta por carretera entre esos puntos.");
    }
    const samples = lite ? 60 : 300;
    const routes = [];
    for (const route of data.routes.slice(0, 3)) {
      const coords = M.decodePolyline(route.geometry);
      let distances;
      let durations;
      if (lite) {
        // Sin anotaciones: largo de cada tramo y la duración total repartida en proporción.
        distances = coords.slice(1).map((p, i) => M.haversineKm(coords[i][0], coords[i][1], p[0], p[1]) * 1000);
        const sum = distances.reduce((a, b) => a + b, 0) || 1;
        distances = distances.map((d) => (d * route.distance) / sum);
        durations = distances.map((d) => (d / route.distance) * route.duration);
      } else {
        distances = route.legs[0].annotation.distance;
        durations = route.legs[0].annotation.duration;
      }
      const profile = M.buildProfile(coords, distances, durations);
      const kms = M.sampleKms(profile.totalKm, samples);
      const points = kms.map((km) => M.pointAtKm(profile, km));
      let elevations = null;
      let elevFuente = "red";
      try {
        elevations = await fetchElevations(points);
      } catch (_) {
        elevations = await elevacionesRespaldo(points);
        elevFuente = "local";
      }
      routes.push({
        geometry: route.geometry,
        distances: distances.map((value) => Math.round(value * 10) / 10),
        durations: durations.map((value) => Math.round(value * 10) / 10),
        elevations,
        elevFuente,
        samples,
      });
    }
    if (routes.every((route) => route.elevations)) {
      // Guarda solo las 5 rutas más recientes para no llenar el teléfono.
      const keys = Object.keys(localStorage).filter((k) => k.startsWith("nsc-tray-route:"));
      if (keys.length >= 5) {
        keys
          .map((k) => [k, (load(k, {}).t || 0)])
          .sort((a, b) => a[1] - b[1])
          .slice(0, keys.length - 4)
          .forEach(([k]) => localStorage.removeItem(k));
      }
      save(key, { t: Date.now(), routes, lite });
    }
    return { routes, origen: "red", t: Date.now(), lite };
  }

  /**
   * Sin señal y sin ruta guardada: estimación aproximada para no dejar al chofer sin nada.
   * Distancia en línea recta × 1,35 (supuesto de rodeo de la carretera), 50 km/h, sin pendientes.
   */
  const RODEO = 1.35;
  const VEL_ESTIMADA = 50;
  async function rutaEstimada(from, to) {
    const km = M.haversineKm(from.lat, from.lon, to.lat, to.lon) * RODEO;
    const route = {
      coords: [
        [from.lat, from.lon],
        [to.lat, to.lon],
      ],
      distances: [km * 1000],
      durations: [(km / VEL_ESTIMADA) * 3600],
      elevations: null,
      samples: 20,
    };
    // Dentro del corredor de los valles, las subidas salen del relieve guardado.
    const profile = M.buildProfile(route.coords, route.distances, route.durations);
    const points = M.sampleKms(profile.totalKm, route.samples).map((k) => M.pointAtKm(profile, k));
    route.elevations = await elevacionesRespaldo(points);
    if (route.elevations) route.elevFuente = "local";
    return route;
  }

  async function fetchElevations(points) {
    const out = [];
    for (let index = 0; index < points.length; index += 100) {
      const chunk = points.slice(index, index + 100);
      const lat = chunk.map((p) => p[0].toFixed(4)).join(",");
      const lon = chunk.map((p) => p[1].toFixed(4)).join(",");
      const data = await getJson(`${ELEVATION}?latitude=${lat}&longitude=${lon}`, 20000);
      out.push(...data.elevation);
    }
    return out;
  }

  /**
   * Respaldo de alturas: el relieve real del corredor de los valles (Comarapa – Santa Cruz)
   * que ya trae el proyecto (data/ruta7-terreno.json, 45 KB, queda guardado en el teléfono).
   * Se usa si Open-Meteo no responde o no hay señal, solo para puntos dentro de esa zona.
   */
  let terreno = null;
  async function terrenoLocal() {
    if (terreno === null) {
      try {
        terreno = await getJson("../../data/ruta7-terreno.json", 10000);
      } catch (_) {
        terreno = false;
      }
    }
    return terreno;
  }

  function alturaLocal(t, lat, lon) {
    const { box, cols, rows, heights } = t;
    if (lat > box.north || lat < box.south || lon < box.west || lon > box.east) return null;
    const fx = ((lon - box.west) / (box.east - box.west)) * (cols - 1);
    const fy = ((box.north - lat) / (box.north - box.south)) * (rows - 1);
    const x0 = Math.min(cols - 2, Math.floor(fx));
    const y0 = Math.min(rows - 2, Math.floor(fy));
    const tx = fx - x0;
    const ty = fy - y0;
    const at = (x, y) => heights[y * cols + x];
    return (
      (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
      (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
    );
  }

  async function elevacionesRespaldo(points) {
    const t = await terrenoLocal();
    if (!t) return null;
    const values = points.map(([lat, lon]) => alturaLocal(t, lat, lon));
    return values.every((v) => v != null) ? values : null;
  }

  async function fetchWeather(points) {
    const lat = points.map((p) => p[0].toFixed(3)).join(",");
    const lon = points.map((p) => p[1].toFixed(3)).join(",");
    const data = await getJson(
      `${FORECAST}?latitude=${lat}&longitude=${lon}&hourly=temperature_2m,precipitation&forecast_days=3&timezone=GMT`,
      20000
    );
    return Array.isArray(data) ? data : [data];
  }

  async function fetchLhasa(points, day) {
    const results = await Promise.allSettled(
      points.map(async (p) => {
        const params = new URLSearchParams({
          geometry: `${p[1]},${p[0]}`,
          geometryType: "esriGeometryPoint",
          returnGeometry: "false",
          returnCatalogItems: "false",
          f: "json",
        });
        const data = await getJson(`${LHASA[day]}?${params}`, 15000);
        const value = Number(data.value);
        return data.value !== "" && Number.isFinite(value) && value > -9998 ? value : null;
      })
    );
    return results.map((r) => (r.status === "fulfilled" ? r.value : null));
  }

  async function incidentRows(conRed) {
    let rows = load(INC_ROWS_KEY, []);
    if (conRed && location.protocol.startsWith("http")) {
      try {
        const response = await fetch(new URL("../../api/incidentes/sync", location.href), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ s: 0, r: [] }),
          signal: timeoutSignal(8000),
        });
        if (response.ok) {
          const data = await response.json();
          const known = new Set(rows.map((row) => row[0]));
          rows = rows.concat((data.r || []).filter((row) => !known.has(row[0])));
        }
      } catch (_) {
        // Sin servidor: se usan los reportes guardados en este teléfono.
      }
    }
    return rows.filter(INC.validRow);
  }

  // --- cálculo ---------------------------------------------------------------------

  const coordsOf = (route) => (route.coords ? route.coords.map((p) => [...p]) : M.decodePolyline(route.geometry));

  function reverseRoute(route) {
    const coords = coordsOf(route).reverse();
    return {
      profile: M.buildProfile(coords, [...route.distances].reverse(), [...route.durations].reverse()),
      elevations: route.elevations ? [...route.elevations].reverse() : null,
    };
  }

  function prepare(route, reverse) {
    let profile;
    let elevations;
    if (reverse) {
      ({ profile, elevations } = reverseRoute(route));
    } else {
      profile = M.buildProfile(coordsOf(route), route.distances, route.durations);
      elevations = route.elevations;
    }
    const kms = M.sampleKms(profile.totalKm, route.samples || 300);
    const flat = !elevations || elevations.length !== kms.length;
    const smooth = flat ? kms.map(() => 0) : M.smoothElevations(elevations);
    return { profile, kms, elevations: smooth, flat };
  }

  function nearestPlace(lat, lon, maxKm, exclude) {
    let best = null;
    for (const place of M.PLACES) {
      if (exclude && exclude.includes(place.id)) continue;
      const d = M.haversineKm(lat, lon, place.lat, place.lon);
      if (d <= maxKm && (!best || d < best.d)) best = { place, d };
    }
    return best ? best.place : null;
  }

  function routeName(prepared, inputs) {
    const exclude = [inputs.from.id, inputs.to.id];
    const passed = [];
    const { profile } = prepared;
    for (let km = profile.totalKm * 0.15; km < profile.totalKm * 0.9; km += profile.totalKm / 20) {
      const [lat, lon] = M.pointAtKm(profile, km);
      const place = nearestPlace(lat, lon, 6, exclude);
      if (place && !passed.includes(place.name)) passed.push(place.name);
    }
    return passed.length ? `vía ${passed.slice(0, 2).join(" y ")}` : "ruta directa";
  }

  function whereLabel(profile, km, inputs) {
    const [lat, lon] = M.pointAtKm(profile, km);
    const place = nearestPlace(lat, lon, 12, []);
    return place ? `cerca de ${place.name}` : `en el km ${Math.round(km)}`;
  }

  /** Incidentes activos a menos de 1 km de la ruta, con su km. */
  function incidentsOnRoute(clusters, profile) {
    const step = Math.max(1, Math.floor(profile.coords.length / 1500));
    const hits = [];
    for (const cluster of clusters) {
      let best = { d: Infinity, km: 0 };
      for (let index = 0; index < profile.coords.length; index += step) {
        const [lat, lon] = profile.coords[index];
        const d = M.haversineKm(lat, lon, cluster.lat, cluster.lon);
        if (d < best.d) best = { d, km: profile.cumKm[index] };
      }
      if (best.d <= ON_ROUTE_KM) hits.push({ ...cluster, km: best.km });
    }
    return hits.sort((a, b) => a.km - b.km);
  }

  /** Hora acumulada de manejo al llegar a cada km (para clima y llegada). */
  function hoursAtKm(sim) {
    const marks = [{ km: 0, h: 0 }];
    let acc = 0;
    for (const interval of sim.intervals) {
      acc += interval.hours;
      marks.push({ km: interval.endKm, h: acc });
    }
    return (km) => {
      for (let index = 1; index < marks.length; index += 1) {
        if (marks[index].km >= km) {
          const a = marks[index - 1];
          const b = marks[index];
          const t = b.km > a.km ? (km - a.km) / (b.km - a.km) : 0;
          return a.h + (b.h - a.h) * t;
        }
      }
      return acc;
    };
  }

  const hourKey = (date) => `${date.toISOString().slice(0, 13)}:00`;

  /** Temperatura y lluvia en cada punto al momento en que pasa el camión. */
  function weatherAlong(weather, riskKms, timeAt, depart) {
    return riskKms.map((km, index) => {
      const series = weather[index] && weather[index].hourly;
      if (!series) return null;
      const when = new Date(depart.getTime() + timeAt(km) * 3600e3);
      const position = series.time.indexOf(hourKey(when));
      if (position < 0) return null;
      return { km, temp: series.temperature_2m[position], rain: series.precipitation[position] };
    });
  }

  /** Mejor hora de salida en las próximas 24 h: la que menos calor acumula sobre lo ideal. */
  function bestDeparture(weather, riskKms, timeAt, depart, product, tripHours) {
    if (!product || product.maxC == null) return null;
    let best = null;
    const base = new Date(depart);
    base.setMinutes(0, 0, 0);
    for (let offset = 0; offset <= 24; offset += 1) {
      const start = new Date(base.getTime() + offset * 3600e3);
      const points = weatherAlong(weather, riskKms, timeAt, start).filter(Boolean);
      if (points.length < riskKms.length / 2) continue;
      const exposure = M.heatExposure(
        points.map((p) => p.temp),
        points.map(() => tripHours / points.length),
        product.maxC
      );
      if (!best || exposure.degreeHours < best.degreeHours - 0.01) best = { start, ...exposure };
    }
    return best;
  }

  async function calculate(event) {
    event.preventDefault();
    if (state.busy) return;
    const inputs = readInputs();
    if (!inputs.from || !inputs.to) {
      setStatus("Revisa las coordenadas del punto “Otro” (ej. -17.78, -63.18).", true);
      return;
    }
    if (inputs.from.lat === inputs.to.lat && inputs.from.lon === inputs.to.lon) {
      setStatus("El recojo y la entrega son el mismo lugar.", true);
      return;
    }
    if (inputs.loadT > inputs.maxLoad + 1e-9) {
      setStatus(
        `Con ${num(inputs.loadT, 1)} t pasas el peso legal: máximo ${num(inputs.maxLoad, 1)} t de carga para este camión (Ley 441).`,
        true
      );
      return;
    }

    state.busy = true;
    ui.calc.disabled = true;
    try {
      const nivel = red.estado().nivel;
      const modo = nivel === "sin" ? "sin" : nivel === "buena" ? "buena" : "liviano";
      setStatus(
        modo === "sin"
          ? "Sin señal: buscando la ruta guardada en el teléfono…"
          : modo === "liviano"
            ? "Señal débil: pidiendo una ruta simplificada…"
            : "Buscando rutas por carretera…"
      );
      let result = null;
      try {
        result = await fetchRoutes(inputs.from, inputs.to, modo);
      } catch (error) {
        // Errores de red (caída, timeout, servidor caído): seguimos con la estimación sin conexión.
        if (navigator.onLine !== false && !/abort|time|fetch|network|load failed|HTTP 5/i.test(error.message)) throw error;
      }
      const estimado = !result;
      if (estimado) result = { routes: [await rutaEstimada(inputs.from, inputs.to)], origen: "estimada" };
      const routes = result.routes;
      setStatus("Calculando consumo con pendientes…");
      const item = M.VEHICLES[inputs.vehicleId];
      const truckBase = { cda: item.cda, powerKw: inputs.powerKw, efficiency: item.efficiency };

      const options = routes.map((route, index) => {
        const out = prepare(route, false);
        const back = prepare(route, true);
        const outSim = M.simulate(out.profile, out.kms, out.elevations, { ...truckBase, massT: inputs.tare + inputs.loadT });
        const backSim = M.simulate(back.profile, back.kms, back.elevations, {
          ...truckBase,
          massT: inputs.tare + inputs.returnLoadT,
        });
        backSim.empty = inputs.returnLoadT === 0;
        const cost = M.tripCost(outSim, backSim, inputs);
        return {
          index,
          route,
          out,
          outSim,
          backSim,
          cost,
          name: estimado ? "estimación en línea recta" : routeName(out, inputs),
        };
      });

      setStatus("Revisando incidentes reportados…");
      const rows = await incidentRows(modo !== "sin");
      const clusters = INC.clusterReports(rows, Date.now()).filter((c) => c.probability >= INC.VISIBLE_MIN);
      for (const option of options) {
        option.incidents = incidentsOnRoute(clusters, option.out.profile);
        option.blocked = option.incidents.some(
          (c) => c.severity === 3 && (c.level === "confirmado" || c.level === "probable")
        );
      }
      const open = options.filter((o) => !o.blocked);
      const pool = open.length ? open : options;
      const best = pool.reduce((a, b) => (b.cost.total < a.cost.total ? b : a));

      // Clima y LHASA solo para la ruta recomendada (menos datos).
      const riskKms = Array.from({ length: RISK_POINTS }, (_, i) => (best.out.profile.totalKm * (i + 0.5)) / RISK_POINTS);
      const today = new Date();
      const ctx = {
        inputs,
        options,
        best,
        riskKms,
        riskPoints: riskKms.map((km) => M.pointAtKm(best.out.profile, km)),
        lhasaDay: inputs.depart.toDateString() !== today.toDateString() && inputs.depart > today ? "tomorrow" : "today",
        along: [],
        lhasa: riskKms.map(() => null),
        departBest: null,
        modo,
        origen: result.origen,
        guardadaEn: result.t,
        lite: Boolean(result.lite),
        estimado,
        riesgo: "pendiente",
      };
      // Con buena señal se revisa todo de una vez; con señal débil queda en un botón.
      if (modo === "buena" && !estimado) {
        setStatus("Revisando clima y derrumbes en la ruta…");
        await cargarRiesgo(ctx);
      }

      render(ctx);
      setStatus("");
    } catch (error) {
      setStatus(
        navigator.onLine === false
          ? "Sin conexión. Calcula la ruta donde haya señal: queda guardada 7 días en el teléfono."
          : `No se pudo calcular: ${error.message}`,
        true
      );
    } finally {
      state.busy = false;
      ui.calc.disabled = false;
    }
  }

  /** Clima (Open-Meteo) y derrumbes (NASA) en 8 puntos de la ruta: ≈ 12 KB. */
  async function cargarRiesgo(ctx) {
    const [weather, lhasa] = await Promise.all([
      fetchWeather(ctx.riskPoints).catch(() => null),
      fetchLhasa(ctx.riskPoints, ctx.lhasaDay).catch(() => ctx.riskPoints.map(() => null)),
    ]);
    const timeAt = hoursAtKm(ctx.best.outSim);
    ctx.lhasa = lhasa;
    ctx.along = weather ? weatherAlong(weather, ctx.riskKms, timeAt, ctx.inputs.depart) : [];
    ctx.departBest = weather
      ? bestDeparture(weather, ctx.riskKms, timeAt, ctx.inputs.depart, ctx.inputs.product, ctx.best.outSim.hours)
      : null;
    ctx.riesgo = weather || lhasa.some((v) => v != null) ? "listo" : "fallo";
  }

  // --- resultado ------------------------------------------------------------------

  function alertsFor(ctx) {
    const { inputs, best, riskKms, along, lhasa, departBest } = ctx;
    const profile = best.out.profile;
    const list = [];

    for (const incident of best.incidents) {
      const type = INC.TYPES[incident.type];
      list.push({
        tone: incident.level === "confirmado" ? "bad" : "warn",
        icon: type.icon,
        text: `${type.label} ${incident.levelLabel.toLowerCase()} en km ${Math.round(incident.km)} (${whereLabel(profile, incident.km, inputs)}) · ${INC.SEVERITY[incident.severity]}`,
      });
    }

    const rainy = along.filter((p) => p && p.rain >= 1).sort((a, b) => b.rain - a.rain)[0];
    if (rainy) {
      list.push({
        tone: rainy.rain >= 5 ? "bad" : "warn",
        icon: "lluvia",
        text: `Lluvia al pasar: hasta ${num(rainy.rain, 1)} mm/h ${whereLabel(profile, rainy.km, inputs)}`,
      });
    }

    let topRisk = null;
    lhasa.forEach((value, index) => {
      if (value != null && (!topRisk || value > topRisk.value)) topRisk = { value, km: riskKms[index] };
    });
    if (topRisk && topRisk.value >= 0.04) {
      list.push({
        tone: topRisk.value >= 0.08 ? "bad" : "warn",
        icon: "derrumbe",
        text: `Riesgo de derrumbe ${topRisk.value >= 0.08 ? "elevado" : "moderado"} (NASA ${num(topRisk.value * 100, 1)} %) ${whereLabel(profile, topRisk.km, inputs)}`,
      });
    }

    const product = inputs.product;
    const temps = along.filter(Boolean).map((p) => p.temp);
    if (product && product.maxC != null && temps.length) {
      const peak = Math.max(...temps);
      if (peak > product.maxC + 5) {
        let text = `${product.label}: ideal ${num(product.minC, 0)}–${num(product.maxC, 0)} °C, en ruta hasta ${num(peak, 0)} °C`;
        if (departBest && departBest.peak <= peak - 3) {
          text += `. Saliendo ${clock(departBest.start)} llega con máx. ${num(departBest.peak, 0)} °C`;
        }
        list.push({ tone: "warn", icon: "calor", text });
      }
    }
    if (best.out.flat && !ctx.estimado) {
      list.push({ tone: "warn", icon: "alerta", text: "Sin datos de pendientes: el consumo se calculó como si fuera plano (menos preciso)." });
    } else if (!best.out.flat && best.route.elevFuente === "local") {
      list.push({ tone: "warn", icon: "mapa", text: "Pendientes tomadas del relieve guardado en el teléfono (cuadrícula de ≈1,5 km, algo menos detallada)." });
    }
    return list;
  }

  function profileSvg(option) {
    const W = 600;
    const H = 130;
    const PADX = 34;
    const PADY = 14;
    const { kms, elevations, profile } = option.out;
    const min = Math.min(...elevations);
    const max = Math.max(...elevations);
    const span = Math.max(50, max - min);
    const x = (km) => PADX + (km / profile.totalKm) * (W - PADX - 8);
    const y = (elev) => H - PADY - ((elev - min) / span) * (H - 2 * PADY);
    const line = kms.map((km, i) => `${x(km).toFixed(1)},${y(elevations[i]).toFixed(1)}`).join(" ");
    let svg = `<polygon class="pf-area" points="${x(0)},${H - PADY} ${line} ${x(profile.totalKm)},${H - PADY}"/>`;
    svg += `<polyline class="pf-line" points="${line}"/>`;
    svg += `<text class="pf-label" x="2" y="${y(max) + 4}">${Math.round(max)} m</text>`;
    svg += `<text class="pf-label" x="2" y="${y(min)}">${Math.round(min)} m</text>`;
    svg += `<text class="pf-label" x="${W - 8}" y="${H - 1}" text-anchor="end">${Math.round(profile.totalKm)} km</text>`;
    for (const incident of option.incidents) {
      const i = kms.findIndex((km) => km >= incident.km);
      const elev = elevations[Math.max(0, i)];
      svg += `<circle class="pf-inc lvl-${incident.level}" cx="${x(incident.km).toFixed(1)}" cy="${y(elev).toFixed(1)}" r="6"/>`;
    }
    // innerHTML en un contenedor para que el navegador cree elementos SVG reales.
    return h("div", {
      html: `<svg class="profile" viewBox="0 0 ${W} ${H}" role="img" aria-label="Perfil de altura de la ruta">${svg}</svg>`,
    });
  }

  function stat(value, label) {
    return h("div", { class: "stat" }, h("b", { text: value }), h("span", { text: label }));
  }

  function sourcesList() {
    const keys = ["diesel", "ley441", "ds3045", "upme", "icct", "ipcc", "idle", "osrm", "dem", "weather", "lhasa", "storage"];
    return h(
      "ul",
      { class: "sources" },
      keys.map((key) => {
        const source = M.SOURCES[key];
        return h(
          "li",
          null,
          source.url ? h("a", { href: source.url, target: "_blank", rel: "noreferrer", text: source.label }) : source.label
        );
      })
    );
  }

  /** Explica de dónde salió el cálculo cuando no es el completo con señal. */
  function avisoOrigen(ctx) {
    if (ctx.estimado) {
      return h(
        "p",
        { class: "aviso bad" },
        icons.el("sin-senal"),
        h("span", {
          text: `Estimación sin conexión: distancia en línea recta × ${num(RODEO, 2)}, ${VEL_ESTIMADA} km/h y sin pendientes. Calcula con señal para el valor real; la ruta queda guardada para la próxima vez.`,
        })
      );
    }
    if (ctx.origen === "guardada" && ctx.modo === "sin") {
      const fecha = new Date(ctx.guardadaEn).toLocaleString("es-BO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      return h("p", { class: "aviso" }, icons.el("sin-senal"), h("span", { text: `Sin señal: ruta guardada en el teléfono el ${fecha}.` }));
    }
    if (ctx.lite) {
      return h(
        "p",
        { class: "aviso" },
        icons.el("senal"),
        h("span", { text: "Modo liviano: ruta simplificada y 60 puntos de altura (un poco menos preciso, muchos menos datos)." })
      );
    }
    return null;
  }

  /** Clima y derrumbes: automáticos con buena señal; con señal débil, a pedido. */
  function bloqueRiesgo(ctx) {
    if (ctx.riesgo === "listo") return null;
    if (ctx.estimado || ctx.modo === "sin") {
      return h("p", { class: "muted", text: "El clima y el riesgo de derrumbe en la ruta necesitan señal." });
    }
    if (ctx.riesgo === "fallo") {
      return h("p", { class: "muted", text: "No se pudo revisar el clima ni los derrumbes. Prueba de nuevo con mejor señal." });
    }
    const boton = h("button", {
      type: "button",
      class: "btn riesgo-btn",
      onclick: async () => {
        boton.disabled = true;
        boton.textContent = "Revisando…";
        await cargarRiesgo(ctx);
        render(ctx);
      },
    });
    boton.append(icons.el("lluvia"), " Revisar lluvia, calor y derrumbes (≈ 12 KB)");
    return boton;
  }

  function render(ctx) {
    const { inputs, options, best } = ctx;
    const { outSim, backSim, cost } = best;
    const alerts = alertsFor(ctx);
    const arrival = new Date(inputs.depart.getTime() + outSim.hours * 3600e3);
    const osmUrl = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${inputs.from.lat}%2C${inputs.from.lon}%3B${inputs.to.lat}%2C${inputs.to.lon}`;

    const cards = [];

    cards.push(
      h(
        "div",
        { class: "card result" },
        h("p", { class: "kicker", text: best.blocked ? "Todas las rutas tienen cierres reportados" : options.length > 1 ? "Ruta recomendada" : "Tu ruta" }),
        h("h2", { text: `${inputs.from.name} → ${inputs.to.name}` }),
        avisoOrigen(ctx),
        h("p", { class: "route-name", text: `${best.name} · ${num(outSim.km, 0)} km · llegada ≈ ${clock(arrival)}` }),
        h(
          "div",
          { class: "stats" },
          stat(bs(cost.total), "costo ida y vuelta"),
          stat(`${num(cost.liters, 0)} L`, "diésel total"),
          stat(duration(outSim.hours), "manejo de ida"),
          cost.perTon != null ? stat(`${bs(cost.perTon)}/t`, "costo por tonelada") : stat(`Bs ${num(cost.perKm, 2)}`, "por km")
        ),
        cost.margin != null
          ? h(
              "p",
              { class: `margin ${cost.margin >= 0 ? "good" : "bad"}` },
              cost.margin >= 0
                ? `Te quedan ${bs(cost.margin)} después del diésel${cost.other || cost.tolls ? " y costos" : ""}`
                : `Pierdes ${bs(-cost.margin)} con ese flete`,
              h("small", { text: ` · flete mínimo para no perder: ${bs(cost.breakEvenPerTon)}/t` })
            )
          : null,
        backSim.empty && inputs.loadT > 0
          ? h("p", { class: "empty-return", text: `Volver vacío te cuesta ${bs(cost.emptyReturnDiesel)} en diésel (${num(backSim.liters, 0)} L). Una carga de regreso lo cubre.` })
          : null
      )
    );

    cards.push(
      h(
        "div",
        { class: "card" },
        h("h3", { text: alerts.length ? "Antes de salir" : ctx.riesgo === "listo" ? "Antes de salir: sin alertas en la ruta" : "Antes de salir" }),
        alerts.length
          ? h(
              "ul",
              { class: "alerts" },
              alerts.map((a) => h("li", { class: a.tone }, icons.el(a.icon || "alerta"), h("span", { text: a.text })))
            )
          : null,
        bloqueRiesgo(ctx),
        best.out.flat ? null : profileSvg(best),
        h(
          "p",
          { class: "muted" },
          `Subida acumulada ${num(outSim.climb, 0)} m · bajada ${num(outSim.descent, 0)} m · `,
          h("a", { href: osmUrl, target: "_blank", rel: "noreferrer", text: "ver en mapa" })
        )
      )
    );

    if (options.length > 1) {
      cards.push(
        h(
          "div",
          { class: "card" },
          h("h3", { text: "Otras rutas" }),
          h(
            "ul",
            { class: "alts" },
            options.map((o) =>
              h(
                "li",
                { class: o === best ? "is-best" : "" },
                h("span", { class: "alt-name", text: `${o === best ? "✓ " : ""}${o.name}` }),
                h("span", { text: `${num(o.outSim.km, 0)} km · ${duration(o.outSim.hours)} · ${bs(o.cost.total)}${o.blocked ? " · cierre reportado" : ""}` })
              )
            )
          )
        )
      );
    }

    const energy = outSim.energy;
    const energyTotal = energy.rolling + energy.aero + energy.lift || 1;
    const pct = (value) => `${Math.round((value / energyTotal) * 100)} %`;
    cards.push(
      h(
        "details",
        { class: "card how" },
        h("summary", { text: "¿Cómo se calculó?" }),
        h(
          "table",
          { class: "breakdown" },
          h(
            "tbody",
            null,
            [
              ["Ida cargado", `${num(outSim.liters, 1)} L · ${num(outSim.litersPer100, 1)} L/100 km · ${num(inputs.tare + inputs.loadT, 1)} t`],
              [backSim.empty ? "Vuelta vacío" : "Vuelta con carga", `${num(backSim.liters, 1)} L · ${num(backSim.litersPer100, 1)} L/100 km · ${num(inputs.tare + inputs.returnLoadT, 1)} t`],
              ["Esperas (ralentí)", `${num(M.IDLE_L_PER_H * inputs.waitHours, 1)} L`],
              ["Diésel", `${num(cost.liters, 1)} L × Bs ${num(inputs.dieselPrice, 2)} = ${bs(cost.diesel)}`],
              ["Peajes", bs(cost.tolls)],
              ["Otros costos", `${bs(cost.other)} (${num(inputs.otherPerKm, 2)} Bs/km)`],
              ["Total", bs(cost.total)],
              ["Energía de ida", `rodadura ${pct(energy.rolling)} · aire ${pct(energy.aero)} · subidas ${pct(energy.lift)}`],
            ].map(([label, value]) => h("tr", null, h("th", { text: label }), h("td", { text: value })))
          )
        ),
        h(
          "ul",
          { class: "method" },
          h("li", { text: "Ruta y velocidad de cada tramo: OpenStreetMap (OSRM). Para camión se limita a 90 km/h (DS 3045) y, en subidas, a lo que permite la potencia del motor." }),
          h("li", { text: "Altura del terreno cada 1–3 km (Copernicus DEM), suavizada para quitar ruido." }),
          h("li", { text: "Energía en la rueda = rodadura + resistencia del aire (según la altura) + subidas. En bajadas el motor consume al menos en ralentí (≈2 L/h)." }),
          h("li", { text: "Litros = energía × consumo específico del motor, sacado de la eficiencia medida en camiones reales (UPME/BID). Se calibró con el ensayo del ICCT y reproduce el consumo real de un 3 ejes en montaña (37,6–46,3 L/100 km)." }),
          h("li", { text: "Peso legal: Ley 441. Tara y potencia son valores típicos: ajústalos a tu camión en “Ajustes”." }),
          h("li", { text: "Tiempo: es tiempo de manejo sin paradas. Suma tus esperas en “Ajustes”." })
        ),
        h("p", { class: "muted", text: "Fuentes:" }),
        sourcesList()
      )
    );

    ui.result.replaceChildren(...cards);
    ui.result.hidden = false;
    if (!ctx.mostrado) ui.result.scrollIntoView({ behavior: "smooth", block: "start" });
    ctx.mostrado = true;
  }

  // --- eventos ------------------------------------------------------------------------

  buildForm();
  ui.form.addEventListener("submit", calculate);
  ui.swap.addEventListener("click", () => {
    const from = ui.from.value;
    ui.from.value = ui.to.value;
    ui.to.value = from;
  });
  ui.from.addEventListener("change", toggleCustom);
  ui.to.addEventListener("change", toggleCustom);
  for (const button of ui.returnButtons) {
    button.addEventListener("click", () => chooseReturn(button.dataset.return));
  }
  ui.tare.addEventListener("change", () => {
    const item = vehicle();
    const maxLoad = Math.max(0, item.gvw - numberOf(ui.tare, item.tare));
    if (numberOf(ui.load, 0) > maxLoad) ui.load.value = maxLoad;
  });

  // Señal: indicador en el encabezado y modo de cálculo.
  const indicador = document.querySelector("[data-red]");
  const pintarRed = () => red.pintar(indicador);
  red.alCambiar(pintarRed);
  pintarRed();
  red.medir("../../css/trayectorias.css");
  red.registrarSW("../../sw.js");
})();
