/**
 * Almacenamiento local + sincronización para Reportes de Incidentes.
 *
 * Pensado para señal débil:
 * - Todo reporte se guarda primero en el teléfono (localStorage) y queda en cola.
 * - Una sola petición POST envía la cola y trae solo lo nuevo (cursor incremental).
 * - Si no hay señal, la cola espera y se envía sola al volver la conexión.
 */
(function () {
  "use strict";
  const core = window.NorteIncidentes;

  const KEYS = {
    device: "nsc-inc-device",
    rows: "nsc-inc-rows",
    outbox: "nsc-inc-outbox",
    cursor: "nsc-inc-cursor",
    counter: "nsc-inc-counter",
    bytes: "nsc-inc-bytes",
    prefs: "nsc-inc-prefs",
    lhasa: "nsc-inc-lhasa",
  };
  const KEEP_MS = 72 * 3600e3;
  const DEMO_DEVICE = /^demo\d$/;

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
      // Sin almacenamiento disponible: el panel sigue funcionando en memoria.
    }
  }

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  function randomId(length) {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    const buffer = new Uint8Array(length);
    crypto.getRandomValues(buffer);
    return Array.from(buffer, (value) => chars[value % 36]).join("");
  }

  const API = location.protocol.startsWith("http")
    ? new URL(window.NORTE_API || "../../api/incidentes/sync", location.href).href
    : null;

  let device = load(KEYS.device, null);
  if (typeof device !== "string" || !/^[a-z0-9]{8}$/.test(device)) {
    device = randomId(8);
    save(KEYS.device, device);
  }

  const rows = new Map(
    load(KEYS.rows, [])
      .filter(core.validRow)
      .map((row) => [row[0], row])
  );
  const outbox = new Set(load(KEYS.outbox, []).filter((id) => rows.has(id)));
  let cursor = load(KEYS.cursor, 0);
  let counter = load(KEYS.counter, 0);
  const bytes = Object.assign({ up: 0, down: 0 }, load(KEYS.bytes, {}));
  const lhasaCache = load(KEYS.lhasa, {});
  let syncing = null;
  let lastSync = { mode: API ? "pending" : "local", at: 0 };
  const listeners = new Set();

  function persist() {
    save(KEYS.rows, [...rows.values()]);
    save(KEYS.outbox, [...outbox]);
    save(KEYS.cursor, cursor);
    save(KEYS.counter, counter);
    save(KEYS.bytes, bytes);
  }

  function emit() {
    for (const listener of listeners) listener();
  }

  function prune() {
    const limit = Math.floor((Date.now() - KEEP_MS) / 60000);
    for (const [id, row] of rows) {
      if (row[4] < limit) {
        rows.delete(id);
        outbox.delete(id);
      }
    }
  }

  /** Guarda un reporte o voto. opts.device/opts.time solo para la simulación. */
  function add(report, opts) {
    const options = opts || {};
    const owner = options.device || device;
    let id;
    if (options.device) {
      id = `${owner}-${randomId(4)}`;
    } else {
      counter += 1;
      id = `${owner}-${counter.toString(36)}`;
    }
    const row = core.makeRow({
      id,
      type: report.type,
      lat: report.lat,
      lon: report.lon,
      time: options.time || Date.now(),
      severity: report.severity,
      device: owner,
      vote: report.vote,
      note: report.note,
    });
    if (!core.validRow(row)) {
      throw new Error("El reporte está incompleto o la ubicación está fuera de Bolivia.");
    }
    rows.set(id, row);
    if (!options.device) outbox.add(id);
    persist();
    emit();
    return row;
  }

  function sync() {
    if (syncing) return syncing;
    if (!API) {
      lastSync = { mode: "local", at: Date.now() };
      return Promise.resolve(lastSync);
    }
    if (navigator.onLine === false) {
      lastSync = { mode: "offline", at: Date.now() };
      emit();
      return Promise.resolve(lastSync);
    }
    const sent = [...outbox].map((id) => rows.get(id)).filter(Boolean);
    const body = JSON.stringify({ s: cursor, r: sent });

    syncing = (async () => {
      try {
        const response = await fetch(API, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          cache: "no-store",
          signal: timeoutSignal(12000),
        });
        bytes.up += body.length;
        const text = await response.text();
        bytes.down += text.length;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = JSON.parse(text);
        // Con 200 el servidor procesó todas las filas enviadas (aceptadas o descartadas).
        for (const row of sent) outbox.delete(row[0]);
        let received = 0;
        for (const row of data.r || []) {
          if (core.validRow(row) && !rows.has(row[0])) {
            rows.set(row[0], row);
            received += 1;
          }
        }
        if (Number.isInteger(data.c)) cursor = data.c;
        prune();
        lastSync = { mode: "online", at: Date.now(), received, sent: sent.length };
      } catch (_) {
        lastSync = { mode: navigator.onLine === false ? "offline" : "error", at: Date.now() };
      } finally {
        persist();
        syncing = null;
        emit();
      }
      return lastSync;
    })();
    return syncing;
  }

  /** Crea reportes de choferes ficticios sobre la línea del tramo (solo en este equipo). */
  function simulate(line) {
    for (const [id, row] of rows) {
      if (DEMO_DEVICE.test(row[6])) rows.delete(id);
    }
    const now = Date.now();
    const a = core.pointAtKm(line, line.total * 0.45);
    const b = core.pointAtKm(line, line.total * 0.7);
    const c = core.pointAtKm(line, line.total * 0.2);
    const plan = [
      ["demo1", "D", a, 3, 1, 40, "Piedras grandes en la curva"],
      ["demo2", "D", a, 3, 1, 25, ""],
      ["demo3", "D", a, 2, 1, 8, "Ya pasa un carril"],
      ["demo4", "L", b, 2, 1, 90, ""],
      ["demo5", "L", b, 2, 1, 60, ""],
      ["demo6", "L", b, 2, -1, 15, "Ya limpiaron"],
      ["demo7", "B", c, 3, 1, 5, "Bloqueo en el puente"],
    ];
    const spread = 300 / 55500; // ±300 m alrededor del punto
    for (const [owner, type, base, severity, vote, minutesAgo, note] of plan) {
      add(
        {
          type,
          lat: base.lat + (Math.random() - 0.5) * spread,
          lon: base.lon + (Math.random() - 0.5) * spread,
          severity,
          vote,
          note,
        },
        { device: owner, time: now - minutesAgo * 60000 }
      );
    }
  }

  function clearSimulation() {
    for (const [id, row] of rows) {
      if (DEMO_DEVICE.test(row[6])) rows.delete(id);
    }
    persist();
    emit();
  }

  window.NorteIncidentesStore = {
    device,
    apiAvailable: Boolean(API),
    timeoutSignal,
    add,
    sync,
    simulate,
    clearSimulation,
    all() {
      prune();
      return [...rows.values()];
    },
    pending: () => outbox.size,
    hasDemo: () => [...rows.values()].some((row) => DEMO_DEVICE.test(row[6])),
    lastSync: () => lastSync,
    bytes: () => ({ ...bytes }),
    countBytes(up, down) {
      bytes.up += up;
      bytes.down += down;
      save(KEYS.bytes, bytes);
    },
    onChange(listener) {
      listeners.add(listener);
    },
    prefs: {
      get: () => load(KEYS.prefs, {}),
      set: (value) => save(KEYS.prefs, value),
    },
    lhasa: {
      get: (key) => lhasaCache[key] || null,
      set(key, value) {
        lhasaCache[key] = value;
        const cutoff = Date.now() - 6 * 3600e3;
        for (const [cacheKey, entry] of Object.entries(lhasaCache)) {
          if (entry.t < cutoff) delete lhasaCache[cacheKey];
        }
        save(KEYS.lhasa, lhasaCache);
      },
    },
  };
})();
