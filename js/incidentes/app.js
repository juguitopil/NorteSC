/**
 * Panel de Reportes de Incidentes en el tramo del transportista.
 * Reporte en 2 toques: qué hay en la vía → ¿se puede pasar? (envía al tocar).
 * Sin mapas ni librerías: el tramo se dibuja como una línea SVG liviana.
 */
(function () {
  "use strict";
  const core = window.NorteIncidentes;
  const store = window.NorteIncidentesStore;

  /**
   * Tramos principales de Santa Cruz. Coordenadas aproximadas de cada poblado.
   * Los km se miden en línea recta entre poblados, así que son aproximados.
   */
  const ROUTES = [
    {
      id: "ruta7",
      name: "Santa Cruz – Samaipata – Comarapa",
      points: [
        { name: "Santa Cruz", lat: -17.7833, lon: -63.1821 },
        { name: "La Guardia", lat: -17.897, lon: -63.327 },
        { name: "El Torno", lat: -17.989, lon: -63.386 },
        { name: "La Angostura", lat: -18.165, lon: -63.462 },
        { name: "Bermejo", lat: -18.153, lon: -63.628 },
        { name: "Samaipata", lat: -18.1797, lon: -63.8756 },
        { name: "Mairana", lat: -18.1193, lon: -63.9573 },
        { name: "Los Negros", lat: -18.057, lon: -64.117 },
        { name: "Comarapa", lat: -17.9136, lon: -64.5303 },
      ],
    },
    {
      id: "norte",
      name: "Santa Cruz – Montero – Yapacaní",
      points: [
        { name: "Santa Cruz", lat: -17.7833, lon: -63.1821 },
        { name: "Warnes", lat: -17.51, lon: -63.165 },
        { name: "Montero", lat: -17.338, lon: -63.25 },
        { name: "Portachuelo", lat: -17.352, lon: -63.395 },
        { name: "Buena Vista", lat: -17.458, lon: -63.659 },
        { name: "Yapacaní", lat: -17.4, lon: -63.833 },
      ],
    },
    {
      id: "ruta4",
      name: "Santa Cruz – Pailón – San José",
      points: [
        { name: "Santa Cruz", lat: -17.7833, lon: -63.1821 },
        { name: "Cotoca", lat: -17.754, lon: -62.997 },
        { name: "Pailón", lat: -17.659, lon: -62.72 },
        { name: "Pozo del Tigre", lat: -17.548, lon: -61.952 },
        { name: "San José", lat: -17.846, lon: -60.74 },
      ],
    },
  ];

  const LHASA_URL =
    "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/LHASA_Hazard_Today/ImageServer/identify";
  const LHASA_TTL = 3 * 3600e3;
  const LHASA_FAIL_TTL = 30 * 60e3;
  const ON_ROUTE_KM = 3;
  const icons = window.NorteIconos;
  const red = window.NorteRed;
  /** Tamaño del SVG del tramo (debe coincidir con el viewBox en index.html). */
  const STRIP_W = 480;
  const STRIP_PAD = 30;
  /** Textos cortos para el botón de "¿se puede pasar?". */
  const SEV_BUTTON = { 1: "Se pasa", 2: "Paso lento", 3: "Cerrado" };

  const q = (selector) => document.querySelector(selector);
  const ui = {
    net: q("[data-net]"),
    route: q("[data-route]"),
    reverse: q("[data-reverse]"),
    strip: q("[data-strip]"),
    loc: q("[data-loc]"),
    gps: q("[data-gps]"),
    stepTitle: q("[data-step-title]"),
    types: q("[data-types]"),
    step2: q("[data-step2]"),
    sev: q("[data-sev]"),
    note: q("[data-note]"),
    noteToggle: q("[data-note-toggle]"),
    cancel: q("[data-cancel]"),
    feedback: q("[data-feedback]"),
    sms: q("[data-sms]"),
    smsCode: q("[data-sms-code]"),
    smsCopy: q("[data-sms-copy]"),
    smsLink: q("[data-sms-link]"),
    list: q("[data-list]"),
    count: q("[data-count]"),
    empty: q("[data-empty]"),
    outside: q("[data-outside]"),
    nasa: q("[data-nasa]"),
    auto: q("[data-auto]"),
    syncBtn: q("[data-sync]"),
    demo: q("[data-demo]"),
    demoClear: q("[data-demo-clear]"),
    bytes: q("[data-bytes]"),
  };

  const prefs = store.prefs.get();
  const state = {
    routeId: ROUTES.some((route) => route.id === prefs.routeId) ? prefs.routeId : ROUTES[0].id,
    reversed: Boolean(prefs.reversed),
    type: null,
    position: null,
    gpsBusy: false,
    gpsFailed: false,
  };
  ui.nasa.checked = prefs.nasa !== false;
  ui.auto.checked = prefs.auto !== false;

  function savePrefs() {
    store.prefs.set({
      routeId: state.routeId,
      reversed: state.reversed,
      nasa: ui.nasa.checked,
      auto: ui.auto.checked,
    });
  }

  // --- utilidades -----------------------------------------------------------

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child != null && child !== false) node.append(child);
    }
    return node;
  }

  function escapeXml(text) {
    return String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  }

  function ago(minute) {
    const minutes = Math.max(0, Math.floor(Date.now() / 60000) - minute);
    if (minutes < 1) return "recién";
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `hace ${hours} h`;
    return `hace ${Math.floor(hours / 24)} d`;
  }

  function formatKb(value) {
    return `${(value / 1024).toFixed(1)} KB`;
  }

  let feedbackTimer = 0;
  function feedback(message, isError) {
    ui.feedback.textContent = message;
    ui.feedback.classList.toggle("is-error", Boolean(isError));
    clearTimeout(feedbackTimer);
    if (!isError) {
      feedbackTimer = setTimeout(() => {
        ui.feedback.textContent = "";
      }, 6000);
    }
  }

  function currentLine() {
    const route = ROUTES.find((item) => item.id === state.routeId);
    const points = state.reversed ? [...route.points].reverse() : route.points;
    return { route, line: core.buildLine(points) };
  }

  // --- NASA LHASA (solo derrumbes, con caché) --------------------------------

  const lhasaInflight = new Set();
  const lhasaKey = (lat, lon) => `${lat.toFixed(2)},${lon.toFixed(2)}`;

  function lhasaFresh(key) {
    const hit = store.lhasa.get(key);
    if (!hit) return false;
    return Date.now() - hit.t < (hit.v == null ? LHASA_FAIL_TTL : LHASA_TTL);
  }

  function lhasaAt(lat, lon) {
    if (!ui.nasa.checked) return null;
    const key = lhasaKey(lat, lon);
    return lhasaFresh(key) ? store.lhasa.get(key).v : null;
  }

  function fetchLhasa(clusters) {
    // Con señal débil no se consulta NASA: lo importante son los reportes de choferes.
    if (!ui.nasa.checked || red.estado().liviano && red.estado().nivel !== "media" || !location.protocol.startsWith("http")) {
      return;
    }
    const keys = [
      ...new Set(
        clusters.filter((cluster) => cluster.type === "D").map((c) => lhasaKey(c.lat, c.lon))
      ),
    ].filter((key) => !lhasaFresh(key) && !lhasaInflight.has(key));

    for (const key of keys.slice(0, 3)) {
      lhasaInflight.add(key);
      const [lat, lon] = key.split(",").map(Number);
      const params = new URLSearchParams({
        geometry: `${lon},${lat}`,
        geometryType: "esriGeometryPoint",
        returnGeometry: "false",
        returnCatalogItems: "false",
        f: "json",
      });
      (async () => {
        let value = null;
        try {
          const response = await fetch(`${LHASA_URL}?${params}`, {
            signal: store.timeoutSignal(10000),
          });
          const text = await response.text();
          store.countBytes(params.toString().length, text.length);
          const data = JSON.parse(text);
          const number = Number(data.value);
          if (response.ok && data.value !== "" && Number.isFinite(number) && number > -9998) {
            value = number;
          }
        } catch (_) {
          // Sin respuesta: se reintenta en 30 min.
        }
        store.lhasa.set(key, { v: value, t: Date.now() });
        lhasaInflight.delete(key);
        render();
      })();
    }
  }

  // --- reporte en 2 toques -------------------------------------------------------

  function buildForm() {
    for (const code of core.TYPE_ORDER) {
      const type = core.TYPES[code];
      ui.types.append(
        h(
          "button",
          {
            type: "button",
            class: "type-btn",
            "data-type": code,
            onclick: () => chooseType(code),
          },
          icons.el(type.icon),
          type.label
        )
      );
    }
    for (const level of [1, 2, 3]) {
      ui.sev.append(
        h("button", {
          type: "button",
          class: `sev-btn sev-${level}`,
          "data-sev": level,
          text: SEV_BUTTON[level],
          onclick: () => send(level),
        })
      );
    }
  }

  function chooseType(code) {
    state.type = code;
    renderForm();
  }

  function resetForm() {
    state.type = null;
    ui.note.value = "";
    ui.note.hidden = true;
    ui.noteToggle.hidden = false;
    renderForm();
  }

  function renderForm() {
    const choosing = !state.type;
    ui.types.hidden = !choosing;
    ui.step2.hidden = choosing;
    if (choosing) {
      ui.stepTitle.textContent = "¿Qué hay en la vía?";
    } else {
      const type = core.TYPES[state.type];
      if (state.position) {
        ui.stepTitle.replaceChildren(icons.el(type.icon), ` ${type.label}: ¿se puede pasar?`);
      } else {
        ui.stepTitle.textContent = "Primero toca tu posición en la línea ↑";
      }
    }
    for (const button of ui.sev.children) button.disabled = !state.position;
  }

  function locate() {
    if (!navigator.geolocation) {
      state.gpsFailed = true;
      render();
      return;
    }
    state.gpsBusy = true;
    state.gpsFailed = false;
    render();
    // El GPS funciona sin datos móviles: solo usa satélites.
    navigator.geolocation.getCurrentPosition(
      (position) => {
        state.gpsBusy = false;
        state.position = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          source: "gps",
        };
        render();
      },
      () => {
        state.gpsBusy = false;
        state.gpsFailed = true;
        render();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 120000 }
    );
  }

  function send(severity) {
    if (!state.type || !state.position) return;
    let row;
    try {
      row = store.add({
        type: state.type,
        lat: state.position.lat,
        lon: state.position.lon,
        severity,
        vote: 1,
        note: ui.note.value,
      });
    } catch (error) {
      return feedback(error.message, true);
    }
    resetForm();
    afterSave(row, "✓ Reporte guardado");
  }

  function vote(cluster, value) {
    let row;
    try {
      row = store.add({
        type: cluster.type,
        lat: cluster.lat,
        lon: cluster.lon,
        severity: cluster.severity,
        vote: value,
        note: "",
      });
    } catch (error) {
      return feedback(error.message, true);
    }
    afterSave(row, value > 0 ? "✓ Gracias por confirmar" : "✓ Marcado como despejado");
  }

  function afterSave(row, message) {
    feedback(message);
    ui.sms.hidden = true;
    store.sync().then((result) => {
      if (result.mode === "online") {
        feedback(`${message} y enviado`);
      } else if (result.mode !== "local") {
        feedback(`${message}. Se enviará al tener señal.`);
        showSms(row);
      }
    });
  }

  function showSms(row) {
    const code = core.toSms(row);
    const number = (window.NORTE_SMS_NUMBER || "").trim();
    ui.sms.hidden = false;
    ui.smsCode.textContent = code;
    ui.smsLink.hidden = !number;
    if (number) ui.smsLink.href = `sms:${number}?body=${encodeURIComponent(code)}`;
  }

  // --- render ---------------------------------------------------------------

  function renderStrip(line, clusters, myKm) {
    const W = STRIP_W;
    const PAD = STRIP_PAD;
    const Y = 44;
    const x = (km) => PAD + (km / line.total) * (W - 2 * PAD);
    let svg = `<line x1="${PAD}" y1="${Y}" x2="${W - PAD}" y2="${Y}" class="strip-road"/>`;
    // Etiquetas en dos filas; si una choca con otra se omite (los extremos siempre se ven).
    const CHAR_W = 7.6;
    const lastIndex = line.points.length - 1;
    const labels = line.points.map((point, index) => {
      const px = x(line.cum[index]);
      const width = point.name.length * CHAR_W;
      const anchor = index === 0 ? "start" : index === lastIndex ? "end" : "middle";
      const tx = index === 0 ? PAD - 6 : index === lastIndex ? W - PAD + 6 : px;
      const left = anchor === "start" ? tx : anchor === "end" ? tx - width : tx - width / 2;
      return { point, index, px, tx, anchor, left, right: left + width };
    });
    const order = [labels[0], labels[lastIndex], ...labels.slice(1, lastIndex)];
    const placed = new Map();
    const taken = [[], []];
    for (const label of order) {
      const row = [0, 1].find((r) =>
        taken[r].every((box) => label.right + 6 < box.left || label.left - 6 > box.right)
      );
      if (row == null) continue;
      taken[row].push(label);
      placed.set(label.index, row);
    }
    for (const label of labels) {
      svg += `<line x1="${label.px.toFixed(1)}" y1="${Y - 6}" x2="${label.px.toFixed(1)}" y2="${Y + 6}" class="strip-tick"/>`;
      if (!placed.has(label.index)) continue;
      const ty = placed.get(label.index) === 0 ? Y + 26 : Y + 46;
      svg += `<text x="${Number(label.tx).toFixed(1)}" y="${ty}" text-anchor="${label.anchor}" class="strip-town">${escapeXml(label.point.name)}</text>`;
    }
    for (const cluster of clusters) {
      const type = core.TYPES[cluster.type];
      svg += `<circle cx="${x(cluster.km).toFixed(1)}" cy="${Y}" r="9" class="dot lvl-${cluster.level}"><title>${escapeXml(
        `${type.label} · ${cluster.levelLabel}`
      )}</title></circle>`;
    }
    if (myKm != null) {
      const px = x(myKm);
      svg += `<path d="M${(px - 7).toFixed(1)},${Y - 24} L${(px + 7).toFixed(1)},${Y - 24} L${px.toFixed(1)},${Y - 11} Z" class="me"/>`;
      svg += `<text x="${px.toFixed(1)}" y="${Y - 28}" text-anchor="middle" class="me-label">Tú</text>`;
    }
    ui.strip.innerHTML = svg;
  }

  /** "12 km adelante", "aquí", "4 km atrás" o "km 78" si no sabemos dónde está el chofer. */
  function whereText(cluster, myKm) {
    if (myKm == null) return `km ${Math.round(cluster.km)}`;
    const delta = cluster.km - myKm;
    if (Math.abs(delta) <= 0.5) return "aquí";
    const km = Math.max(1, Math.round(Math.abs(delta)));
    return delta > 0 ? `${km} km adelante` : `${km} km atrás`;
  }

  function incidentItem(cluster, myKm) {
    const type = core.TYPES[cluster.type];
    const myVote = cluster.votes[store.device];
    const behind = myKm != null && cluster.km < myKm - 0.5;
    let people = `${cluster.confirms} ${cluster.confirms === 1 ? "chofer" : "choferes"}`;
    if (cluster.denials) people += `, ${cluster.denials} dice${cluster.denials === 1 ? "" : "n"} que no`;

    return h(
      "li",
      { class: `inc lvl-${cluster.level}${behind ? " is-behind" : ""}` },
      h("div", { class: "inc-icon" }, icons.el(type.icon)),
      h(
        "div",
        { class: "inc-body" },
        h(
          "div",
          { class: "inc-title" },
          h("strong", { text: type.label }),
          h("span", { class: "inc-where", text: whereText(cluster, myKm) }),
          h("span", {
            class: "lvl-pill",
            title: `${Math.round(cluster.probability * 100)} % de probabilidad`,
            text: cluster.levelLabel,
          })
        ),
        h(
          "div",
          { class: "inc-meta" },
          h("span", { class: `sev-text sev-${cluster.severity}`, text: core.SEVERITY[cluster.severity] }),
          ` · ${people} · ${ago(cluster.lastMinute)}`
        ),
        cluster.note ? h("p", { class: "inc-note", text: cluster.note }) : null,
        myVote
          ? h("p", { class: "voted", text: myVote > 0 ? "✓ Confirmaste" : "✓ Dijiste que ya no está" })
          : h(
              "div",
              { class: "inc-actions" },
              h("button", {
                type: "button",
                class: "btn small",
                text: "Sigue ahí",
                onclick: () => vote(cluster, 1),
              }),
              h("button", {
                type: "button",
                class: "btn small",
                text: "Ya no está",
                onclick: () => vote(cluster, -1),
              })
            )
      )
    );
  }

  function renderLocation(projection) {
    const offRoute = projection && projection.offKm > ON_ROUTE_KM;
    let text;
    if (state.position) {
      text = offRoute
        ? `Estás a ${Math.round(projection.offKm)} km de este tramo`
        : state.position.source === "gps"
          ? "Ubicación lista"
          : "Posición marcada";
    } else if (state.gpsBusy) {
      text = "Buscando GPS…";
    } else {
      text = "Sin GPS: toca tu posición en la línea";
    }
    ui.loc.replaceChildren(icons.el("ubicacion"), ` ${text}`);
    ui.loc.classList.toggle("is-warning", !state.position && !state.gpsBusy);
    ui.gps.hidden = state.gpsBusy || (state.position && state.position.source === "gps");
  }

  /** Indicador: calidad de señal (red.js) + estado de la sincronización. */
  function renderNet() {
    const status = store.lastSync();
    const pending = store.pending();
    const nivel = red.estado().nivel;
    let extra = "";
    if (!store.apiAvailable) extra = "solo este equipo";
    else if (status.mode === "error" && nivel !== "sin") extra = "servidor sin respuesta";
    if (pending) extra += `${extra ? " · " : ""}${pending} por enviar`;
    red.pintar(ui.net, extra);
    const tone = nivel === "sin" || status.mode === "error" ? "off" : nivel === "buena" ? "on" : "local";
    ui.net.className = `net ${tone}`;
  }

  /** Cada cuánto sincronizar según la señal (con señal débil se ahorran datos). */
  function syncInterval() {
    const nivel = red.estado().nivel;
    return { buena: 3 * 60e3, media: 5 * 60e3, lenta: 10 * 60e3 }[nivel] || null;
  }

  function render() {
    const { line } = currentLine();
    const clusters = core
      .clusterReports(store.all(), Date.now(), { lhasaAt })
      .filter((cluster) => cluster.probability >= core.VISIBLE_MIN)
      .map((cluster) => Object.assign(cluster, core.projectOnLine(line, cluster.lat, cluster.lon)));
    const onRoute = clusters.filter((cluster) => cluster.offKm <= ON_ROUTE_KM);
    const outside = clusters.length - onRoute.length;

    const projection = state.position
      ? core.projectOnLine(line, state.position.lat, state.position.lon)
      : null;
    const myKm = projection && projection.offKm <= ON_ROUTE_KM ? projection.km : null;

    // Primero lo que viene adelante (más cerca primero); lo que quedó atrás va al final.
    const ahead = (cluster) => myKm == null || cluster.km >= myKm - 0.5;
    onRoute.sort((a, b) => Number(ahead(b)) - Number(ahead(a)) || a.km - b.km);

    renderStrip(line, onRoute, myKm);
    ui.list.replaceChildren(...onRoute.map((cluster) => incidentItem(cluster, myKm)));
    ui.count.textContent = onRoute.length ? String(onRoute.length) : "";
    ui.empty.hidden = onRoute.length > 0;
    ui.outside.textContent = outside ? `${outside} incidente(s) activo(s) en otros tramos.` : "";
    renderLocation(projection);
    renderNet();
    renderForm();
    const used = store.bytes();
    ui.bytes.textContent = `Datos usados: ↑ ${formatKb(used.up)} · ↓ ${formatKb(used.down)}`;
    ui.demoClear.hidden = !store.hasDemo();
    fetchLhasa(onRoute);
  }

  // --- eventos --------------------------------------------------------------

  function init() {
    for (const route of ROUTES) {
      ui.route.append(h("option", { value: route.id, text: route.name }));
    }
    ui.route.value = state.routeId;
    buildForm();

    ui.route.addEventListener("change", () => {
      state.routeId = ui.route.value;
      savePrefs();
      render();
    });
    ui.reverse.addEventListener("click", () => {
      state.reversed = !state.reversed;
      savePrefs();
      render();
    });
    ui.strip.addEventListener("click", (event) => {
      const { line } = currentLine();
      const rect = ui.strip.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * STRIP_W;
      const km = ((x - STRIP_PAD) / (STRIP_W - 2 * STRIP_PAD)) * line.total;
      state.position = { ...core.pointAtKm(line, km), source: "manual" };
      render();
    });
    ui.gps.addEventListener("click", locate);
    ui.cancel.addEventListener("click", resetForm);
    ui.noteToggle.addEventListener("click", () => {
      ui.note.hidden = false;
      ui.noteToggle.hidden = true;
      ui.note.focus();
    });
    ui.smsCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(ui.smsCode.textContent);
        ui.smsCopy.textContent = "Copiado ✓";
      } catch (_) {
        const range = document.createRange();
        range.selectNodeContents(ui.smsCode);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        ui.smsCopy.textContent = "Selecciónalo y copia";
      }
      setTimeout(() => {
        ui.smsCopy.textContent = "Copiar";
      }, 2000);
    });
    ui.nasa.addEventListener("change", () => {
      savePrefs();
      render();
    });
    ui.auto.addEventListener("change", savePrefs);
    ui.syncBtn.addEventListener("click", () => {
      ui.net.textContent = "Sincronizando…";
      store.sync();
    });
    ui.demo.addEventListener("click", () => {
      store.simulate(currentLine().line);
      feedback("Se agregaron reportes simulados (solo en este equipo).");
    });
    ui.demoClear.addEventListener("click", () => {
      store.clearSimulation();
    });

    store.onChange(render);
    window.addEventListener("online", () => store.sync());
    window.addEventListener("offline", renderNet);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - store.lastSync().at > 60000) {
        store.sync();
      }
    });
    // Revisa cada minuto si toca sincronizar, según la señal actual.
    setInterval(() => {
      const every = syncInterval();
      if (!ui.auto.checked || !every || document.visibilityState !== "visible") return;
      if (Date.now() - store.lastSync().at >= every) store.sync();
    }, 60000);
    red.alCambiar((estado) => {
      renderNet();
      if (estado.enLinea && store.pending()) store.sync();
    });
    // Refresca edades y niveles (decaen con el tiempo) sin usar datos.
    setInterval(render, 60000);

    render();
    locate();
    red.medir("../../css/incidentes.css").then(() => store.sync());
    red.registrarSW("../../sw.js");
  }

  init();
})();
