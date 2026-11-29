/**
 * Escena 3D de la portada: relieve real del corredor Comarapa – Santa Cruz
 * (Copernicus DEM) con la Ruta 7 real (OpenStreetMap). La cámara sigue al camión
 * según window.NorteViaje.km, que actualiza landing.js con el scroll.
 */
import * as THREE from "./vendor/three.module.min.js";

const viaje = window.NorteViaje;
const canvas = document.querySelector("[data-escena]");
const etiquetasHost = document.querySelector("[data-etiquetas]");

function sin3d() {
  document.documentElement.classList.add("no-3d");
  window.dispatchEvent(new Event("nsc:sin3d"));
}

function webglDisponible() {
  try {
    const test = document.createElement("canvas");
    return Boolean(test.getContext("webgl2") || test.getContext("webgl"));
  } catch (_) {
    return false;
  }
}

const datos = viaje && !viaje.sin3d && webglDisponible() ? await viaje.datos : null;

if (!datos || !canvas) {
  if (canvas) canvas.hidden = true;
  sin3d();
} else {
  try {
    iniciar(datos);
    document.documentElement.classList.add("con-3d");
  } catch (error) {
    console.error(error);
    canvas.hidden = true;
    sin3d();
  }
}

function iniciar(data) {
  const { box, cols, rows, heights } = data;
  const EXAG = 3.2; // exageración vertical para que se lea el relieve
  const lat0 = (box.north + box.south) / 2;
  const lon0 = (box.west + box.east) / 2;
  const KX = 111.32 * Math.cos((lat0 * Math.PI) / 180);
  const KY = 110.57;
  const toX = (lon) => (lon - lon0) * KX;
  const toZ = (lat) => (lat0 - lat) * KY;
  const toY = (meters) => (meters / 1000) * EXAG;
  const widthKm = (box.east - box.west) * KX;
  const depthKm = (box.north - box.south) * KY;

  // --- Renderer y escena -------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 800);

  // --- Relieve ---------------------------------------------------------------------------
  const positions = new Float32Array(cols * rows * 3);
  const elev = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    const lat = box.north - ((box.north - box.south) * r) / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      const lon = box.west + ((box.east - box.west) * c) / (cols - 1);
      const h = heights[i];
      positions[i * 3] = toX(lon);
      positions[i * 3 + 1] = toY(h);
      positions[i * 3 + 2] = toZ(lat);
      elev[i] = h;
    }
  }
  const indices = [];
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  terrainGeo.setAttribute("elev", new THREE.BufferAttribute(elev, 1));
  terrainGeo.setIndex(indices);
  terrainGeo.computeVertexNormals();

  const uniforms = {
    uTruck: { value: new THREE.Vector3() },
    uFogColor: { value: new THREE.Color("#1d1817") },
    uHalf: { value: new THREE.Vector2(widthKm / 2, depthKm / 2) },
    uTime: { value: 0 },
  };

  const terrainMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    vertexShader: /* glsl */ `
      attribute float elev;
      varying float vElev;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vElev = elev;
        vNormal = normalize(normal);
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vec4 view = viewMatrix * world;
        vDepth = -view.z;
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTruck;
      uniform vec3 uFogColor;
      uniform vec2 uHalf;
      varying float vElev;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying float vDepth;

      vec3 ramp(float h) {
        vec3 llano = vec3(0.075, 0.24, 0.18);   // verde de señal oscurecido
        vec3 pie = vec3(0.42, 0.17, 0.10);      // laterita oscura
        vec3 ladera = vec3(0.64, 0.27, 0.16);   // laterita
        vec3 cumbre = vec3(0.91, 0.83, 0.71);   // polvo de camino
        vec3 c = mix(llano, pie, smoothstep(380.0, 900.0, h));
        c = mix(c, ladera, smoothstep(900.0, 1500.0, h));
        return mix(c, cumbre, smoothstep(1700.0, 2700.0, h));
      }

      void main() {
        vec3 n = normalize(vNormal);
        vec3 sun = normalize(vec3(-0.55, 0.75, -0.35));
        float diffuse = max(dot(n, sun), 0.0);
        vec3 color = ramp(vElev) * (0.28 + 0.9 * diffuse);

        // Curvas de nivel cada 100 m y maestras cada 500 m.
        float c100 = vElev / 100.0;
        float w100 = fwidth(c100);
        float line100 = 1.0 - smoothstep(0.0, w100 * 1.3, abs(fract(c100 - 0.5) - 0.5));
        float c500 = vElev / 500.0;
        float w500 = fwidth(c500);
        float line500 = 1.0 - smoothstep(0.0, w500 * 1.8, abs(fract(c500 - 0.5) - 0.5));
        vec3 contorno = vec3(0.96, 0.88, 0.76);
        color = mix(color, contorno, line100 * 0.07 + line500 * 0.3);

        // Luz del camión sobre el terreno.
        float d = distance(vWorld.xz, uTruck.xz);
        color += vec3(0.96, 0.72, 0.0) * exp(-d * d / 18.0) * 0.55;

        // Niebla y bordes que se desvanecen.
        float fog = smoothstep(40.0, 230.0, vDepth);
        color = mix(color, uFogColor, fog * 0.85);
        vec2 edge = uHalf - abs(vWorld.xz);
        float alpha = smoothstep(0.0, 14.0, min(edge.x, edge.y));
        gl_FragColor = vec4(color, alpha);
      }
    `,
  });
  scene.add(new THREE.Mesh(terrainGeo, terrainMat));

  // --- Carretera ----------------------------------------------------------------------------
  const pts = data.route.points;
  const totalKm = pts[pts.length - 1][3];
  const curve = new THREE.CatmullRomCurve3(
    pts.map(([lat, lon, h]) => new THREE.Vector3(toX(lon), toY(h) + 0.12, toZ(lat))),
    false,
    "centripetal"
  );
  // Km de la ruta → fracción de longitud de la curva 3D (getPointAt usa longitud de arco).
  const kmToT = (() => {
    const cum = [0];
    for (let i = 1; i < curve.points.length; i += 1) {
      cum.push(cum[i - 1] + curve.points[i].distanceTo(curve.points[i - 1]));
    }
    return (km) => {
      const k = Math.min(totalKm, Math.max(0, km));
      for (let i = 1; i < pts.length; i += 1) {
        if (pts[i][3] >= k) {
          const t = (k - pts[i - 1][3]) / Math.max(0.01, pts[i][3] - pts[i - 1][3]);
          return (cum[i - 1] + (cum[i] - cum[i - 1]) * t) / cum[cum.length - 1];
        }
      }
      return 1;
    };
  })();

  const roadUniforms = { uProgress: { value: 0 }, uTime: uniforms.uTime };
  const road = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 900, 0.16, 6, false),
    new THREE.ShaderMaterial({
      uniforms: roadUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uProgress;
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float done = step(vUv.x, uProgress);
          // Tramo por recorrer: línea discontinua como el eje de la carretera.
          float dash = step(0.5, fract(vUv.x * 160.0 - uTime * 0.4));
          vec3 ahead = vec3(0.91, 0.83, 0.71) * (0.35 + 0.35 * dash);
          vec3 color = mix(ahead, vec3(0.96, 0.72, 0.0), done);
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    })
  );
  scene.add(road);

  // --- Camión: punto de luz con halo ----------------------------------------------------------
  const halo = (() => {
    const size = 128;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,236,170,1)");
    g.addColorStop(0.25, "rgba(245,183,0,0.85)");
    g.addColorStop(1, "rgba(245,183,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return new THREE.CanvasTexture(c);
  })();
  const truck = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: halo, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
  );
  truck.scale.set(3.2, 3.2, 1);
  scene.add(truck);

  // --- Balizas de las salas -------------------------------------------------------------------
  const salaKms = [...document.querySelectorAll(".sala[data-km]")].map((el) => Number(el.dataset.km));
  const beacons = salaKms.map((km) => {
    const p = curve.getPointAt(kmToT(km));
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 9, 8, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xf5b700, transparent: true, opacity: 0.5, depthWrite: false })
    );
    beam.position.set(p.x, p.y + 4.5, p.z);
    scene.add(beam);
    return { km, beam };
  });

  // --- Etiquetas de poblados ---------------------------------------------------------------
  const nf0 = new Intl.NumberFormat("es-BO", { maximumFractionDigits: 0 });
  const salaNames = new Set(["Samaipata", "La Angostura", "Santa Cruz"]);
  const labels = data.towns.map((town) => {
    const el = document.createElement("div");
    el.className = `etiqueta${salaNames.has(town.name) ? " es-sala" : ""}`;
    el.innerHTML = `<span></span><small></small>`;
    el.firstChild.textContent = town.name;
    el.lastChild.textContent = `km ${town.km} · ${nf0.format(town.elev)} m`;
    etiquetasHost.append(el);
    const p = curve.getPointAt(kmToT(town.km));
    return { el, pos: new THREE.Vector3(p.x, p.y + 0.6, p.z), km: town.km };
  });

  // --- Personajes en su lugar de la ruta ---------------------------------------------------------
  const personajes = (viaje.personajes || []).map((personaje) => {
    const el = viaje.crearPersonaje(personaje);
    etiquetasHost.append(el);
    const p = curve.getPointAt(kmToT(personaje.km));
    return { personaje, el, pos: new THREE.Vector3(p.x, p.y + 1.4, p.z) };
  });

  // --- Cámara ------------------------------------------------------------------------------------
  // Vista general: todo el corredor, corrido a la derecha para dejar lugar al título.
  const wide = window.innerWidth < 640;
  // Cámara sobre el borde sur del corredor, mirando hacia el norte: el relieve llena la pantalla.
  // En pantallas verticales, cámara más baja: el relieve se pierde hacia el horizonte y llena el alto.
  const overviewPos = wide ? new THREE.Vector3(0, 80, 62) : new THREE.Vector3(0, 120, 90);
  const overviewLook = wide ? new THREE.Vector3(0, 0, -20) : new THREE.Vector3(0, 0, 8);
  /**
   * Lado del texto en cada parada (−1 = texto a la izquierda, +1 = a la derecha).
   * La cámara descentra la imagen hacia el lado contrario para que el texto no tape la ruta.
   */
  const ladoTexto = [
    { km: 0, lado: -1 },
    ...[...document.querySelectorAll(".sala[data-km]")].map((sala) => ({
      km: Number(sala.dataset.km),
      lado: sala.classList.contains("sala-der") ? 1 : -1,
    })),
  ];
  function descentrado(km) {
    if (window.innerWidth < 640) return 0;
    for (let i = 1; i < ladoTexto.length; i += 1) {
      if (km <= ladoTexto[i].km) {
        const a = ladoTexto[i - 1];
        const b = ladoTexto[i];
        const t = smooth(a.km, b.km, km);
        return a.lado + (b.lado - a.lado) * t;
      }
    }
    return ladoTexto[ladoTexto.length - 1].lado;
  }
  const camPos = overviewPos.clone();
  const camLook = overviewLook.clone();
  const tmpPos = new THREE.Vector3();
  const tmpLook = new THREE.Vector3();
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  window.addEventListener(
    "pointermove",
    (event) => {
      pointer.x = event.clientX / window.innerWidth - 0.5;
      pointer.y = event.clientY / window.innerHeight - 0.5;
    },
    { passive: true }
  );

  function objetivoCamara(km, time) {
    const t = kmToT(km);
    const here = curve.getPointAt(t);
    const ahead = curve.getPointAt(Math.min(1, t + 0.05));
    const behind = curve.getPointAt(Math.max(0, t - 0.04));
    const dir = new THREE.Vector3().subVectors(ahead, behind).setY(0).normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const followPos = here.clone().addScaledVector(dir, -14).addScaledVector(side, 7).add(new THREE.Vector3(0, 11, 0));
    const followLook = here.clone().addScaledVector(dir, 10);

    // Al inicio: vista general que gira despacio. Al final: se eleva sobre Santa Cruz.
    const orbit = time * 0.05;
    const start = overviewPos.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.sin(orbit) * 0.12);
    const follow = smooth(2, 26, km) * (1 - 0.55 * smooth(226, totalKm, km));
    tmpPos.copy(start).lerp(followPos, follow);
    tmpLook.copy(overviewLook).lerp(followLook, follow);
    if (km > 226) tmpPos.y += smooth(226, totalKm, km) * 14;
    return here;
  }

  // --- Tamaño y ciclo ---------------------------------------------------------------------------
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.fov = w < 640 ? 52 : 38;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  let visible = true;
  new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
  }).observe(canvas);

  const clock = new THREE.Clock();
  const projected = new THREE.Vector3();

  function frame() {
    requestAnimationFrame(frame);
    if (!visible) return;
    const time = clock.getElapsedTime();
    uniforms.uTime.value = time;
    const km = viaje.km || 0;

    const here = objetivoCamara(km, time);
    pointer.sx += (pointer.x - pointer.sx) * 0.05;
    pointer.sy += (pointer.y - pointer.sy) * 0.05;
    tmpPos.x += pointer.sx * 6;
    tmpPos.y -= pointer.sy * 4;
    camPos.lerp(tmpPos, 0.08);
    camLook.lerp(tmpLook, 0.1);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    // filmOffset negativo corre la imagen a la derecha (texto a la izquierda) y viceversa.
    const offsetObjetivo = descentrado(km) * 8.5;
    camera.filmOffset += (offsetObjetivo - camera.filmOffset) * 0.08;
    camera.updateProjectionMatrix();

    truck.position.set(here.x, here.y + 0.35, here.z);
    const pulse = 3 + Math.sin(time * 4) * 0.35;
    truck.scale.set(pulse, pulse, 1);
    uniforms.uTruck.value.copy(here);
    roadUniforms.uProgress.value = kmToT(km);

    for (const beacon of beacons) {
      const near = 1 - smooth(8, 40, Math.abs(beacon.km - km));
      beacon.beam.material.opacity = 0.18 + 0.55 * near + Math.sin(time * 3) * 0.06;
      beacon.beam.scale.y = 0.6 + near * 0.7;
    }

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    for (const label of labels) {
      projected.copy(label.pos).project(camera);
      const onScreen = projected.z < 1 && Math.abs(projected.x) < 1.1 && Math.abs(projected.y) < 1.1;
      const dist = camera.position.distanceTo(label.pos);
      const opacity = onScreen ? 1 - smooth(120, 230, dist) : 0;
      label.el.style.opacity = opacity.toFixed(2);
      if (opacity > 0) {
        const x = (projected.x * 0.5 + 0.5) * w;
        const y = (-projected.y * 0.5 + 0.5) * h;
        label.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-1px, -100%)`;
      }
    }

    for (const item of personajes) {
      projected.copy(item.pos).project(camera);
      const onScreen = projected.z < 1 && Math.abs(projected.x) < 1.05 && Math.abs(projected.y) < 1.05;
      const dist = camera.position.distanceTo(item.pos);
      const opacity = onScreen ? 1 - smooth(150, 260, dist) : 0;
      item.el.style.opacity = opacity.toFixed(2);
      item.el.classList.toggle("habla", opacity > 0.3 && viaje.cercaDe(item.personaje, km));
      if (opacity > 0) {
        const x = (projected.x * 0.5 + 0.5) * w;
        const y = (-projected.y * 0.5 + 0.5) * h;
        item.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        item.el.classList.toggle("globo-abajo", y < 230);
      }
    }

    renderer.render(scene, camera);
  }
  frame();
}
