/**
 * Mapa base de NorteSC.
 * El fondo es únicamente OpenStreetMap. Cada cálculo (deslizamientos,
 * y los que se agreguen después) se registra con NorteSC.register().
 */
const NorteSC = {
  modules: [],
  register(module) {
    this.modules.push(module);
  },
};

window.NorteSC = NorteSC;

/**
 * Crea el mapa. Con window.NORTE_LAZY (panel de derrumbes en modo liviano) no arranca
 * solo: lo llama derrumbes-rapido.js cuando el chofer pide el mapa o hay buena señal.
 */
NorteSC.start = function start() {
  if (NorteSC.map) return;
  const map = L.map("map", {
    zoomControl: true,
    minZoom: 3,
    worldCopyJump: true,
  }).setView([-16.7, -64.6], 5);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const nav = document.querySelector("#function-nav");
  const stage = document.querySelector("#function-stage");
  if (nav && NorteSC.modules.length > 1) nav.hidden = false;

  if (!NorteSC.modules.length) {
    stage.textContent = "No hay funciones registradas.";
    return;
  }

  const views = NorteSC.modules.map((module) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "function-tab";
    button.textContent = module.label;
    button.dataset.functionId = module.id;

    const root = document.createElement("div");
    root.className = "function-view";
    root.hidden = true;
    stage.append(root);
    nav.append(button);

    const api = module.mount({ map, root });
    return { module, button, root, api };
  });

  function activate(id) {
    for (const view of views) {
      const on = view.module.id === id;
      view.root.hidden = !on;
      view.button.classList.toggle("is-active", on);
      view.button.setAttribute("aria-pressed", on ? "true" : "false");
      if (on && view.api && typeof view.api.onShow === "function") {
        view.api.onShow();
      }
    }
  }

  for (const view of views) {
    view.button.addEventListener("click", () => activate(view.module.id));
  }

  activate(views[0].module.id);
  window.NorteSC.map = map;
};

if (!window.NORTE_LAZY) document.addEventListener("DOMContentLoaded", NorteSC.start);
