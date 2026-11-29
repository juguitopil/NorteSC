/**
 * Función: probabilidad de deslizamiento (NASA LHASA 2).
 *
 * Consulta el nowcast p_landslide (~1 km) y la exposición por provincia.
 * No reentrena el modelo: la probabilidad la calcula NASA con lluvia GPM,
 * humedad SMAP y factores del terreno. Este módulo la lee, la clasifica
 * y la resume para un punto o para la vista del mapa.
 */
(function () {
  const {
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
  } = window.NorteLHASA;

  const DAYS = [
    { id: "yesterday", label: "Ayer" },
    { id: "today", label: "Hoy" },
    { id: "tomorrow", label: "Mañana" },
  ];

  function summarize(samples, threshold) {
    const values = samples
      .map((sample) => sample.probability)
      .filter((probability) => probability != null);
    if (!values.length) {
      return { count: 0, max: null, above: 0, hottest: null };
    }
    let max = values[0];
    let hottest = samples.find((sample) => sample.probability != null) || null;
    let above = 0;
    for (const sample of samples) {
      if (sample.probability == null) continue;
      if (sample.probability >= threshold) above += 1;
      if (sample.probability > max) {
        max = sample.probability;
        hottest = sample;
      }
    }
    return { count: values.length, max, above, hottest };
  }

  function formatSignedPoints(delta) {
    if (delta == null) return "—";
    const points = delta * 100;
    const sign = points > 0 ? "+" : "";
    return `${sign}${points.toFixed(2)} pts`;
  }

  function formatNumber(value, digits) {
    if (value == null || value === "") return "—";
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return new Intl.NumberFormat("es-BO", {
      maximumFractionDigits: digits,
    }).format(number);
  }

  function sampleCountForZoom(zoom) {
    if (zoom >= 12) return 400;
    if (zoom >= 10) return 320;
    if (zoom >= 8) return 260;
    return 220;
  }

  function samplesUrl(day, bounds, sampleCount) {
    const geometry = JSON.stringify({
      xmin: bounds.getWest(),
      ymin: bounds.getSouth(),
      xmax: bounds.getEast(),
      ymax: bounds.getNorth(),
      spatialReference: { wkid: 4326 },
    });
    const params = new URLSearchParams({
      geometry,
      geometryType: "esriGeometryEnvelope",
      sampleCount: String(sampleCount),
      interpolation: "RSP_NearestNeighbor",
      f: "json",
    });
    return `${HAZARD[day]}/getSamples?${params}`;
  }

  function exposureUrl(lat, lon) {
    const params = new URLSearchParams({
      geometry: `${lon},${lat}`,
      geometryType: "esriGeometryPoint",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields:
        "name_0,name_2,l_haz,m_haz,h_haz,l_haz_pp,m_haz_pp,h_haz_pp,l_haz_rd,m_haz_rd,h_haz_rd",
      returnGeometry: "false",
      f: "json",
    });
    return `${EXPOSURE}/query?${params}`;
  }

  async function sampleView(day, bounds, sampleCount, signal) {
    const data = await nasaJson(samplesUrl(day, bounds, sampleCount), signal);
    return (data.samples || []).map((sample) => ({
      lat: sample.location.y,
      lon: sample.location.x,
      probability: parseProbability(sample.value),
    }));
  }

  async function exposureAt(lat, lon, signal) {
    const data = await nasaJson(exposureUrl(lat, lon), signal);
    const feature = data.features && data.features[0];
    if (!feature) return null;
    return feature.attributes;
  }

  function gridPitch(values) {
    const sorted = [...new Set(values.map((value) => Number(value.toFixed(4))))].sort((a, b) => a - b);
    const steps = [];
    for (let index = 1; index < sorted.length; index += 1) {
      const step = sorted[index] - sorted[index - 1];
      if (step > 1e-4) steps.push(step);
    }
    if (!steps.length) return 0.08;
    steps.sort((a, b) => a - b);
    return steps[Math.floor(steps.length / 2)];
  }

  function ringContains(ring, lon, lat) {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const xi = ring[index][0];
      const yi = ring[index][1];
      const xj = ring[previous][0];
      const yj = ring[previous][1];
      const crosses = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (crosses) inside = !inside;
    }
    return inside;
  }

  function featureCovers(feature, lon, lat) {
    if (!feature) return true;
    const polygons =
      feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    return polygons.some((rings) => {
      if (!ringContains(rings[0], lon, lat)) return false;
      return !rings.slice(1).some((hole) => ringContains(hole, lon, lat));
    });
  }

  function traceFeature(ctx, feature, map) {
    const polygons =
      feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    for (const rings of polygons) {
      for (const ring of rings) {
        ring.forEach((pair, index) => {
          const point = map.latLngToContainerPoint([pair[1], pair[0]]);
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.closePath();
      }
    }
  }

  const HeatCanvas = L.Layer.extend({
    onAdd(map) {
      this._map = map;
      this._tiles = [];
      this._clip = null;
      this._canvas = L.DomUtil.create("canvas", "joined-heat leaflet-zoom-hide");
      this._canvas.style.pointerEvents = "none";
      map.getPane("overlayPane").appendChild(this._canvas);
      this._tooltip = L.tooltip({ className: "map-tooltip", sticky: true, opacity: 1 });
      this._frame = 0;
      map.on("zoom zoomend moveend resize viewreset", this._schedule, this);
      map.on("mousemove", this._hover, this);
      this._schedule();
    },

    onRemove(map) {
      cancelAnimationFrame(this._frame);
      map.off("zoom zoomend moveend resize viewreset", this._schedule, this);
      map.off("mousemove", this._hover, this);
      map.closeTooltip(this._tooltip);
      this._canvas.remove();
    },

    setTiles(tiles) {
      this._tiles = tiles;
      this._schedule();
    },

    setClip(features) {
      this._clip = features || [];
      this._schedule();
    },

    _schedule() {
      cancelAnimationFrame(this._frame);
      this._frame = requestAnimationFrame(() => this._draw());
    },

    /** Rayado gris para las celdas donde NASA no tiene dato. */
    _hatch(ctx) {
      if (!this._pattern) {
        const tile = document.createElement("canvas");
        tile.width = 8;
        tile.height = 8;
        const paint = tile.getContext("2d");
        paint.fillStyle = "rgba(160, 160, 165, 0.16)";
        paint.fillRect(0, 0, 8, 8);
        paint.strokeStyle = "rgba(160, 160, 165, 0.5)";
        paint.lineWidth = 1;
        paint.beginPath();
        paint.moveTo(0, 8);
        paint.lineTo(8, 0);
        paint.stroke();
        this._pattern = ctx.createPattern(tile, "repeat");
      }
      return this._pattern;
    },

    _draw() {
      const map = this._map;
      if (!map || !this._canvas) return;
      const size = map.getSize();
      const ratio = window.devicePixelRatio || 1;
      this._canvas.width = Math.max(1, size.x) * ratio;
      this._canvas.height = Math.max(1, size.y) * ratio;
      this._canvas.style.width = `${size.x}px`;
      this._canvas.style.height = `${size.y}px`;
      L.DomUtil.setPosition(this._canvas, map.containerPointToLayerPoint([0, 0]));
      const ctx = this._canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);
      ctx.save();
      for (const tile of this._tiles) {
        const nw = map.latLngToContainerPoint([tile.north, tile.west]);
        const se = map.latLngToContainerPoint([tile.south, tile.east]);
        const x = Math.min(nw.x, se.x);
        const y = Math.min(nw.y, se.y);
        const width = Math.abs(se.x - nw.x);
        const height = Math.abs(se.y - nw.y);
        if (x > size.x || y > size.y || x + width < 0 || y + height < 0 || width < 2 || height < 2) continue;
        if (tile.noData) {
          ctx.fillStyle = this._hatch(ctx);
          ctx.fillRect(x, y, width, height);
          continue;
        }
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = tile.color;
        ctx.fillRect(x, y, width, height);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = tile.hot ? "#f5b700" : "rgba(26, 23, 22, 0.9)";
        ctx.lineWidth = tile.hot ? 2 : 1;
        ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
        if (width >= 36 && height >= 20) {
          ctx.fillStyle = tile.ink;
          ctx.font = `${Math.max(10, Math.min(13, Math.floor(height * 0.42)))}px "IBM Plex Mono", Consolas, monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(formatPercent(tile.probability), x + width / 2, y + height / 2);
        }
      }
      ctx.restore();
    },

    _hover(event) {
      const { lat, lng } = event.latlng;
      if (this._clip && this._clip.length && !this._clip.some((feature) => featureCovers(feature, lng, lat))) {
        this._map.closeTooltip(this._tooltip);
        return;
      }
      const covers = (item) => lat >= item.south && lat <= item.north && lng >= item.west && lng <= item.east;
      const tile =
        this._tiles.find((item) => !item.noData && covers(item)) || this._tiles.find(covers);
      if (!tile) {
        this._map.closeTooltip(this._tooltip);
        return;
      }
      const node = document.createElement("div");
      const value = document.createElement("strong");
      value.textContent = tile.noData ? NO_DATA_LABEL : formatPercent(tile.probability);
      node.append(value);
      this._tooltip.setLatLng(event.latlng).setContent(node).addTo(this._map);
    },
  });

  const landslide = {
    GLOBAL_HIGH_THRESHOLD,
    BANDS,
    bandFor,
    parseProbability,
    summarize,
    identify,
    sampleView,
    exposureAt,
  };

  function mount({ map, root }) {
    root.innerHTML = `
      <div class="landslide">
        <div class="day-switch" role="group" aria-label="Día">
          ${DAYS.map(
            (day) =>
              `<button type="button" class="day-btn" data-day="${day.id}">${day.label}</button>`
          ).join("")}
        </div>

        <label class="threshold">
          <span class="threshold-label">
            Alerta
            <strong data-field="threshold-label">4 %</strong>
          </span>
          <input data-field="threshold" type="range" min="0" max="20" step="0.5" value="4" title="A partir de este porcentaje la celda se marca y entra en el conteo de alerta" />
        </label>

        <section class="reading" aria-live="polite">
          <p class="reading-place" data-field="place">Clic en el mapa</p>
          <p class="reading-value" data-field="probability">—</p>
          <p class="reading-band" data-field="band">—</p>
          <dl class="day-compare">
            <div><dt>Ayer</dt><dd data-field="yesterday">—</dd></div>
            <div><dt>Hoy</dt><dd data-field="today">—</dd></div>
            <div><dt>Mañana</dt><dd data-field="tomorrow">—</dd></div>
          </dl>
          <p class="delta" data-field="delta"></p>
        </section>

        <div class="chips" data-field="exposure" hidden>
          <span><b data-field="district">—</b></span>
          <span>Gente <b data-field="people">—</b></span>
          <span>Ruta <b data-field="roads">—</b></span>
        </div>

        <section class="summary">
          <div class="stat-row">
            <div><b data-field="max">—</b><span>máx</span></div>
            <div><b data-field="above">—</b><span>alerta</span></div>
            <div><b data-field="count">—</b><span>celdas</span></div>
          </div>
          <div class="band-chart" data-field="chart"></div>
          <button type="button" data-field="focus-hot" hidden>Máxima</button>
        </section>

        <div class="places" data-field="places"></div>
        <ul class="key-list" data-field="key"></ul>

        <label class="check">
          <input data-field="auto" type="checkbox" checked title="Vuelve a pedir las celdas de NASA al mover o acercar el mapa" />
          Al mover
        </label>
        <p class="status" data-field="status"></p>
        <p class="sources-line">
          <a href="https://landslides.nasa.gov/" target="_blank" rel="noreferrer">NASA LHASA</a>
          · GeoBolivia
        </p>
      </div>
    `;

    const fields = Object.fromEntries(
      [...root.querySelectorAll("[data-field]")].map((node) => [node.dataset.field, node])
    );
    const dayButtons = [...root.querySelectorAll(".day-btn")];
    const placesHost = root.querySelector("[data-field='places']");

    const marker = L.layerGroup().addTo(map);
    const heat = new HeatCanvas();
    heat.addTo(map);

    const keyList = root.querySelector("[data-field='key']");
    const chart = root.querySelector("[data-field='chart']");
    for (const band of BANDS) {
      const item = document.createElement("li");
      const swatch = document.createElement("i");
      swatch.className = "key-frame";
      swatch.style.background = band.color;
      item.append(swatch, document.createTextNode(band.label));
      keyList.append(item);

      const row = document.createElement("div");
      row.className = "band-row";
      const name = document.createElement("span");
      name.textContent = band.label;
      const track = document.createElement("div");
      track.className = "band-track";
      const fill = document.createElement("div");
      fill.className = "band-fill";
      fill.dataset.field = `bar-${band.id}`;
      fill.style.background = band.color;
      track.append(fill);
      const count = document.createElement("b");
      count.dataset.field = `n-${band.id}`;
      count.textContent = "0";
      row.append(name, track, count);
      chart.append(row);
    }
    {
      const item = document.createElement("li");
      const swatch = document.createElement("i");
      swatch.className = "key-frame key-nodata";
      item.append(swatch, document.createTextNode("Sin dato (llano)"));
      item.title = "NASA LHASA no calcula probabilidad de deslizamiento en zonas llanas";
      keyList.append(item);

      const row = document.createElement("div");
      row.className = "band-row is-nodata";
      const name = document.createElement("span");
      name.textContent = "Sin dato";
      const track = document.createElement("div");
      track.className = "band-track";
      const fill = document.createElement("div");
      fill.className = "band-fill key-nodata";
      fill.dataset.field = "bar-nodata";
      track.append(fill);
      const count = document.createElement("b");
      count.dataset.field = "n-nodata";
      count.textContent = "0";
      row.append(name, track, count);
      chart.append(row);
    }
    for (const node of root.querySelectorAll("[data-field]")) {
      fields[node.dataset.field] = node;
    }

    const state = {
      day: "today",
      threshold: 0.04,
      samples: [],
      summary: summarize([], 0.04),
      reading: null,
      departments: [],
      auto: true,
      viewToken: 0,
      pointToken: 0,
      viewController: null,
    };

    map.getContainer().classList.add("is-crosshair");

    async function sampleBolivia(day, signal) {
      const bounds = boliviaViewBounds();
      if (map.getZoom() >= 8) {
        return sampleView(day, bounds, sampleCountForZoom(map.getZoom()), signal);
      }
      const west = bounds.getWest();
      const east = bounds.getEast();
      const south = bounds.getSouth();
      const north = bounds.getNorth();
      const midLon = (west + east) / 2;
      const midLat = (south + north) / 2;
      const boxes = [
        L.latLngBounds([south, west], [midLat, midLon]),
        L.latLngBounds([south, midLon], [midLat, east]),
        L.latLngBounds([midLat, west], [north, midLon]),
        L.latLngBounds([midLat, midLon], [north, east]),
      ];
      const groups = await Promise.all(
        boxes.map((box) => sampleView(day, box, 400, signal))
      );
      const seen = new Set();
      const merged = [];
      for (const group of groups) {
        for (const sample of group) {
          const key = `${sample.lat.toFixed(3)},${sample.lon.toFixed(3)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(sample);
        }
      }
      return merged;
    }

    function boliviaViewBounds() {
      const view = map.getBounds();
      if (!state.departments.length) return view;
      const country = L.geoJSON(state.departments).getBounds();
      const south = Math.max(view.getSouth(), country.getSouth());
      const north = Math.min(view.getNorth(), country.getNorth());
      const west = Math.max(view.getWest(), country.getWest());
      const east = Math.min(view.getEast(), country.getEast());
      if (south >= north || west >= east) return view;
      return L.latLngBounds([south, west], [north, east]);
    }

    function insideBolivia(lon, lat) {
      if (!state.departments.length) return true;
      return state.departments.some((feature) => featureCovers(feature, lon, lat));
    }

    function departmentName(lon, lat) {
      const feature = state.departments.find((item) => featureCovers(item, lon, lat));
      return feature ? feature.properties.name : "";
    }

    function setStatus(message, isError) {
      fields.status.textContent = message;
      fields.status.classList.toggle("is-error", Boolean(isError));
    }

    function drawSamples() {
      // Todas las muestras dentro de Bolivia, también las que NASA marca "NoData".
      const inside = state.samples.filter((sample) => insideBolivia(sample.lon, sample.lat));
      let dlat = gridPitch(inside.map((sample) => sample.lat));
      let dlon = gridPitch(inside.map((sample) => sample.lon));
      if (inside.length) {
        const origin = map.latLngToContainerPoint([inside[0].lat, inside[0].lon]);
        const east = map.containerPointToLatLng([origin.x + 16, origin.y]);
        const south = map.containerPointToLatLng([origin.x, origin.y + 16]);
        dlon = Math.max(dlon, Math.abs(east.lng - inside[0].lon));
        dlat = Math.max(dlat, Math.abs(south.lat - inside[0].lat));
      }
      const tiles = inside.map((sample) => {
        const box = {
          south: sample.lat - dlat / 2,
          north: sample.lat + dlat / 2,
          west: sample.lon - dlon / 2,
          east: sample.lon + dlon / 2,
          lat: sample.lat,
          lon: sample.lon,
          probability: sample.probability,
        };
        if (sample.probability == null) return { ...box, noData: true };
        const band = bandFor(sample.probability);
        return {
          ...box,
          color: band.color,
          ink: band.ink,
          hot: sample.probability >= state.threshold,
        };
      });
      // Primero el fondo rayado, encima las celdas con dato.
      tiles.sort((a, b) => Number(Boolean(b.noData)) - Number(Boolean(a.noData)));
      heat.setTiles(tiles);
    }

    function paintSummary() {
      const { count, max, above } = state.summary;
      fields.count.textContent = String(count);
      fields.max.textContent = formatPercent(max);
      fields.above.textContent = String(above);
      const inside = state.samples.filter((sample) => insideBolivia(sample.lon, sample.lat));
      const located = inside.filter((sample) => sample.probability != null);
      const noData = inside.length - located.length;
      const counts = BANDS.map(
        (band) => located.filter((sample) => bandFor(sample.probability).id === band.id).length
      );
      const peak = Math.max(1, noData, ...counts);
      BANDS.forEach((band, index) => {
        fields[`n-${band.id}`].textContent = String(counts[index]);
        fields[`bar-${band.id}`].style.width = `${(counts[index] / peak) * 100}%`;
      });
      fields["n-nodata"].textContent = String(noData);
      fields["bar-nodata"].style.width = `${(noData / peak) * 100}%`;
      fields["focus-hot"].hidden = !state.summary.hottest;
    }

    function paintPoint(reading) {
      const active = reading[state.day];
      const band = bandFor(active);
      fields.place.textContent = reading.label;
      fields.probability.textContent = formatPercent(active);
      fields.band.textContent = band ? band.label : NO_DATA_LABEL;
      fields.band.style.color = "#efe3d3";
      fields.yesterday.textContent = formatPercent(reading.yesterday);
      fields.today.textContent = formatPercent(reading.today);
      fields.tomorrow.textContent = formatPercent(reading.tomorrow);
      const delta =
        reading.today != null && reading.yesterday != null
          ? reading.today - reading.yesterday
          : null;
      fields.delta.textContent = delta == null ? "" : formatSignedPoints(delta);

      marker.clearLayers();
      if (active != null) {
        L.circleMarker([reading.lat, reading.lon], {
          radius: 7,
          pane: "markerPane",
          color: "#f6ecde",
          weight: 3,
          fillColor: "#f5b700",
          fillOpacity: 1,
        }).addTo(marker);
      }
    }

    function paintExposure(attributes) {
      const people = ["l_haz_pp", "m_haz_pp", "h_haz_pp"].reduce(
        (sum, key) => sum + (Number(attributes?.[key]) || 0),
        0
      );
      const roads = ["l_haz_rd", "m_haz_rd", "h_haz_rd"].reduce(
        (sum, key) => sum + (Number(attributes?.[key]) || 0),
        0
      );
      const hasNumbers = attributes && (people > 0 || roads > 0);
      fields.exposure.hidden = !hasNumbers;
      if (!hasNumbers) return;
      fields.district.textContent = attributes.name_2 || "Provincia";
      fields.people.textContent = formatNumber(people, 0);
      fields.roads.textContent = formatNumber(roads, 1);
    }

    async function refreshView() {
      if (state.viewController) state.viewController.abort();
      const controller = new AbortController();
      state.viewController = controller;
      const token = ++state.viewToken;
      setStatus("…");
      try {
        const samples = await sampleBolivia(state.day, controller.signal);
        if (token !== state.viewToken) return;
        state.samples = samples;
        state.summary = summarize(samples, state.threshold);
        drawSamples();
        paintSummary();
        const inside = samples.filter((sample) => insideBolivia(sample.lon, sample.lat));
        const allEmpty = inside.length > 0 && inside.every((sample) => sample.probability == null);
        setStatus(allEmpty ? "Zona llana: NASA no calcula riesgo de derrumbe aquí" : "Listo");
      } catch (error) {
        if (error.name === "AbortError" || token !== state.viewToken) return;
        setStatus("Sin señal NASA", true);
      }
    }

    async function inspect(lat, lon, placeName) {
      const token = ++state.pointToken;
      const label = placeName || departmentName(lon, lat) || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      fields.place.textContent = label;
      fields.probability.textContent = "…";
      setStatus("…");

      const days = Promise.allSettled([
        identify("yesterday", lat, lon),
        identify("today", lat, lon),
        identify("tomorrow", lat, lon),
      ]).then((results) => {
        if (token !== state.pointToken) return;
        const probabilityOf = (result) =>
          result.status === "fulfilled" ? result.value.probability : null;
        state.reading = {
          lat,
          lon,
          label,
          yesterday: probabilityOf(results[0]),
          today: probabilityOf(results[1]),
          tomorrow: probabilityOf(results[2]),
        };
        paintPoint(state.reading);
        const failed = results.filter((result) => result.status === "rejected").length;
        setStatus(failed === 3 ? "Sin señal NASA" : "Listo", failed === 3);
      });

      const exposure = exposureAt(lat, lon, AbortSignal.timeout(12000))
        .then((attributes) => {
          if (token !== state.pointToken) return;
          paintExposure(attributes);
        })
        .catch(() => {
          if (token !== state.pointToken) return;
          paintExposure(null);
        });

      await Promise.allSettled([days, exposure]);
    }

    dayButtons.forEach((button) => {
      button.addEventListener("click", () => {
        state.day = button.dataset.day;
        dayButtons.forEach((item) => {
          item.classList.toggle("is-active", item === button);
        });
        if (state.reading) paintPoint(state.reading);
        refreshView();
      });
    });
    dayButtons.find((button) => button.dataset.day === "today").classList.add("is-active");

    fields.threshold.addEventListener("input", () => {
      state.threshold = Number(fields.threshold.value) / 100;
      fields["threshold-label"].textContent = `${Number(fields.threshold.value).toFixed(1)} %`;
      state.summary = summarize(state.samples, state.threshold);
      drawSamples();
      paintSummary();
    });

    fields.auto.addEventListener("change", () => {
      state.auto = fields.auto.checked;
      if (state.auto) refreshView();
    });

    fields["focus-hot"].addEventListener("click", () => {
      const hottest = state.summary.hottest;
      if (!hottest) return;
      map.setView([hottest.lat, hottest.lon], Math.max(map.getZoom(), 11));
      inspect(hottest.lat, hottest.lon, "Máxima");
    });

    let moveTimer = 0;
    map.on("moveend", () => {
      if (!state.auto) return;
      window.clearTimeout(moveTimer);
      moveTimer = window.setTimeout(refreshView, 450);
    });

    map.on("click", (event) => {
      inspect(event.latlng.lat, event.latlng.lng);
    });

    loadTerritory();
    refreshView();

    function loadTerritory() {
      fetch(`${window.NORTE_ASSET || ""}data/bolivia-admin.json`)
        .then((response) => {
          if (!response.ok) throw new Error("No se pudieron leer los límites.");
          return response.json();
        })
        .then((collection) => {
          const departments = (collection.features || [])
            .filter((feature) => feature.properties.level === "department")
            .sort((a, b) => a.properties.name.localeCompare(b.properties.name, "es"));
          if (!departments.length) return;
          state.departments = departments;
          if (!map.getPane("province-outline")) {
            const pane = map.createPane("province-outline");
            pane.style.zIndex = "450";
            pane.style.pointerEvents = "none";
          }
          const outline = { pane: "province-outline", interactive: false };
          const stroke = { fill: false, opacity: 1, lineCap: "round", lineJoin: "round" };
          L.geoJSON(departments, {
            ...outline,
            style: { ...stroke, color: "#1a1716", weight: 7 },
          }).addTo(map);
          L.geoJSON(departments, {
            ...outline,
            style: { ...stroke, color: "#f6ecde", weight: 3.75 },
          }).addTo(map);
          L.geoJSON(departments, {
            interactive: false,
            style: { stroke: false, fillOpacity: 0, opacity: 0 },
          })
            .eachLayer((layer) => {
              layer.bindTooltip(layer.feature.properties.name, {
                permanent: true,
                direction: "center",
                className: "place-label",
              });
            })
            .addTo(map);
          heat.setClip(departments);
          drawSamples();
          departments.forEach((feature) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "place-btn";
            button.textContent = feature.properties.name;
            button.addEventListener("click", () => {
              const bounds = L.geoJSON(feature).getBounds();
              map.fitBounds(bounds, { padding: [28, 28] });
              const center = bounds.getCenter();
              inspect(center.lat, center.lng, feature.properties.name);
            });
            placesHost.append(button);
          });
          map.fitBounds(L.geoJSON(departments).getBounds(), { padding: [16, 16], animate: false });
        })
        .catch(() => {
          setStatus("Sin límites", true);
        });
    }

    return {
      onShow() {
        map.invalidateSize();
      },
    };
  }

  window.NorteSC.landslide = landslide;
  window.NorteSC.register({
    id: "landslide",
    label: "Deslizamientos",
    mount,
  });
})();
