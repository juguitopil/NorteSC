/**
 * Núcleo de Reportes de Incidentes (se usa en el navegador y en server/server.js).
 *
 * - Formato compacto de reporte (una fila = un arreglo corto) para gastar pocos datos.
 * - Codificación en un solo SMS para cuando no hay datos móviles.
 * - Agrupación de reportes cercanos y cálculo de veracidad: cuantos más choferes
 *   distintos reportan lo mismo, más probable es que el incidente sea real.
 *
 * Sin dependencias.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NorteIncidentes = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  /**
   * radiusKm: dos reportes del mismo tipo a menos de esta distancia son el mismo incidente.
   * halfLifeH: cada cuántas horas un reporte pierde la mitad de su peso.
   */
  const TYPES = {
    D: { label: "Derrumbe", icon: "derrumbe", radiusKm: 1.0, halfLifeH: 12 },
    I: { label: "Agua en la vía", icon: "agua", radiusKm: 1.0, halfLifeH: 6 },
    L: { label: "Lodo / barro", icon: "lodo", radiusKm: 0.8, halfLifeH: 8 },
    B: { label: "Bloqueo", icon: "bloqueo", radiusKm: 0.6, halfLifeH: 6 },
    A: { label: "Accidente", icon: "accidente", radiusKm: 0.5, halfLifeH: 3 },
    C: { label: "Camino dañado", icon: "camino", radiusKm: 0.5, halfLifeH: 48 },
  };
  const TYPE_ORDER = ["D", "I", "L", "B", "A", "C"];

  const SEVERITY = {
    1: "Pasa con cuidado",
    2: "Paso lento",
    3: "Cerrado",
  };

  /**
   * Veracidad (log-odds):
   * - Todo incidente parte de una probabilidad previa de 20 %.
   * - Cada equipo/chofer distinto que confirma suma W_CONFIRM; cada "ya no está" resta W_DENY.
   * - Un mismo equipo cuenta una sola vez (vale su último voto).
   * - El peso de cada voto decae con la vida media del tipo de incidente.
   * Con reportes frescos: 1 chofer ≈ 43 %, 2 ≈ 69 %, 3 ≈ 87 %.
   */
  const PRIOR = 0.2;
  const W_CONFIRM = 1.1;
  const W_DENY = 1.3;
  const LHASA_BOOST_HIGH = 0.8; // NASA LHASA hoy >= 4 %
  const LHASA_BOOST_MID = 0.3; // NASA LHASA hoy >= 1 %

  const LEVELS = [
    { id: "confirmado", label: "Confirmado", min: 0.8 },
    { id: "probable", label: "Probable", min: 0.5 },
    { id: "sin-confirmar", label: "Sin confirmar", min: 0 },
  ];
  /** Por debajo de esto el incidente se oculta (descartado o vencido). */
  const VISIBLE_MIN = 0.25;

  const NOTE_MAX = 80;
  /** Caja aproximada de Bolivia: se rechazan reportes fuera de ella. */
  const BOUNDS = { south: -23, north: -9, west: -70, east: -57 };
  const ID_RE = /^[a-z0-9]{4,12}-[a-z0-9]{1,8}$/;
  const DEVICE_RE = /^[a-z0-9]{4,12}$/;

  // ---------------------------------------------------------------------------
  // Formato de fila: [id, tipo, lat*1e4, lon*1e4, minuto_unix, severidad, equipo, voto, nota]
  // lat/lon con 4 decimales ≈ 11 m de precisión.
  // ---------------------------------------------------------------------------

  function cleanNote(note) {
    return String(note || "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, NOTE_MAX);
  }

  function makeRow(report) {
    return [
      report.id,
      report.type,
      Math.round(report.lat * 1e4),
      Math.round(report.lon * 1e4),
      Math.floor(report.time / 60000),
      report.severity,
      report.device,
      report.vote > 0 ? 1 : -1,
      cleanNote(report.note),
    ];
  }

  function validRow(row) {
    if (!Array.isArray(row) || row.length < 8 || row.length > 9) return false;
    const [id, type, la, lo, minute, severity, device, vote] = row;
    const note = row.length === 9 ? row[8] : "";
    return (
      typeof device === "string" &&
      DEVICE_RE.test(device) &&
      typeof id === "string" &&
      ID_RE.test(id) &&
      id.startsWith(`${device}-`) &&
      Object.prototype.hasOwnProperty.call(TYPES, type) &&
      Number.isInteger(la) &&
      la >= BOUNDS.south * 1e4 &&
      la <= BOUNDS.north * 1e4 &&
      Number.isInteger(lo) &&
      lo >= BOUNDS.west * 1e4 &&
      lo <= BOUNDS.east * 1e4 &&
      Number.isInteger(minute) &&
      minute > 0 &&
      (severity === 1 || severity === 2 || severity === 3) &&
      (vote === 1 || vote === -1) &&
      typeof note === "string" &&
      note.length <= NOTE_MAX
    );
  }

  function readRow(row) {
    if (!validRow(row)) return null;
    return {
      id: row[0],
      type: row[1],
      lat: row[2] / 1e4,
      lon: row[3] / 1e4,
      minute: row[4],
      severity: row[5],
      device: row[6],
      vote: row[7],
      note: row[8] || "",
    };
  }

  // ---------------------------------------------------------------------------
  // SMS: "NSC1 D3+ -2r6c -dp8s hhzk9 k3j9x2ab 4 nota"
  // tipo+severidad+voto, lat, lon y minuto en base 36, equipo, secuencia, nota.
  // Sin tildes para que entre en un SMS de 160 caracteres (GSM-7).
  // ---------------------------------------------------------------------------

  function smsSafe(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\x20-\x7e]/g, "")
      .trim();
  }

  function toSms(row) {
    const [id, type, la, lo, minute, severity, device, vote] = row;
    const parts = [
      "NSC1",
      `${type}${severity}${vote > 0 ? "+" : "-"}`,
      la.toString(36),
      lo.toString(36),
      minute.toString(36),
      device,
      id.slice(device.length + 1),
    ];
    const note = smsSafe(row[8]);
    if (note) parts.push(note);
    return parts.join(" ");
  }

  const SMS_RE =
    /^\s*NSC1\s+([A-Z])([1-3])([+-])\s+(-?[0-9a-z]+)\s+(-?[0-9a-z]+)\s+([0-9a-z]+)\s+([0-9a-z]{4,12})\s+([0-9a-z]{1,8})(?:\s+([\s\S]+?))?\s*$/i;

  function fromSms(text) {
    const match = SMS_RE.exec(String(text || ""));
    if (!match) return null;
    const device = match[7].toLowerCase();
    const row = [
      `${device}-${match[8].toLowerCase()}`,
      match[1].toUpperCase(),
      parseInt(match[4], 36),
      parseInt(match[5], 36),
      parseInt(match[6], 36),
      Number(match[2]),
      device,
      match[3] === "+" ? 1 : -1,
      cleanNote(match[9]),
    ];
    return validRow(row) ? row : null;
  }

  // ---------------------------------------------------------------------------
  // Geometría
  // ---------------------------------------------------------------------------

  function haversineKm(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** points: [{name, lat, lon}] → línea con km acumulados. */
  function buildLine(points) {
    const cum = [0];
    for (let index = 1; index < points.length; index += 1) {
      cum.push(cum[index - 1] + haversineKm(points[index - 1], points[index]));
    }
    return { points, cum, total: cum[cum.length - 1] };
  }

  /** Proyecta un punto sobre la línea: km recorrido y distancia a la vía. */
  function projectOnLine(line, lat, lon) {
    const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
    const ky = 110.57;
    let best = { km: 0, offKm: Infinity };
    for (let index = 1; index < line.points.length; index += 1) {
      const a = line.points[index - 1];
      const b = line.points[index];
      const ax = (a.lon - lon) * kx;
      const ay = (a.lat - lat) * ky;
      const dx = (b.lon - lon) * kx - ax;
      const dy = (b.lat - lat) * ky - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
      const off = Math.hypot(ax + t * dx, ay + t * dy);
      if (off < best.offKm) {
        best = {
          km: line.cum[index - 1] + t * (line.cum[index] - line.cum[index - 1]),
          offKm: off,
        };
      }
    }
    return best;
  }

  function pointAtKm(line, km) {
    const target = Math.min(line.total, Math.max(0, km));
    for (let index = 1; index < line.points.length; index += 1) {
      if (target <= line.cum[index] || index === line.points.length - 1) {
        const span = line.cum[index] - line.cum[index - 1] || 1;
        const t = Math.min(1, Math.max(0, (target - line.cum[index - 1]) / span));
        const a = line.points[index - 1];
        const b = line.points[index];
        return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      }
    }
    return { lat: line.points[0].lat, lon: line.points[0].lon };
  }

  // ---------------------------------------------------------------------------
  // Agrupación y veracidad
  // ---------------------------------------------------------------------------

  function levelFor(probability) {
    return LEVELS.find((level) => probability >= level.min) || LEVELS[LEVELS.length - 1];
  }

  function scoreCluster(cluster, nowMinute, lhasa) {
    const type = TYPES[cluster.type];
    const latestByDevice = new Map();
    for (const report of cluster.reports) latestByDevice.set(report.device, report);

    let logit = Math.log(PRIOR / (1 - PRIOR));
    let confirms = 0;
    let denials = 0;
    let latestConfirm = null;
    let latestNote = "";
    const votes = {};
    for (const report of latestByDevice.values()) {
      const ageH = Math.max(0, nowMinute - report.minute) / 60;
      const decay = Math.pow(0.5, ageH / type.halfLifeH);
      votes[report.device] = report.vote;
      if (report.vote > 0) {
        confirms += 1;
        logit += W_CONFIRM * decay;
        if (!latestConfirm || report.minute >= latestConfirm.minute) latestConfirm = report;
      } else {
        denials += 1;
        logit -= W_DENY * decay;
      }
    }
    for (const report of cluster.reports) {
      if (report.note) latestNote = report.note;
    }

    if (cluster.type === "D" && lhasa != null) {
      if (lhasa >= 0.04) logit += LHASA_BOOST_HIGH;
      else if (lhasa >= 0.01) logit += LHASA_BOOST_MID;
    }

    const probability = 1 / (1 + Math.exp(-logit));
    const level = levelFor(probability);
    return {
      ...cluster,
      probability,
      level: level.id,
      levelLabel: level.label,
      confirms,
      denials,
      reporters: latestByDevice.size,
      severity: latestConfirm ? latestConfirm.severity : cluster.reports[0].severity,
      note: latestNote,
      lhasa: cluster.type === "D" ? lhasa : null,
      votes,
    };
  }

  /**
   * rows: filas compactas. options.lhasaAt(lat, lon) → probabilidad NASA o null.
   * Devuelve todos los incidentes con su probabilidad (filtrar con VISIBLE_MIN).
   */
  function clusterReports(rows, nowMs, options) {
    const lhasaAt = (options && options.lhasaAt) || (() => null);
    const nowMinute = Math.floor(nowMs / 60000);
    const reports = rows
      .map(readRow)
      .filter(Boolean)
      .sort((a, b) => a.minute - b.minute || (a.id < b.id ? -1 : 1));

    const clusters = [];
    for (const report of reports) {
      const type = TYPES[report.type];
      if (nowMinute - report.minute > type.halfLifeH * 60 * 4) continue;
      let best = null;
      let bestDistance = Infinity;
      for (const cluster of clusters) {
        if (cluster.type !== report.type) continue;
        if (report.minute - cluster.lastMinute > type.halfLifeH * 60 * 2) continue;
        const distance = haversineKm(cluster, report);
        if (distance <= type.radiusKm && distance < bestDistance) {
          best = cluster;
          bestDistance = distance;
        }
      }
      if (!best) {
        best = {
          id: report.id,
          type: report.type,
          lat: report.lat,
          lon: report.lon,
          firstMinute: report.minute,
          lastMinute: report.minute,
          reports: [],
        };
        clusters.push(best);
      }
      best.reports.push(report);
      best.lastMinute = report.minute;
      const positives = best.reports.filter((item) => item.vote > 0);
      if (positives.length) {
        best.lat = positives.reduce((sum, item) => sum + item.lat, 0) / positives.length;
        best.lon = positives.reduce((sum, item) => sum + item.lon, 0) / positives.length;
      }
    }

    return clusters.map((cluster) =>
      scoreCluster(cluster, nowMinute, lhasaAt(cluster.lat, cluster.lon))
    );
  }

  return {
    TYPES,
    TYPE_ORDER,
    SEVERITY,
    LEVELS,
    VISIBLE_MIN,
    NOTE_MAX,
    BOUNDS,
    makeRow,
    validRow,
    readRow,
    toSms,
    fromSms,
    haversineKm,
    buildLine,
    projectOnLine,
    pointAtKm,
    clusterReports,
  };
});
