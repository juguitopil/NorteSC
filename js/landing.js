/**
 * Portada NorteSC: el scroll recorre la Ruta 7 real (Comarapa → Santa Cruz).
 * GSAP + ScrollTrigger + Lenis para el movimiento; la escena 3D vive en landing-3d.js
 * y lee window.NorteViaje.km en cada cuadro.
 */
(function () {
  "use strict";

  const root = document.documentElement;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const hasGsap = typeof window.gsap !== "undefined" && typeof window.ScrollTrigger !== "undefined";

  const viaje = (window.NorteViaje = {
    km: 0,
    totalKm: 241,
    sin3d: reduceMotion || saveData,
    datos: fetch("data/ruta7-terreno.json")
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
      })
      .catch(() => null),
  });

  /** Personajes en su punto real de la ruta; hablan cuando el camión pasa cerca. */
  viaje.personajes = [
    { id: "colla", km: 0, frase: "Aquí cargo la papa y la cebolla. ¡Cuida la carga!" },
    { id: "lucho", km: 68, frase: "Diésel a Bs 20,57: revisé los derrumbes antes de salir." },
    { id: "tito", km: 184, frase: "¡Lodo en la curva de La Angostura! Ya lo reporté." },
    { id: "camba", km: 241, frase: "¡Llegó fresquito al mercado, pariente!" },
  ];

  /** Insignia redonda con la cara del personaje (su mismo SVG, recortado) y su globo de diálogo. */
  viaje.crearPersonaje = (personaje) => {
    const el = document.createElement("div");
    el.className = "personaje-ruta";
    const cara = document.createElement("span");
    cara.className = "personaje-cara";
    const original = document.querySelector(`.credencial[data-character="${personaje.id}"] .cred-svg`);
    if (original) {
      const svg = original.cloneNode(true);
      svg.setAttribute("viewBox", "58 26 104 104");
      svg.removeAttribute("class");
      cara.append(svg);
    }
    const nombre = document.querySelector(`.credencial[data-character="${personaje.id}"] .cred-nombre`);
    const globo = document.createElement("span");
    globo.className = "personaje-globo";
    globo.innerHTML = "<b></b><span></span>";
    globo.firstChild.textContent = nombre ? nombre.textContent : "";
    globo.lastChild.textContent = personaje.frase;
    el.append(cara, globo);
    return el;
  };
  // En la portada (km 0) el título ocupa esa zona: Don Quispe habla apenas arranca el camión.
  const cercaDe = (personaje, km) => Math.abs(personaje.km - km) < 14 && km >= 2;
  viaje.cercaDe = cercaDe;

  const nf0 = new Intl.NumberFormat("es-BO", { maximumFractionDigits: 0 });
  const nf2 = new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // --- Scroll suave ---------------------------------------------------------------
  let lenis = null;
  if (hasGsap) gsap.registerPlugin(ScrollTrigger);
  if (hasGsap && !reduceMotion && typeof window.Lenis === "function") {
    lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.9 });
    lenis.on("scroll", ScrollTrigger.update);
    viaje.lenis = lenis;
    gsap.ticker.add((time) => lenis.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);
  }

  for (const link of document.querySelectorAll('a[href^="#"]')) {
    link.addEventListener("click", (event) => {
      const target = document.querySelector(link.getAttribute("href"));
      if (!target) return;
      event.preventDefault();
      if (lenis) lenis.scrollTo(target, { duration: 1.6 });
      else target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
      if (target.matches(".sala, .parada")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    });
  }

  // --- Km del recorrido según el scroll ---------------------------------------------------
  const ui = {
    km: document.querySelector("[data-km]"),
    alt: document.querySelector("[data-alt]"),
    lugar: document.querySelector("[data-lugar]"),
    avance: document.querySelector("[data-avance]"),
    perfil: document.querySelector("[data-perfil-plano]"),
  };
  const paradas = [document.querySelector(".parada-inicio"), ...document.querySelectorAll(".sala[data-km]")];
  const paradaKm = [0, ...[...document.querySelectorAll(".sala[data-km]")].map((s) => Number(s.dataset.km))];
  let marcas = [];
  let ruta = null;

  /** Posición de scroll en la que cada parada queda centrada en pantalla. */
  function medirParadas() {
    const vh = window.innerHeight;
    marcas = paradas.map((el, index) => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const center = index === 0 ? top : top + rect.height / 2 - vh / 2;
      return { y: Math.max(0, center), km: paradaKm[index] };
    });
  }

  function kmParaScroll(y) {
    if (!marcas.length) return 0;
    if (y <= marcas[0].y) return 0;
    for (let i = 1; i < marcas.length; i += 1) {
      if (y <= marcas[i].y) {
        const a = marcas[i - 1];
        const b = marcas[i];
        const t = (y - a.y) / Math.max(1, b.y - a.y);
        return a.km + (b.km - a.km) * t;
      }
    }
    return marcas[marcas.length - 1].km;
  }

  function alturaEn(km) {
    if (!ruta) return null;
    const pts = ruta.route.points;
    for (let i = 1; i < pts.length; i += 1) {
      if (pts[i][3] >= km) {
        const t = (km - pts[i - 1][3]) / Math.max(0.01, pts[i][3] - pts[i - 1][3]);
        return pts[i - 1][2] + (pts[i][2] - pts[i - 1][2]) * t;
      }
    }
    return pts[pts.length - 1][2];
  }

  function lugarEn(km) {
    if (!ruta) return "";
    let lugar = ruta.towns[0];
    for (const town of ruta.towns) if (town.km <= km + 1) lugar = town;
    const next = ruta.towns.find((town) => town.km > km + 1);
    return next && next.km - km < 12 ? `Llegando a ${next.name}` : lugar.name;
  }

  let ultimoKm = -1;
  function actualizar() {
    const km = kmParaScroll(window.scrollY);
    viaje.km = km;
    const redondo = Math.round(km);
    if (redondo !== ultimoKm) {
      ultimoKm = redondo;
      ui.km.textContent = String(redondo).padStart(3, "0");
      const alt = alturaEn(km);
      if (alt != null) ui.alt.textContent = nf0.format(alt);
      ui.lugar.textContent = lugarEn(km) || ui.lugar.textContent;
      if (perfilMarca) moverMarcaPerfil(km);
    }
    ui.avance.style.width = `${(km / viaje.totalKm) * 100}%`;
  }

  // --- Perfil plano (sin 3D: movimiento reducido, ahorro de datos o sin WebGL) ---------------------
  let perfilMarca = null;
  let perfilEscala = null;

  function dibujarPerfil() {
    if (!ruta || ui.perfil.childElementCount) return;
    const W = 1000;
    const H = 260;
    const pts = ruta.route.points;
    const total = pts[pts.length - 1][3];
    const alts = pts.map((p) => p[2]);
    const min = Math.min(...alts) - 100;
    const max = Math.max(...alts) + 150;
    const x = (km) => (km / total) * W;
    const y = (h) => H - ((h - min) / (max - min)) * H;
    perfilEscala = { x, y };
    const linea = pts.map((p) => `${x(p[3]).toFixed(1)},${y(p[2]).toFixed(1)}`).join(" ");
    let svg = `<svg viewBox="0 0 ${W} ${H + 40}" role="img" aria-label="Perfil de altura de la Ruta 7">`;
    svg += `<polygon points="0,${H} ${linea} ${W},${H}" fill="#a4442a" opacity="0.55"/>`;
    svg += `<polyline points="${linea}" fill="none" stroke="#f5b700" stroke-width="3"/>`;
    for (const town of ruta.towns) {
      svg += `<line x1="${x(town.km)}" x2="${x(town.km)}" y1="${y(town.elev)}" y2="${H}" stroke="#e9d3b4" stroke-opacity="0.35"/>`;
      svg += `<text x="${x(town.km)}" y="${H + 24}" fill="#e9d3b4" font-family="Overpass Mono, monospace" font-size="15" text-anchor="middle">${town.name}</text>`;
    }
    svg += `<circle data-marca r="9" fill="#f5b700" stroke="#1a1716" stroke-width="3" cx="0" cy="${y(alts[0])}"/>`;
    svg += "</svg>";
    ui.perfil.innerHTML = svg;
    ui.perfil.hidden = false;
    // Personajes sobre el perfil, en su km.
    perfilPersonajes = viaje.personajes.map((personaje) => {
      const el = viaje.crearPersonaje(personaje);
      el.style.left = `${(personaje.km / total) * 100}%`;
      el.style.top = `${(y(alturaEn(personaje.km)) / (H + 40)) * 100}%`;
      ui.perfil.append(el);
      return { personaje, el };
    });
    perfilMarca = ui.perfil.querySelector("[data-marca]");
    moverMarcaPerfil(viaje.km);
  }

  let perfilPersonajes = [];

  function moverMarcaPerfil(km) {
    if (!perfilMarca || !perfilEscala) return;
    for (const { personaje, el } of perfilPersonajes) el.classList.toggle("habla", cercaDe(personaje, km));
    const alt = alturaEn(km);
    perfilMarca.setAttribute("cx", perfilEscala.x(km).toFixed(1));
    if (alt != null) perfilMarca.setAttribute("cy", perfilEscala.y(alt).toFixed(1));
  }

  window.addEventListener("nsc:sin3d", () => {
    viaje.datos.then((data) => {
      ruta = data;
      if (ruta) dibujarPerfil();
    });
  });

  viaje.datos.then((data) => {
    ruta = data;
    if (data) viaje.totalKm = data.route.points[data.route.points.length - 1][3];
    if (viaje.sin3d) dibujarPerfil();
    ultimoKm = -1;
    actualizar();
  });

  medirParadas();
  actualizar();
  window.addEventListener("resize", () => {
    medirParadas();
    actualizar();
  });
  window.addEventListener("load", () => {
    medirParadas();
    actualizar();
  });
  if (lenis) lenis.on("scroll", actualizar);
  else window.addEventListener("scroll", actualizar, { passive: true });

  // --- Navegación activa ---------------------------------------------------------------
  const navLinks = [...document.querySelectorAll(".barra-nav a")];
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          for (const link of navLinks) {
            link.classList.toggle("activo", link.getAttribute("href") === `#${entry.target.id}`);
          }
        }
      },
      { rootMargin: "-45% 0px -45% 0px" }
    );
    document.querySelectorAll(".sala[id]").forEach((sala) => observer.observe(sala));
  }

  // Logo oscuro cuando el logo queda sobre una sección clara (se revisa en cada scroll).
  const seccionesClaras = [...document.querySelectorAll(".planes, .voces")];
  function revisarBarra() {
    const y = 40; // altura del logo
    const clara = seccionesClaras.some((section) => {
      const rect = section.getBoundingClientRect();
      return rect.top <= y && rect.bottom > y;
    });
    document.body.classList.toggle("barra-clara", clara);
  }
  if (lenis) lenis.on("scroll", revisarBarra);
  else window.addEventListener("scroll", revisarBarra, { passive: true });
  revisarBarra();

  // --- Letras de plantilla ------------------------------------------------------------------
  function partirLetras(el) {
    const texto = el.textContent.trim();
    el.setAttribute("aria-label", texto);
    el.textContent = "";
    texto.split(/\s+/).forEach((word, index, words) => {
      const palabra = document.createElement("span");
      palabra.className = "palabra";
      palabra.setAttribute("aria-hidden", "true");
      for (const char of word) {
        const letra = document.createElement("span");
        letra.className = "letra";
        letra.textContent = char;
        palabra.append(letra);
      }
      el.append(palabra);
      if (index < words.length - 1) el.append(" ");
    });
    return el.querySelectorAll(".letra");
  }

  if (hasGsap && !reduceMotion) {
    const hero = document.querySelector(".titulo-plantilla");
    const heroLetras = partirLetras(hero);
    gsap
      .timeline({ defaults: { ease: "power4.out" } })
      .from(".barra", { y: -30, opacity: 0, duration: 0.8 })
      .from(".ceja", { y: 14, opacity: 0, duration: 0.6 }, 0.15)
      .from(heroLetras, {
        yPercent: 120,
        rotateX: -90,
        opacity: 0,
        transformOrigin: "50% 100%",
        duration: 1.1,
        stagger: 0.028,
      }, 0.2)
      .from([".bajada", ".pista"], { y: 20, opacity: 0, duration: 0.8, stagger: 0.12 }, 0.75)
      .fromTo(".tablero", { xPercent: -50, x: 0, y: -16, opacity: 0 }, { xPercent: -50, y: 0, opacity: 1, duration: 0.8 }, 0.9);

    for (const sala of document.querySelectorAll(".sala")) {
      const titulo = sala.querySelector(".sala-titulo");
      const letras = partirLetras(titulo);
      const resto = [...sala.children].filter((child) => child !== titulo);
      gsap
        .timeline({ scrollTrigger: { trigger: sala, start: "top 70%", toggleActions: "play none none reverse" } })
        .from(resto[0], { clipPath: "inset(0 100% 0 0)", duration: 0.6, ease: "power3.inOut" })
        .from(letras, {
          yPercent: 100,
          rotateX: -80,
          opacity: 0,
          transformOrigin: "50% 100%",
          duration: 0.8,
          stagger: 0.012,
          ease: "power4.out",
        }, 0.15)
        .from(resto.slice(1), { y: 24, opacity: 0, duration: 0.7, stagger: 0.1, ease: "power3.out" }, 0.45);
    }

    // Visor del surtidor: los números corren como en la bomba.
    for (const numero of document.querySelectorAll("[data-cuenta]")) {
      const fin = Number(numero.dataset.cuenta);
      const contador = { v: 0 };
      gsap.to(contador, {
        v: fin,
        duration: 1.8,
        ease: "power2.out",
        scrollTrigger: { trigger: numero, start: "top 85%", once: true },
        onUpdate: () => {
          numero.textContent = nf2.format(contador.v);
        },
      });
    }
    gsap.from(".precios li", {
      y: 40,
      opacity: 0,
      duration: 0.8,
      stagger: 0.15,
      ease: "power3.out",
      scrollTrigger: { trigger: ".precios", start: "top 85%" },
    });
    gsap.from(".credencial", {
      y: -80,
      rotate: (i) => (i % 2 ? 8 : -8),
      opacity: 0,
      duration: 1.1,
      stagger: 0.12,
      ease: "elastic.out(1, 0.6)",
      scrollTrigger: { trigger: ".credenciales", start: "top 80%" },
    });
  }

  // --- Calculadora de ahorro ---------------------------------------------------------------------
  // Números del modelo de consumo (panel de trayectorias), camión 3 ejes, diésel a Bs 20,57:
  // volver vacío de Santa Cruz a Comarapa = 53 L = Bs 1.096.
  // Un viaje que no sale hacia un tramo cerrado = 6 h de ralentí evitadas × 2 L/h × Bs 20,57.
  const VUELTA_VACIA_BS = 1096;
  const CIERRE_EVITADO_BS = 6 * 2 * 20.57;
  const PLAN_FLOTA_BS = 99;
  const ahorro = {
    camiones: document.querySelector("[data-camiones]"),
    vueltas: document.querySelector("[data-vueltas]"),
    cierres: document.querySelector("[data-cierres]"),
    outCamiones: document.querySelector("[data-out-camiones]"),
    outVueltas: document.querySelector("[data-out-vueltas]"),
    outCierres: document.querySelector("[data-out-cierres]"),
    total: document.querySelector("[data-ahorro]"),
    plan: document.querySelector("[data-plan]"),
    veces: document.querySelector("[data-veces]"),
  };
  const nf1 = new Intl.NumberFormat("es-BO", { maximumFractionDigits: 1 });

  function calcularAhorro() {
    if (!ahorro.camiones) return;
    const camiones = Number(ahorro.camiones.value);
    const vueltas = Number(ahorro.vueltas.value);
    const cierres = Number(ahorro.cierres.value);
    const total = camiones * vueltas * VUELTA_VACIA_BS + cierres * CIERRE_EVITADO_BS;
    const plan = camiones * PLAN_FLOTA_BS;
    ahorro.outCamiones.textContent = String(camiones);
    ahorro.outVueltas.textContent = nf1.format(vueltas);
    ahorro.outCierres.textContent = String(cierres);
    ahorro.total.textContent = `Bs ${nf0.format(total)}`;
    ahorro.plan.textContent = `Bs ${nf0.format(plan)}`;
    ahorro.veces.textContent = `${nf1.format(total / plan)}×`;
  }
  for (const input of [ahorro.camiones, ahorro.vueltas, ahorro.cierres]) {
    if (input) input.addEventListener("input", calcularAhorro);
  }
  calcularAhorro();

  // --- Pedido de demo (sin señal, queda guardado y se envía al reconectar) -----------------------------
  const PEDIDO_KEY = "nsc-demo-pendiente";
  const demoForm = document.querySelector("[data-demo-form]");
  const demoEstado = document.querySelector("[data-demo-estado]");
  const demoBoton = document.querySelector("[data-demo-enviar]");

  function avisoDemo(texto, tipo) {
    demoEstado.textContent = texto;
    demoEstado.className = `demo-estado ${tipo || ""}`;
  }

  async function enviarPedido(pedido) {
    const response = await fetch("api/contacto", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pedido),
    });
    if (response.status === 400) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data.error || "Revisa los datos del formulario.");
      error.invalido = true;
      throw error;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }

  function guardarPendiente(pedido) {
    try {
      localStorage.setItem(PEDIDO_KEY, JSON.stringify(pedido));
    } catch (_) {
      // Sin almacenamiento: el chofer verá el aviso para reintentar.
    }
  }

  async function reintentarPendiente() {
    let pedido = null;
    try {
      pedido = JSON.parse(localStorage.getItem(PEDIDO_KEY) || "null");
    } catch (_) {
      pedido = null;
    }
    if (!pedido) return;
    try {
      await enviarPedido(pedido);
      localStorage.removeItem(PEDIDO_KEY);
      if (demoEstado) avisoDemo("Tu pedido de demo guardado ya se envió. Te escribimos pronto.", "ok");
    } catch (_) {
      // Sigue guardado; se reintenta en la próxima conexión.
    }
  }

  if (demoForm) {
    demoForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      let primero = null;
      for (const input of demoForm.querySelectorAll("input[required]")) {
        const invalido = !input.checkValidity() || !input.value.trim();
        input.setAttribute("aria-invalid", String(invalido));
        if (invalido && !primero) primero = input;
      }
      if (primero) {
        avisoDemo("Completa los campos marcados para pedir la demo.", "error");
        primero.focus();
        return;
      }
      const datos = Object.fromEntries(new FormData(demoForm));
      const pedido = {
        nombre: datos.nombre.trim(),
        empresa: datos.empresa.trim(),
        telefono: datos.telefono.trim(),
        camiones: Number(datos.camiones),
        rutas: (datos.rutas || "").trim(),
        t: Date.now(),
      };
      demoBoton.disabled = true;
      avisoDemo("Enviando…");
      try {
        await enviarPedido(pedido);
        demoForm.reset();
        avisoDemo("Listo. Te escribimos por WhatsApp para coordinar la demo.", "ok");
      } catch (error) {
        if (error.invalido) {
          avisoDemo(error.message, "error");
        } else {
          guardarPendiente(pedido);
          avisoDemo("Sin conexión: guardamos tu pedido en este teléfono y se envía solo cuando vuelva la señal.", "ok");
        }
      } finally {
        demoBoton.disabled = false;
      }
    });
    window.addEventListener("online", reintentarPendiente);
    reintentarPendiente();
  }

  // --- Credenciales: inclinación 3D y frases ---------------------------------------------------
  const FRASES = {
    lucho: [
      "“Con el diésel a Bs 20,57 reviso derrumbes antes de salir para no quedar trancado.”",
      "“Desde Comarapa hasta Santa Cruz cada curva cuenta; mejor prevenir antes de arrancar.”",
      "“Camión revisado, carga asegurada y ojos en el mapa de deslizamientos.”",
    ],
    tito: [
      "“¡Atención flota! Si veo agua o piedra en la ruta, lo subo al panel de incidentes.”",
      "“Un reporte a tiempo salva horas de espera y evita que la verdura se malogre.”",
      "“Sin señal en la curva, igual reporto: se manda solo cuando vuelve.”",
    ],
    camba: [
      "“¡Pahuichi y cosecha fresca! Hay que calcular la ruta para llegar sin merma.”",
      "“Aquí el camión no puede volver vacío: esa vuelta también se paga en diésel.”",
      "“¡Dale pariente! Con el costo claro, el flete se negocia mejor.”",
    ],
    colla: [
      "“¡Suma uru! Ya está listo el costal; cuidemos la ruta desde el primer kilómetro.”",
      "“Desde las laderas altas bajamos papa y hortalizas; la lluvia cambia el camino rápido.”",
      "“Saliendo de madrugada, el tomate llega fresquito al mercado.”",
    ],
  };
  const indices = {};
  const timers = new Map();
  const finePointer = window.matchMedia("(pointer: fine)").matches;

  for (const card of document.querySelectorAll(".credencial")) {
    const id = card.dataset.character;
    const dice = card.querySelector("[data-speech-for]");
    indices[id] = 0;

    card.addEventListener("click", () => {
      const frases = FRASES[id];
      indices[id] = (indices[id] + 1) % frases.length;
      dice.textContent = frases[indices[id]];
      card.classList.add("hablando");
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => card.classList.remove("hablando"), 2600));
      if (hasGsap && !reduceMotion) {
        gsap.fromTo(card, { scale: 0.97 }, { scale: 1, duration: 0.6, ease: "elastic.out(1, 0.45)" });
        gsap.fromTo(dice, { opacity: 0.2, y: 6 }, { opacity: 1, y: 0, duration: 0.4 });
      }
    });

    if (hasGsap && !reduceMotion && finePointer) {
      const rotX = gsap.quickTo(card, "rotationX", { duration: 0.5, ease: "power3.out" });
      const rotY = gsap.quickTo(card, "rotationY", { duration: 0.5, ease: "power3.out" });
      card.addEventListener("pointermove", (event) => {
        const rect = card.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width - 0.5;
        const py = (event.clientY - rect.top) / rect.height - 0.5;
        rotY(px * 18);
        rotX(-py * 14);
      });
      card.addEventListener("pointerleave", () => {
        rotX(0);
        rotY(0);
      });
    }
  }
})();
