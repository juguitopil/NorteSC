/**
 * NASA LHASA 2 – parte común del panel de derrumbes.
 * La usan la consulta rápida (sin mapa, para poca señal) y el mapa completo,
 * así ambos clasifican el riesgo con las mismas bandas.
 */
(function () {
  "use strict";

  const HAZARD = {
    yesterday: "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Yesterday/ImageServer",
    today: "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Today/ImageServer",
    tomorrow: "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Tomorrow/ImageServer",
  };

  const EXPOSURE = "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Exposure/FeatureServer/0";

  /** Umbral de comparación global de Stanley et al. (2021), no es una alerta oficial. */
  const GLOBAL_HIGH_THRESHOLD = 0.12;

  const BANDS = [
    { id: "muy-baja", label: "Muy baja", max: 0.01, color: "#8fd0c6", ink: "#1a1716" },
    { id: "baja", label: "Baja", max: 0.04, color: "#2a9d8f", ink: "#1a1716" },
    { id: "moderada", label: "Moderada", max: 0.08, color: "#e9c46a", ink: "#1a1716" },
    { id: "elevada", label: "Elevada", max: GLOBAL_HIGH_THRESHOLD, color: "#e06a2c", ink: "#1a1716" },
    { id: "alta", label: "Alta", max: Infinity, color: "#6e1210", ink: "#f6ecde" },
  ];

  /** NASA LHASA no calcula probabilidad en zonas llanas: responde "NoData". */
  const NO_DATA_LABEL = "Sin dato NASA (zona llana)";

  function parseProbability(value) {
    if (value === "" || value == null) return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= -9998) return null;
    return number;
  }

  function bandFor(probability) {
    if (probability == null) return null;
    return BANDS.find((band) => probability < band.max) || BANDS[BANDS.length - 1];
  }

  function formatPercent(probability) {
    if (probability == null) return "—";
    return `${(probability * 100).toFixed(2)} %`;
  }

  async function nasaJson(url, signal) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`NASA respondió ${response.status}`);
    const data = await response.json();
    if (data.error) throw new Error(data.error.message || "Error de NASA LHASA");
    return data;
  }

  function identifyUrl(day, lat, lon) {
    const params = new URLSearchParams({
      geometry: `${lon},${lat}`,
      geometryType: "esriGeometryPoint",
      returnGeometry: "false",
      returnCatalogItems: "false",
      f: "json",
    });
    return `${HAZARD[day]}/identify?${params}`;
  }

  /** Probabilidad en un punto para un día (≈ 1 KB de respuesta). */
  async function identify(day, lat, lon, signal) {
    const data = await nasaJson(identifyUrl(day, lat, lon), signal);
    return { day, lat, lon, probability: parseProbability(data.value) };
  }

  window.NorteLHASA = {
    HAZARD,
    EXPOSURE,
    GLOBAL_HIGH_THRESHOLD,
    BANDS,
    NO_DATA_LABEL,
    parseProbability,
    bandFor,
    formatPercent,
    nasaJson,
    identifyUrl,
    identify,
  };
})();
