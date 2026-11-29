#!/usr/bin/env node
/**
 * Servidor mínimo de NorteSC (sin dependencias, Node 18+).
 *
 *  - Sirve el sitio estático desde la raíz del repositorio (con ETag/304 y gzip).
 *  - POST /api/incidentes/sync  body {s: cursor, r: [filas]}  →  {c: cursor, r: [filas nuevas]}
 *  - POST /api/incidentes/sms   body texto "NSC1 ..." (para conectar una pasarela SMS)
 *
 * Los reportes se guardan en server/incidentes.jsonl y se conservan 72 h.
 *
 * Uso:  node server/server.js        (puerto 8080, o PORT=3000 node server/server.js)
 */
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const core = require("../js/incidentes/core.js");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT) || 8080;
const DB_FILE = path.join(__dirname, "incidentes.jsonl");
const KEEP_MINUTES = 72 * 60;
const MAX_BODY = 32 * 1024;
const RATE = { windowMs: 10 * 60e3, maxRows: 60 };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8",
};

// --- almacenamiento ----------------------------------------------------------

let seq = 0;
let entries = []; // {seq, row}
const ids = new Set();
const nowMinute = () => Math.floor(Date.now() / 60000);

function load() {
  if (!fs.existsSync(DB_FILE)) return;
  for (const line of fs.readFileSync(DB_FILE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const [entrySeq, row] = JSON.parse(line);
      if (!Number.isInteger(entrySeq) || !core.validRow(row) || ids.has(row[0])) continue;
      seq = Math.max(seq, entrySeq);
      entries.push({ seq: entrySeq, row });
      ids.add(row[0]);
    } catch (_) {
      // Línea dañada: se ignora.
    }
  }
  compact();
}

function compact() {
  const limit = nowMinute() - KEEP_MINUTES;
  entries = entries.filter((entry) => entry.row[4] >= limit);
  ids.clear();
  for (const entry of entries) ids.add(entry.row[0]);
  const text = entries.map((entry) => JSON.stringify([entry.seq, entry.row])).join("\n");
  fs.writeFileSync(DB_FILE, text ? `${text}\n` : "");
}

/** Devuelve "ok", "dup", "invalid" o "stale". */
function addRow(row) {
  if (!core.validRow(row)) return "invalid";
  if (ids.has(row[0])) return "dup";
  const now = nowMinute();
  if (row[4] > now + 10 || row[4] < now - KEEP_MINUTES) return "stale";
  seq += 1;
  entries.push({ seq, row });
  ids.add(row[0]);
  fs.appendFileSync(DB_FILE, `${JSON.stringify([seq, row])}\n`);
  return "ok";
}

// --- utilidades HTTP -----------------------------------------------------------

const rateBuckets = new Map();
function allowRows(ip, count) {
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE.windowMs) {
    bucket = { start: now, rows: 0 };
    rateBuckets.set(ip, bucket);
  }
  if (bucket.rows + count > RATE.maxRows) return false;
  bucket.rows += count;
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("too-large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(req, res, status, body, type, headers) {
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  const out = { "Content-Type": type, ...(headers || {}) };
  const compressible = /^(text\/|application\/json|image\/svg)/.test(type);
  if (compressible && payload.length > 256 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
    payload = zlib.gzipSync(payload);
    out["Content-Encoding"] = "gzip";
    out.Vary = "Accept-Encoding";
  }
  out["Content-Length"] = payload.length;
  res.writeHead(status, out);
  res.end(req.method === "HEAD" ? undefined : payload);
}

const sendJson = (req, res, status, data) =>
  send(req, res, status, JSON.stringify(data), "application/json; charset=utf-8", {
    "Cache-Control": "no-store",
  });

// --- API -------------------------------------------------------------------------

async function handleSync(req, res) {
  let data;
  try {
    data = JSON.parse(await readBody(req));
  } catch (_) {
    return sendJson(req, res, 400, { error: "JSON inválido" });
  }
  const incoming = Array.isArray(data && data.r) ? data.r.slice(0, 200) : [];
  if (incoming.length && !allowRows(req.socket.remoteAddress, incoming.length)) {
    return sendJson(req, res, 429, { error: "Demasiados reportes, espera unos minutos" });
  }
  const sentIds = new Set();
  for (const row of incoming) {
    addRow(row);
    if (Array.isArray(row)) sentIds.add(row[0]);
  }
  let since = Number.isInteger(data.s) && data.s >= 0 ? data.s : 0;
  if (since > seq) since = 0; // el servidor se reinició con otra base
  const fresh = entries
    .filter((entry) => entry.seq > since && !sentIds.has(entry.row[0]))
    .map((entry) => entry.row);
  return sendJson(req, res, 200, { c: seq, r: fresh });
}

async function handleSms(req, res) {
  let text;
  try {
    text = await readBody(req);
  } catch (_) {
    return send(req, res, 413, "ERROR muy largo", "text/plain; charset=utf-8");
  }
  const row = core.fromSms(text);
  if (!row) return send(req, res, 400, "ERROR formato", "text/plain; charset=utf-8");
  if (!allowRows(req.socket.remoteAddress, 1)) {
    return send(req, res, 429, "ERROR limite", "text/plain; charset=utf-8");
  }
  const result = addRow(row);
  const ok = result === "ok" || result === "dup";
  return send(req, res, ok ? 200 : 400, ok ? "OK" : `ERROR ${result}`, "text/plain; charset=utf-8");
}

// --- pedidos de demo (empresas interesadas) ----------------------------------------
const CONTACTOS_FILE = path.join(__dirname, "contactos.jsonl");
const contactBuckets = new Map();
const texto = (value, max) => (typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");

async function handleContacto(req, res) {
  const ip = req.socket.remoteAddress;
  const now = Date.now();
  const bucket = contactBuckets.get(ip) || { start: now, n: 0 };
  if (now - bucket.start > RATE.windowMs) {
    bucket.start = now;
    bucket.n = 0;
  }
  if (bucket.n >= 5) return sendJson(req, res, 429, { error: "Demasiados pedidos, espera unos minutos." });

  let data;
  try {
    data = JSON.parse(await readBody(req));
  } catch (_) {
    return sendJson(req, res, 400, { error: "Datos inválidos." });
  }
  const pedido = {
    nombre: texto(data.nombre, 80),
    empresa: texto(data.empresa, 100),
    telefono: texto(data.telefono, 30),
    camiones: Number.isInteger(Number(data.camiones)) ? Math.min(5000, Math.max(0, Number(data.camiones))) : 0,
    rutas: texto(data.rutas, 200),
  };
  if (!pedido.nombre || !pedido.empresa || !/\d{6,}/.test(pedido.telefono.replace(/\D/g, "")) || pedido.camiones < 1) {
    return sendJson(req, res, 400, { error: "Completa nombre, empresa, un teléfono válido y la cantidad de camiones." });
  }
  bucket.n += 1;
  contactBuckets.set(ip, bucket);
  fs.appendFileSync(CONTACTOS_FILE, `${JSON.stringify({ ...pedido, recibido: new Date().toISOString() })}\n`);
  console.log(`Nuevo pedido de demo: ${pedido.empresa} (${pedido.camiones} camiones)`);
  return sendJson(req, res, 200, { ok: true });
}

// --- archivos estáticos ----------------------------------------------------------

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    return send(req, res, 400, "Ruta inválida", "text/plain; charset=utf-8");
  }
  const segments = decoded.split("/").filter(Boolean);
  if (
    decoded.includes("\0") ||
    segments.some((segment) => segment.startsWith(".")) ||
    segments[0] === "server"
  ) {
    return send(req, res, 404, "No encontrado", "text/plain; charset=utf-8");
  }
  let filePath = path.join(ROOT, ...segments);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    return send(req, res, 404, "No encontrado", "text/plain; charset=utf-8");
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      if (!pathname.endsWith("/")) {
        res.writeHead(301, { Location: `${pathname}/` });
        return res.end();
      }
      filePath = path.join(filePath, "index.html");
      stat = fs.statSync(filePath);
    }
  } catch (_) {
    return send(req, res, 404, "No encontrado", "text/plain; charset=utf-8");
  }
  const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
  const headers = { ETag: etag, "Cache-Control": "no-cache" };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
  return send(req, res, 200, fs.readFileSync(filePath), type, headers);
}

// --- arranque ----------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/api/incidentes/sync" && req.method === "POST") return await handleSync(req, res);
    if (pathname === "/api/incidentes/sms" && req.method === "POST") return await handleSms(req, res);
    if (pathname === "/api/contacto" && req.method === "POST") return await handleContacto(req, res);
    if (pathname.startsWith("/api/")) return sendJson(req, res, 404, { error: "No existe" });
    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(req, res, 405, "Método no permitido", "text/plain; charset=utf-8");
    }
    return serveStatic(req, res, pathname);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(req, res, 500, "Error interno", "text/plain; charset=utf-8");
  }
});

load();
setInterval(compact, 3600e3).unref();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NorteSC en http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) {
        console.log(`  Desde otros teléfonos en la misma red: http://${net.address}:${PORT}`);
      }
    }
  }
});
