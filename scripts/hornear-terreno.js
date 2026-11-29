#!/usr/bin/env node
/**
 * Genera data/ruta7-terreno.json para la portada 3D:
 *  - Malla de elevación real del corredor Comarapa – Santa Cruz, leída de los
 *    Terrain Tiles de Mapzen en AWS Open Data (formato Terrarium, fuente SRTM).
 *  - Trazado real de la carretera (OSRM / OpenStreetMap), simplificado, con su altura.
 *  - Poblados con su km sobre la ruta.
 * Se ejecuta una sola vez (necesita internet, Node 18+): node scripts/hornear-terreno.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const M = require("../js/trayectorias/model.js");

const BOX = { west: -64.75, east: -63.0, south: -18.55, north: -17.55 };
const COLS = 120;
const ROWS = 70;
const ZOOM = 10; // ≈ 150 m por píxel en esta latitud
const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const OUT = path.join(__dirname, "..", "data", "ruta7-terreno.json");
const UA = { headers: { "User-Agent": "NorteSC-hackathon-terreno" } };

// --- PNG mínimo (8 bits, RGB o RGBA, sin entrelazado) ------------------------------------
function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      const colorType = body[9];
      if (depth !== 8 || body[12] !== 0) throw new Error("PNG no soportado");
      channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
      if (!channels) throw new Error(`Tipo de color PNG ${colorType} no soportado`);
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let value = src[i];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = value & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

// --- Muestreo de los tiles Terrarium ------------------------------------------------------
const tiles = new Map();
const tileCoord = (lat, lon, z) => {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y };
};

/** Descarga todos los tiles que cubren la caja (con un tile de margen). */
async function loadTiles(box) {
  const nw = tileCoord(box.north, box.west, ZOOM);
  const se = tileCoord(box.south, box.east, ZOOM);
  const needed = [];
  for (let x = Math.floor(nw.x) - 1; x <= Math.floor(se.x) + 1; x += 1) {
    for (let y = Math.floor(nw.y) - 1; y <= Math.floor(se.y) + 1; y += 1) needed.push(`${x},${y}`);
  }
  for (const key of needed) {
    if (tiles.has(key)) continue;
    const [x, y] = key.split(",").map(Number);
    const response = await fetch(TILE_URL(ZOOM, x, y), UA);
    if (!response.ok) throw new Error(`Tile ${key}: ${response.status}`);
    tiles.set(key, decodePng(Buffer.from(await response.arrayBuffer())));
    process.stdout.write(`\r  tiles ${tiles.size}`);
  }
  process.stdout.write("\n");
}

function pixelHeight(px, py) {
  const tx = Math.floor(px / 256);
  const ty = Math.floor(py / 256);
  const tile = tiles.get(`${tx},${ty}`);
  if (!tile) throw new Error(`Falta tile ${tx},${ty}`);
  const ix = Math.min(255, Math.max(0, Math.floor(px - tx * 256)));
  const iy = Math.min(255, Math.max(0, Math.floor(py - ty * 256)));
  const i = (iy * tile.width + ix) * tile.channels;
  const p = tile.pixels;
  return p[i] * 256 + p[i + 1] + p[i + 2] / 256 - 32768; // codificación Terrarium
}

/** Altura bilineal en metros. */
function heightAt(lat, lon) {
  const { x, y } = tileCoord(lat, lon, ZOOM);
  const px = x * 256 - 0.5;
  const py = y * 256 - 0.5;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const h00 = pixelHeight(x0, y0);
  const h10 = pixelHeight(x0 + 1, y0);
  const h01 = pixelHeight(x0, y0 + 1);
  const h11 = pixelHeight(x0 + 1, y0 + 1);
  return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}

/** Douglas–Peucker sobre lat/lon (tolerancia en grados). */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0;
    let index = -1;
    const [ay, ax] = points[a];
    const [by, bx] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i += 1) {
      const d = Math.abs(dy * points[i][1] - dx * points[i][0] + bx * ay - by * ax) / len;
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (max > tolerance) {
      keep[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

(async () => {
  const P = Object.fromEntries(M.PLACES.map((p) => [p.id, p]));

  console.log("1) Tiles de relieve (Terrain Tiles, AWS Open Data)");
  await loadTiles(BOX);

  console.log("2) Carretera Comarapa → Santa Cruz (OSRM)");
  const routeUrl = `https://router.project-osrm.org/route/v1/driving/${P.comarapa.lon},${P.comarapa.lat};${P.scz.lon},${P.scz.lat}?overview=full&geometries=polyline`;
  const route = (await (await fetch(routeUrl, UA)).json()).routes[0];
  const full = M.decodePolyline(route.geometry);
  const line = simplify(full, 0.0012);
  console.log(`  ${full.length} puntos → ${line.length} simplificados, ${(route.distance / 1000).toFixed(1)} km`);
  const lineElev = M.smoothElevations(line.map(([lat, lon]) => heightAt(lat, lon)));
  const cum = [0];
  for (let i = 1; i < line.length; i += 1) {
    cum.push(cum[i - 1] + M.haversineKm(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]));
  }
  const scale = route.distance / 1000 / cum[cum.length - 1];

  console.log("3) Poblados sobre la ruta");
  const townIds = ["comarapa", "mairana", "samaipata", "scz"];
  const extra = [
    { name: "Los Negros", lat: -18.057, lon: -64.117 },
    { name: "Bermejo", lat: -18.153, lon: -63.628 },
    { name: "La Angostura", lat: -18.165, lon: -63.462 },
    { name: "El Torno", lat: -17.989, lon: -63.386 },
  ];
  const towns = [...townIds.map((id) => P[id]), ...extra].map((town) => {
    let best = { d: Infinity, i: 0 };
    line.forEach(([lat, lon], i) => {
      const d = M.haversineKm(lat, lon, town.lat, town.lon);
      if (d < best.d) best = { d, i };
    });
    return {
      name: town.name === "Santa Cruz de la Sierra" ? "Santa Cruz" : town.name,
      km: Math.round(cum[best.i] * scale),
      elev: Math.round(lineElev[best.i]),
    };
  });
  towns.sort((a, b) => a.km - b.km);
  console.log(towns.map((t) => `  km ${t.km} ${t.name} ${t.elev} m`).join("\n"));

  console.log(`4) Malla de relieve ${COLS}×${ROWS}`);
  const heights = [];
  for (let r = 0; r < ROWS; r += 1) {
    const lat = BOX.north - ((BOX.north - BOX.south) * r) / (ROWS - 1);
    for (let c = 0; c < COLS; c += 1) {
      heights.push(Math.round(heightAt(lat, BOX.west + ((BOX.east - BOX.west) * c) / (COLS - 1))));
    }
  }

  const data = {
    source: "Terrain Tiles de Mapzen en AWS Open Data (SRTM) · OpenStreetMap (OSRM)",
    generated: new Date().toISOString().slice(0, 10),
    box: BOX,
    cols: COLS,
    rows: ROWS,
    heights,
    route: {
      km: Math.round(route.distance / 100) / 10,
      points: line.map(([lat, lon], i) => [
        Math.round(lat * 1e4) / 1e4,
        Math.round(lon * 1e4) / 1e4,
        Math.round(lineElev[i]),
        Math.round(cum[i] * scale * 10) / 10,
      ]),
    },
    towns,
  };
  fs.writeFileSync(OUT, JSON.stringify(data));
  console.log(`Listo: ${path.relative(process.cwd(), OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(1)} KB)`);
  console.log(`Altura mín ${Math.min(...heights)} m · máx ${Math.max(...heights)} m`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
