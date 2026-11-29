/**
 * Modelo de cálculo de trayectorias para camiones de carga (navegador y Node).
 *
 * El consumo se calcula con física de carretera, tramo por tramo:
 *   Energía en la rueda = rodadura + aire + subida
 *     E = Crr·m·g·d  +  ½·ρ(h)·CdA·v²·d  +  m·g·Δh
 *   Combustible (L) = E [kWh] × BSFC [g/kWh] / densidad [g/L]
 *   En bajadas la energía puede ser ≤ 0: el motor igual consume en ralentí.
 *
 * Cada constante lleva su fuente en SOURCES. Lo que no tiene una fuente
 * verificable está marcado como "supuesto" y se puede editar en el panel.
 * Sin dependencias.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NorteTrayectorias = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const SOURCES = {
    diesel: {
      label: "ANH – precio del diésel Bs 20,57/L desde el 24/11/2026 (DS 5716)",
      url: "https://lapatria.bo/dinero-negocios/economia/anh-actualiza-precio-diesel-bs-litro/",
    },
    ley441: {
      label: "Ley 441 (2013), Art. 8 y 10: pesos máximos por eje y tope de 45 t",
      url: "https://www.lexivox.org/norms/BO-L-N441.xhtml",
    },
    ds3045: {
      label: "DS 3045 (2017), art. transitorio 1: camiones de carga hasta 90 km/h en vía pavimentada",
      url: "https://www.lexivox.org/norms/BO-DS-N3045.html",
    },
    upme: {
      label: "UPME/BID (Colombia), Línea base de consumo de vehículos de carga: eficiencia medida por configuración y consumo real",
      url: "https://docs.upme.gov.co/DemandayEficiencia/Documents/1_Reporte_linea_base_EE_carga.pdf",
    },
    icct: {
      label: "ICCT/TU Graz (2018): tractocamión típico CdA 5,21 m², tara del tracto 7.365 kg, 32,6 L/100 km",
      url: "https://theicct.org/wp-content/uploads/2021/06/HDV-EU-fuel-consumption_ICCT-Fact-Sheet_08042018_vF.pdf",
    },
    ipcc: {
      label: "IPCC 2006 (vía Reg. UE 601/2012): poder calorífico del diésel 43,0 MJ/kg",
      url: "https://legislation.gov.uk/eur/2012/601/annex/VI/2020-01-31/data.xht",
    },
    idle: {
      label: "Guía de eficiencia para el transporte de cargas (Argentina): ralentí ≈ 2 L/h",
      url: "https://www.argentina.gob.ar/sites/default/files/guia_eficiente_para_el_transporte_automotor_de_cargas_0.pdf",
    },
    storage: {
      label: "Kansas State Univ. / UMaine Ext. Bulletin 4135: temperatura y vida de almacenamiento",
      url: "https://extension.umaine.edu/publications/4135e/",
    },
    osrm: { label: "OSRM sobre OpenStreetMap: ruta, distancia y velocidad por tramo", url: "https://project-osrm.org/" },
    dem: {
      label: "Open-Meteo Elevation (Copernicus DEM GLO-90): altura del terreno",
      url: "https://open-meteo.com/en/docs/elevation-api",
    },
    weather: { label: "Open-Meteo Forecast: temperatura y lluvia por hora", url: "https://open-meteo.com/en/docs" },
    lhasa: { label: "NASA LHASA 2: probabilidad de deslizamiento", url: "https://landslides.nasa.gov/" },
    reto: {
      label: "Reto 1, Hackathon Regional 2026: flete de soya a Arica Bs 1.550/t (Correo del Sur, 26/10/2026)",
      url: "",
    },
  };

  const G = 9.81;
  const DIESEL_PRICE_BS = 20.57; // ANH, 24/11/2026
  const DIESEL_KG_PER_L = 0.835; // densidad típica del diésel EN 590 (820–845 kg/m³)
  const DIESEL_MJ_PER_KG = 43.0; // IPCC 2006
  const IDLE_L_PER_H = 2; // guía argentina
  const TRUCK_SPEED_LIMIT_KMH = 90; // DS 3045
  /** Supuesto: neumáticos de camión en uso (la etiqueta UE clase A de C3 es ≤ 4 N/kN). */
  const CRR_DEFAULT = 0.007;
  /** Supuesto: fracción de la potencia del motor que llega a la rueda en subida sostenida. */
  const POWER_AT_WHEEL = 0.85;
  /**
   * Aceleraciones y frenadas: energía extra sobre rodadura + aire. Calibrado para que
   * el tráiler de referencia del ICCT en plano dé los 32,6 L/100 km medidos (29,2 sin ajuste).
   */
  const TRANSIENT_FACTOR = 32.6 / 29.2;

  /** BSFC a partir de la eficiencia combustible→rueda medida por UPME (Tabla 2.7). */
  const bsfcFromEfficiency = (efficiency) => 3600 / (efficiency * DIESEL_MJ_PER_KG);

  /**
   * gvw: peso bruto máximo legal (Ley 441) · tare: tara (supuesto, editable)
   * cda: área de arrastre [m²] · powerKw: potencia (supuesto, editable)
   * efficiency: eficiencia medida UPME por configuración.
   */
  const VEHICLES = {
    C2: {
      label: "Camión 2 ejes",
      short: "2 ejes",
      gvw: 18, // 7 t eje direccional + 11 t eje simple 4 llantas
      tare: 6.5,
      cda: 4.5, // supuesto: el ICCT midió el rígido de 18 t pero no publica su CdA
      powerKw: 180,
      efficiency: 0.319, // UPME C2G
    },
    C3: {
      label: "Camión 3 ejes",
      short: "3 ejes",
      gvw: 25, // 7 t + 18 t tándem 8 llantas
      tare: 9,
      cda: 5.0, // supuesto
      powerKw: 260,
      efficiency: 0.2829, // UPME C3
    },
    T3S3: {
      label: "Tráiler (tracto + semirremolque)",
      short: "Tráiler",
      gvw: 45, // Ley 441 Art. 10 (la suma de ejes 7+18+25 = 50 t queda topada en 45 t)
      tare: 15, // tracto 7,365 t (ICCT) + semirremolque ≈ 7,5 t (supuesto)
      cda: 5.21, // ICCT, medido
      powerKw: 330,
      efficiency: 0.334, // UPME 3SX
    },
  };

  /** °F de la tabla KSU/UMaine convertidos a °C. maxC = temperatura ideal más alta. */
  const PRODUCTS = [
    { id: "tomate-verde", label: "Tomate pintón / verde", minC: 12.8, maxC: 21.1, life: "1–3 semanas" },
    { id: "tomate", label: "Tomate maduro", minC: 12.8, maxC: 21.1, life: "4–7 días" },
    { id: "lechuga", label: "Lechuga", minC: 0, maxC: 0, life: "2–3 semanas" },
    { id: "choclo", label: "Choclo", minC: 0, maxC: 0, life: "5–8 días" },
    { id: "brocoli", label: "Brócoli", minC: 0, maxC: 0, life: "10–14 días" },
    { id: "vainita", label: "Vainita", minC: 4.4, maxC: 7.2, life: "7–10 días" },
    { id: "arveja", label: "Arveja verde", minC: 0, maxC: 0, life: "1–2 semanas" },
    { id: "pimenton", label: "Pimentón / locoto", minC: 7.2, maxC: 12.8, life: "2–3 semanas" },
    { id: "pepino", label: "Pepino", minC: 10, maxC: 12.8, life: "10–14 días" },
    { id: "zanahoria", label: "Zanahoria", minC: 0, maxC: 0, life: "7–9 meses" },
    { id: "repollo", label: "Repollo", minC: 0, maxC: 0, life: "3–6 semanas" },
    { id: "papa", label: "Papa", minC: 3.3, maxC: 4.4, life: "5–10 meses" },
    { id: "cebolla", label: "Cebolla seca", minC: 0, maxC: 0, life: "1–8 meses" },
    { id: "sandia", label: "Sandía", minC: 10, maxC: 15.6, life: "2–3 semanas" },
    { id: "zapallo", label: "Zapallo", minC: 10, maxC: 10, life: "1–6 meses" },
    { id: "grano", label: "Grano seco (soya, maíz, trigo)", minC: null, maxC: null, life: "" },
    { id: "otro", label: "Otro / no perecedero", minC: null, maxC: null, life: "" },
  ];

  /**
   * Lugares de carga y entrega. Coordenadas aproximadas del centro de cada
   * localidad; OSRM las ajusta a la vía más cercana.
   */
  const PLACES = [
    { id: "scz", name: "Santa Cruz de la Sierra", lat: -17.7833, lon: -63.1821 },
    { id: "comarapa", name: "Comarapa", lat: -17.9136, lon: -64.5303 },
    { id: "saipina", name: "Saipina", lat: -18.086, lon: -64.605 },
    { id: "mairana", name: "Mairana", lat: -18.1193, lon: -63.9573 },
    { id: "samaipata", name: "Samaipata", lat: -18.1797, lon: -63.8756 },
    { id: "vallegrande", name: "Vallegrande", lat: -18.4897, lon: -64.1067 },
    { id: "warnes", name: "Warnes", lat: -17.51, lon: -63.165 },
    { id: "montero", name: "Montero", lat: -17.338, lon: -63.25 },
    { id: "mineros", name: "Mineros", lat: -17.118, lon: -63.232 },
    { id: "portachuelo", name: "Portachuelo", lat: -17.352, lon: -63.395 },
    { id: "yapacani", name: "Yapacaní", lat: -17.4, lon: -63.833 },
    { id: "sanjulian", name: "San Julián", lat: -16.906, lon: -62.616 },
    { id: "cuatrocanadas", name: "Cuatro Cañadas", lat: -17.446, lon: -62.391 },
    { id: "pailon", name: "Pailón", lat: -17.659, lon: -62.72 },
    { id: "sanjose", name: "San José de Chiquitos", lat: -17.846, lon: -60.74 },
    { id: "concepcion", name: "Concepción", lat: -16.136, lon: -62.026 },
    { id: "puertosuarez", name: "Puerto Suárez", lat: -18.963, lon: -57.797 },
    { id: "cochabamba", name: "Cochabamba", lat: -17.3895, lon: -66.1568 },
    { id: "sucre", name: "Sucre", lat: -19.0333, lon: -65.2627 },
    { id: "lapaz", name: "La Paz", lat: -16.4955, lon: -68.1336 },
    { id: "yacuiba", name: "Yacuiba", lat: -22.0153, lon: -63.6775 },
    { id: "arica", name: "Arica (Chile)", lat: -18.4783, lon: -70.3126 },
  ];

  // ---------------------------------------------------------------------------
  // Geometría
  // ---------------------------------------------------------------------------

  /** Decodifica una polilínea de Google/OSRM (precisión 5) → [[lat, lon], ...]. */
  function decodePolyline(text, precision) {
    const factor = Math.pow(10, precision || 5);
    const points = [];
    let index = 0;
    let lat = 0;
    let lon = 0;
    while (index < text.length) {
      for (const axis of [0, 1]) {
        let result = 0;
        let shift = 0;
        let byte;
        do {
          byte = text.charCodeAt(index++) - 63;
          result |= (byte & 0x1f) << shift;
          shift += 5;
        } while (byte >= 0x20);
        const delta = result & 1 ? ~(result >> 1) : result >> 1;
        if (axis === 0) lat += delta;
        else lon += delta;
      }
      points.push([lat / factor, lon / factor]);
    }
    return points;
  }

  function haversineKm(aLat, aLon, bLat, bLon) {
    const rad = Math.PI / 180;
    const dLat = (bLat - aLat) * rad;
    const dLon = (bLon - aLon) * rad;
    const h =
      Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * Une la geometría con las anotaciones de OSRM (distancia y duración por tramo).
   * Devuelve los km acumulados de cada nodo y la velocidad de cada tramo.
   */
  function buildProfile(coords, distances, durations) {
    const cumKm = [0];
    const segKm = [];
    const segKmh = [];
    for (let index = 0; index < coords.length - 1; index += 1) {
      const meters =
        distances && distances[index] != null
          ? distances[index]
          : haversineKm(coords[index][0], coords[index][1], coords[index + 1][0], coords[index + 1][1]) * 1000;
      const seconds = durations && durations[index] != null ? durations[index] : meters / (60 / 3.6);
      segKm.push(meters / 1000);
      segKmh.push(seconds > 0 ? (meters / seconds) * 3.6 : 60);
      cumKm.push(cumKm[index] + meters / 1000);
    }
    return { coords, cumKm, segKm, segKmh, totalKm: cumKm[cumKm.length - 1] };
  }

  /** Punto (lat, lon) en el km indicado. */
  function pointAtKm(profile, km) {
    const { coords, cumKm } = profile;
    if (km <= 0) return coords[0];
    for (let index = 1; index < cumKm.length; index += 1) {
      if (cumKm[index] >= km) {
        const span = cumKm[index] - cumKm[index - 1] || 1;
        const t = (km - cumKm[index - 1]) / span;
        const a = coords[index - 1];
        const b = coords[index];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
    }
    return coords[coords.length - 1];
  }

  /** Km donde se mide la altura: cada ~2 km, hasta maxPoints (Open-Meteo acepta 100 por consulta). */
  function sampleKms(totalKm, maxPoints) {
    const limit = maxPoints || 300;
    const spacing = Math.max(2, totalKm / (limit - 1));
    const count = Math.max(2, Math.ceil(totalKm / spacing) + 1);
    return Array.from({ length: count }, (_, index) => Math.min(totalKm, (index * totalKm) / (count - 1)));
  }

  /**
   * Quita el ruido del modelo de elevación (90 m): mediana de 3 y luego promedio de 5.
   * Sin esto, cada salto falso de unos metros suma subidas que no existen.
   */
  function smoothElevations(values) {
    const median = values.map((_, index) => {
      const window = values.slice(Math.max(0, index - 1), index + 2).sort((a, b) => a - b);
      return window[Math.floor(window.length / 2)];
    });
    return median.map((_, index) => {
      const window = median.slice(Math.max(0, index - 2), index + 3);
      return window.reduce((sum, value) => sum + value, 0) / window.length;
    });
  }

  /** Densidad del aire según la altura (atmósfera estándar ISA). */
  function airDensity(altitudeM) {
    return 1.225 * Math.pow(1 - 2.25577e-5 * Math.max(0, altitudeM), 4.25588);
  }

  // ---------------------------------------------------------------------------
  // Consumo y tiempo
  // ---------------------------------------------------------------------------

  /**
   * profile: buildProfile · kms/elevations: altura en cada km de sampleKms
   * truck: { massT, cda, powerKw, efficiency, crr }
   * Devuelve km, horas, litros, subida y bajada acumuladas y el detalle por intervalo.
   */
  function simulate(profile, kms, elevations, truck) {
    const massKg = truck.massT * 1000;
    const crr = truck.crr != null ? truck.crr : CRR_DEFAULT;
    const bsfc = bsfcFromEfficiency(truck.efficiency);
    const wheelPowerW = truck.powerKw * 1000 * POWER_AT_WHEEL;
    const speedCap = truck.speedCapKmh || TRUCK_SPEED_LIMIT_KMH;

    let liters = 0;
    let hours = 0;
    let climb = 0;
    let descent = 0;
    const intervals = [];
    let node = 0;

    for (let k = 0; k < kms.length - 1; k += 1) {
      const startKm = kms[k];
      const endKm = kms[k + 1];
      const span = endKm - startKm;
      if (span <= 0) continue;
      const dh = elevations[k + 1] - elevations[k];
      const grade = dh / (span * 1000);
      const rho = airDensity((elevations[k] + elevations[k + 1]) / 2);
      if (dh > 0) climb += dh;
      else descent -= dh;

      // Velocidad máxima sostenible en subida con la potencia disponible.
      const climbForce = massKg * G * (Math.max(0, grade) + crr);
      const climbKmh = grade > 0.005 ? (wheelPowerW / climbForce) * 3.6 : Infinity;

      let distance = 0;
      let seconds = 0;
      let v2d = 0;
      // Recorre los tramos de OSRM que caen dentro del intervalo.
      while (node < profile.segKm.length && profile.cumKm[node] < endKm - 1e-9) {
        const segStart = profile.cumKm[node];
        const segEnd = profile.cumKm[node + 1];
        const overlap = Math.min(segEnd, endKm) - Math.max(segStart, startKm);
        if (overlap > 0) {
          const kmh = Math.min(profile.segKmh[node], speedCap, climbKmh);
          const meters = overlap * 1000;
          const ms = kmh / 3.6;
          distance += meters;
          seconds += meters / ms;
          v2d += ms * ms * meters;
        }
        if (segEnd <= endKm + 1e-9) node += 1;
        else break;
      }
      if (distance === 0) continue;

      const rolling = crr * massKg * G * distance * TRANSIENT_FACTOR;
      const aero = 0.5 * rho * truck.cda * v2d * TRANSIENT_FACTOR;
      const lift = massKg * G * dh;
      const wheelJ = rolling + aero + lift;
      const tractionL = wheelJ > 0 ? (wheelJ / 3.6e6) * bsfc / (DIESEL_KG_PER_L * 1000) : 0;
      const idleL = IDLE_L_PER_H * (seconds / 3600);
      const intervalL = Math.max(tractionL, idleL);

      liters += intervalL;
      hours += seconds / 3600;
      intervals.push({
        startKm,
        endKm,
        elevation: elevations[k],
        grade,
        liters: intervalL,
        hours: seconds / 3600,
        rolling,
        aero,
        lift,
      });
    }

    const energy = intervals.reduce(
      (sum, item) => {
        sum.rolling += item.rolling;
        sum.aero += item.aero;
        sum.lift += Math.max(0, item.lift);
        return sum;
      },
      { rolling: 0, aero: 0, lift: 0 }
    );

    return {
      km: profile.totalKm,
      hours,
      liters,
      litersPer100: (liters / profile.totalKm) * 100,
      climb,
      descent,
      energy,
      bsfc,
      intervals,
    };
  }

  /**
   * Costo del viaje ida (cargado) + vuelta (vacío o con carga).
   * opts: { dieselPrice, tolls, otherPerKm, waitHours, freightPerTon, returnFreightPerTon, loadT, returnLoadT }
   */
  function tripCost(outbound, back, opts) {
    const price = opts.dieselPrice;
    const waitL = IDLE_L_PER_H * (opts.waitHours || 0);
    const liters = outbound.liters + back.liters + waitL;
    const diesel = liters * price;
    const km = outbound.km + back.km;
    const other = (opts.otherPerKm || 0) * km;
    const tolls = opts.tolls || 0;
    const total = diesel + other + tolls;
    const income =
      (opts.freightPerTon || 0) * (opts.loadT || 0) +
      (opts.returnFreightPerTon || 0) * (opts.returnLoadT || 0);
    const emptyReturnDiesel = back.empty ? back.liters * price : 0;
    return {
      liters,
      diesel,
      other,
      tolls,
      total,
      perTon: opts.loadT > 0 ? total / opts.loadT : null,
      perKm: total / km,
      income,
      margin: income > 0 ? income - total : null,
      breakEvenPerTon: opts.loadT > 0 ? (total - (opts.returnFreightPerTon || 0) * (opts.returnLoadT || 0)) / opts.loadT : null,
      emptyReturnDiesel,
      hours: outbound.hours + back.hours + (opts.waitHours || 0),
    };
  }

  /** Grados-hora sobre la temperatura ideal (exposición al calor) y máximo en ruta. */
  function heatExposure(temps, hours, maxC) {
    let degreeHours = 0;
    let peak = -Infinity;
    temps.forEach((temp, index) => {
      peak = Math.max(peak, temp);
      if (maxC != null && temp > maxC) degreeHours += (temp - maxC) * (hours[index] || 0);
    });
    return { degreeHours, peak };
  }

  return {
    SOURCES,
    G,
    DIESEL_PRICE_BS,
    DIESEL_KG_PER_L,
    IDLE_L_PER_H,
    TRUCK_SPEED_LIMIT_KMH,
    CRR_DEFAULT,
    VEHICLES,
    PRODUCTS,
    PLACES,
    bsfcFromEfficiency,
    decodePolyline,
    haversineKm,
    buildProfile,
    pointAtKm,
    sampleKms,
    smoothElevations,
    airDensity,
    TRANSIENT_FACTOR,
    simulate,
    tripCost,
    heatExposure,
  };
});
