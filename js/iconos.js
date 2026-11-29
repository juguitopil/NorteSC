/**
 * Íconos SVG propios de NorteSC (reemplazan los emojis).
 * Trazo de 2 px sobre una grilla de 24, color = currentColor. Pesan ~2 KB en total,
 * se ven igual en cualquier teléfono y no necesitan internet.
 */
(function () {
  "use strict";

  const TRAZOS = {
    derrumbe:
      '<path d="M2 20h20M4 20l6-11 4 6"/><circle cx="16.5" cy="13.5" r="1.6"/><circle cx="19.2" cy="17.2" r="1.4"/><circle cx="14.6" cy="17.6" r="1.2"/>',
    agua: '<path d="M2 9c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2M2 15c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/>',
    lodo:
      '<path d="M3 18c0-2 3-3 9-3s9 1 9 3-3 2.5-9 2.5S3 20 3 18z"/><path d="M8 10.5c0 1.2-.9 2-2 2s-2-.8-2-2c0-1.5 2-4 2-4s2 2.5 2 4zM18 8c0 1.2-.9 2-2 2s-2-.8-2-2c0-1.5 2-4 2-4s2 2.5 2 4z"/>',
    bloqueo: '<rect x="3" y="7" width="18" height="6" rx="1"/><path d="M8 7l-3 6M13 7l-3 6M18 7l-3 6M6 13v7M18 13v7"/>',
    accidente: '<path d="M7 17v-5a5 5 0 0 1 10 0v5"/><path d="M5 17h14v3H5zM12 2v2M4.5 5l1.4 1.4M19.5 5l-1.4 1.4"/>',
    camino: '<path d="M8 3 4 21M16 3l4 18"/><path d="M12 4v2.5M12 17.5V20M11 9.5l2 1.5-2 1.5 1.5 2"/>',
    ubicacion: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    lluvia: '<path d="M7 15a4 4 0 0 1 .5-8A5.5 5.5 0 0 1 18 8.5a3.3 3.3 0 0 1-.5 6.5z"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>',
    calor: '<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/><path d="M12 9v7"/>',
    alerta: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/>',
    listo: '<path d="M4 12.5 9.5 18 20 6"/>',
    mapa: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>',
    senal: '<path d="M4 20v-3M9 20v-7M14 20V9M19 20V5"/>',
    "sin-senal": '<path d="M4 20v-3M9 20v-7M14 20v-4M19 20v-2"/><path d="M3 4l18 16"/>',
  };

  /** Devuelve el SVG como texto (para innerHTML de contenido propio). */
  function svg(id, clase) {
    return (
      `<svg class="icono${clase ? ` ${clase}` : ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" ` +
      `fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
      `${TRAZOS[id] || TRAZOS.alerta}</svg>`
    );
  }

  /** Devuelve el SVG como elemento DOM. */
  function el(id, clase) {
    const tpl = document.createElement("template");
    tpl.innerHTML = svg(id, clase);
    return tpl.content.firstElementChild;
  }

  window.NorteIconos = { svg, el, ids: Object.keys(TRAZOS) };
})();
