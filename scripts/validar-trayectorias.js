#!/usr/bin/env node
/**
 * Valida el modelo de consumo contra mediciones publicadas.
 *   node scripts/validar-trayectorias.js
 * Necesita internet (OSRM + Open-Meteo). Node 18+.
 */
"use strict";
const M = require("../js/trayectorias/model.js");

async function json(url) {
  const response = await fetch(url, { headers: { "User-Agent": "NorteSC-hackathon-validacion" } });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
}

async function routeProfile(from, to) {
  const url = `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=polyline&annotations=distance,duration`;
  const data = await json(url);
  const route = data.routes[0];
  const coords = M.decodePolyline(route.geometry);
  const ann = route.legs[0].annotation;
  const profile = M.buildProfile(coords, ann.distance, ann.duration);
  const kms = M.sampleKms(profile.totalKm, 300);
  const points = kms.map((km) => M.pointAtKm(profile, km));
  const elevations = [];
  for (let index = 0; index < points.length; index += 100) {
    const chunk = points.slice(index, index + 100);
    const lat = chunk.map((p) => p[0].toFixed(5)).join(",");
    const lon = chunk.map((p) => p[1].toFixed(5)).join(",");
    const elev = await json(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`);
    elevations.push(...elev.elevation);
  }
  return { profile, kms, elevations: M.smoothElevations(elevations), osrmHours: route.duration / 3600 };
}

function truck(id, massT) {
  const v = M.VEHICLES[id];
  return { massT, cda: v.cda, powerKw: v.powerKw, efficiency: v.efficiency };
}

function flatProfile(km, kmh) {
  const coords = [];
  for (let i = 0; i <= km; i += 1) coords.push([-17.8, -63 + i / 106]);
  const distances = coords.slice(1).map(() => 1000);
  const durations = distances.map((m) => m / (kmh / 3.6));
  const profile = M.buildProfile(coords, distances, durations);
  const kms = M.sampleKms(profile.totalKm, 50);
  return { profile, kms, elevations: kms.map(() => 400) };
}

function line(label, result, reference) {
  console.log(
    `${label.padEnd(46)} ${result.litersPer100.toFixed(1).padStart(5)} L/100km  ` +
      `${result.km.toFixed(0).padStart(4)} km  ${result.hours.toFixed(2)} h  ` +
      `subida ${result.climb.toFixed(0)} m   ref: ${reference}`
  );
}

(async () => {
  const P = Object.fromEntries(M.PLACES.map((p) => [p.id, p]));

  console.log("\n1) Calibración en plano (80 km/h, 100 km)");
  const flat = flatProfile(100, 80);
  const icctMass = 7.365 + 7.5 + 19.3; // tracto ICCT + semirremolque + carga de referencia VECTO
  const t = { ...truck("T3S3", icctMass), efficiency: 3600 / (227 * 43) }; // BSFC medido ICCT 227 g/kWh
  line("Tráiler 34 t, BSFC ICCT, plano", M.simulate(flat.profile, flat.kms, flat.elevations, t), "ICCT 32,6 L/100 km en ciclo Long Haul (con pendientes)");

  console.log("\n2) Rutas reales de Santa Cruz vs consumo real medido (UPME, Colombia)");
  const valles = await routeProfile(P.scz, P.comarapa);
  line("C3 lleno 25 t · Santa Cruz → Comarapa", M.simulate(valles.profile, valles.kms, valles.elevations, truck("C3", 25)), "UPME C3 real 37,6–46,3");
  const back = await routeProfile(P.comarapa, P.scz);
  line("C3 vacío 9 t · Comarapa → Santa Cruz", M.simulate(back.profile, back.kms, back.elevations, truck("C3", 9)), "debe ser bastante menor que la ida");

  const norte = await routeProfile(P.scz, P.yapacani);
  line("C2 lleno 18 t · Santa Cruz → Yapacaní (llano)", M.simulate(norte.profile, norte.kms, norte.elevations, truck("C2", 18)), "UPME C2G real 24,8–39,8");
  line("Tráiler 45 t · Santa Cruz → Yapacaní (llano)", M.simulate(norte.profile, norte.kms, norte.elevations, truck("T3S3", 45)), "UPME 3SX real 41–67 (mediana flota ≈ 46,6)");
  console.log(`\nOSRM auto Santa Cruz → Comarapa: ${valles.osrmHours.toFixed(2)} h (sin límite de camión ni potencia)`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
