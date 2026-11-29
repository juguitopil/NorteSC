# Hackathon Regional 2026 – Santa Cruz
## Reto 1: Del campo al cliente — llegar a tiempo, en buen estado y a un costo que cierre

> **Pregunta central del reto:** ¿Cómo podemos lograr que los productos del campo y de la agroindustria de Santa Cruz lleguen a su destino a tiempo, en buenas condiciones y con costes sostenibles, incluso frente a cambios en el combustible, el clima y el estado de los caminos?

---

### 1. Contexto y Diagnóstico del Problema

La cadena de suministro agropecuaria y agroindustrial en Santa Cruz atraviesa una crisis de rentabilidad y eficiencia operativa impulsada por el alza abrupta de los costos operativos, la vulnerabilidad climática y la falta de visibilidad en tiempo real:

* **Incremento crítico del diésel (+110% en 66 días):** El precio del litro pasó de **Bs 9,80** a **Bs 17,95** (19 de septiembre de 2026) y posteriormente a **Bs 20,57** (24 de noviembre de 2026). Esto duplica el impacto financiero de cualquier desvío, espera o ruta mal planificada.
* **Alza de fletes e ineficiencia de carga:** El flete de soya hacia Arica subió de **Bs 1.200 a Bs 1.550 por tonelada** (previo al último ajuste del diésel) y **Anapo** estima incrementos de entre **40% y 45%** en los fletes del agro, agravados por camiones que viajan a media carga o retornan vacíos.
* **Riesgo climático y estado de caminos:** Los derrumbes y el deterioro de caminos secundarios interrumpen el flujo hacia los centros de consumo —como el bloqueo de hasta **60 camiones diarios** de hortalizas desde los valles cruceños o el riesgo sobre **2,2 millones de hectáreas** de granos durante lluvias de cosecha—.
* **Sobrecosto estructural:** Según el **Harvard Growth Lab (2026)**, el transporte terrestre en Bolivia registra sobrecostos superiores al **23%**, situando al país en el puesto **121 de 139** en el Índice de Desempeño Logístico del Banco Mundial.

---

### 2. Puntos de Dolor Identificados

1. **Gestión informal de pedidos:** Solicitudes de clientes recibidas por múltiples canales y registradas manualmente.
2. **Subutilización de flota:** Viajes despachados a media carga o trayectos de retorno completamente vacíos.
3. **Ceguera vial y climática:** Rutas bloqueadas por lluvias o derrumbes sin alertas tempranas antes de iniciar el viaje.
4. **Merma y pérdida de calidad:** Productos perecederos que llegan golpeados, fuera de temperatura o con retrasos.
5. **Costeo desactualizado:** Desconocimiento del margen y costo real por entrega bajo el precio vigente del diésel.
6. **Falta de trazabilidad para el receptor:** Comercios, plantas o restaurantes sin visibilidad sobre la hora estimada de llegada.

---

### 3. Actores Afectados

| Actor | Impacto en su operación |
| :--- | :--- |
| **Distribuidor / Despachador** | Decide diariamente qué pedidos salen, en qué orden y en qué unidad sin visibilidad integral de costos ni rutas. |
| **Chofer / Transportista** | Absorbe directamente el sobrecosto del combustible, los tiempos muertos y los tramos vacíos. |
| **Productor (Valles, Norte, Chiquitania)** | Enfrenta pérdidas por deterioro de cosecha o fletes inviables para sacar su producción. |
| **Comercio / Restaurante / Planta** | Sufre quiebres de stock, incertidumbre de recepción y mermas en materia prima. |

---

### 4. Enfoque de la Solución (Definición del Prototipo)

Para construir un prototipo viable y validable, el alcance se acota a una decisión crítica dentro de la cadena logística:

> *"Ayudamos a **[quién]** a **[decidir qué]** en **[este caso]**, y lo comprobamos con **[este dato o prueba]**."*

*(Completar esta línea con el actor, caso específico de Santa Cruz y métrica de validación elegida por el equipo).*

---

### 5. Cómo correr el prototipo

```bash
node server/server.js          # Node 18+, sin instalar nada
```

- Abre `http://localhost:8080`. Desde otros teléfonos en la misma red WiFi usa la IP que imprime la consola.
- El servidor sirve el sitio y sincroniza los reportes de incidentes entre teléfonos (`server/incidentes.jsonl`, se guardan 72 h).
- Abriendo `index.html` directo (`file://`) el panel de incidentes funciona en **modo local**, sin compartir reportes.

### 6. Panel de Reportes de Incidentes (`paneles/incidentes/`)

**Poca señal:**
- Sin mapas, fuentes ni librerías: la primera carga pesa unos 19 KB comprimidos. Después queda guardado en el teléfono (service worker) y abre sin señal.
- El reporte se guarda primero en el teléfono y queda en cola. Se envía solo cuando vuelve la conexión.
- Una sola petición envía la cola y trae solo lo nuevo (cursor incremental). Cada reporte es un arreglo corto de unos 70 bytes.
- El GPS funciona sin datos. Si no hay GPS, el chofer toca su posición en la línea del tramo.
- Respaldo por **SMS**: cada reporte cabe en un mensaje (`NSC1 D3+ -3w7i -doty htkc6 bbbb2222 1 nota`). Una pasarela SMS puede reenviarlo a `POST /api/incidentes/sms`. El número se configura en `window.NORTE_SMS_NUMBER`.

**Veracidad** (`js/incidentes/core.js`):
- Los reportes del mismo tipo que están cerca (0,5 a 1 km según el tipo) se agrupan en un solo incidente.
- Cada teléfono cuenta una sola vez y vale su último voto ("Sigue ahí" / "Ya no está").
- La probabilidad parte de 20 %. Con 1 chofer queda en ≈43 % (sin confirmar), con 2 en ≈69 % (probable) y con 3 en ≈87 % (confirmado). Cada "ya no está" la baja.
- Los votos pierden peso con el tiempo según el tipo: el de un accidente vale la mitad a las 3 h; el de un derrumbe, a las 12 h.
- En derrumbes, si NASA LHASA marca riesgo en el punto, la confianza sube.
- El servidor limita a 60 reportes por IP cada 10 minutos.

**Límites conocidos:** el puntaje cuenta teléfonos, no personas. Quien borre los datos del navegador aparece como un teléfono nuevo, y para evitarlo haría falta registrar choferes. Las coordenadas de los tramos son aproximadas.

### 7. Panel de Cálculo de Trayectorias (`paneles/trayectorias/`)

Responde a la pregunta del reto *"entregas cuyo costo real, con el diésel de hoy, nadie conoce"*. El chofer o despachador elige el recojo, la entrega, el camión, la carga y el producto, y obtiene:

- Costo ida y vuelta, litros de diésel, tiempo de manejo y costo por tonelada.
- Margen frente al flete que cobra y **flete mínimo para no perder**.
- **Cuánto cuesta volver vacío**, para justificar buscar carga de retorno.
- Alertas antes de salir: cierres reportados en el panel de incidentes, lluvia al pasar, riesgo de derrumbe (NASA LHASA) y calor para productos perecederos, con la **mejor hora de salida**.
- Rutas alternativas: recomienda la más barata que no tenga cierres reportados.

**Modelo de consumo** (`js/trayectorias/model.js`). Es física tramo por tramo, sin "promedios de internet":

`Energía = rodadura + aire (densidad según la altura) + subidas`, y `litros = energía × consumo específico del motor`.

| Dato | Valor | Fuente |
|---|---|---|
| Diésel | Bs 20,57/L | ANH, 24/11/2026 (DS 5716) |
| Peso bruto legal | 18 t (2 ejes), 25 t (3 ejes), 45 t (tráiler) | Ley 441, Art. 8 y 10 |
| Velocidad máx. camión | 90 km/h pavimento | DS 3045, art. transitorio 1 |
| Eficiencia del motor a rueda | 31,9 % C2 · 28,3 % C3 · 33,4 % 3SX | UPME/BID, Tabla 2.7 |
| Área de arrastre del tráiler | 5,21 m² | ICCT/TU Graz 2018 |
| Poder calorífico del diésel | 43,0 MJ/kg | IPCC 2006 |
| Ralentí | ≈ 2 L/h | Guía de eficiencia del transporte de cargas, Argentina |
| Ruta y velocidades | OpenStreetMap | OSRM |
| Altura del terreno | 90 m | Copernicus DEM vía Open-Meteo |
| Temperatura ideal por producto | — | KSU / UMaine Bulletin 4135 |

**Validación** (`node scripts/validar-trayectorias.js`):
- En plano, el tráiler de referencia del ICCT da 32,6 L/100 km. Es el valor medido, porque se usó para calibrar el factor de aceleraciones.
- En la ruta real Santa Cruz → Comarapa, un C3 cargado da **46,2 L/100 km**. Está dentro del consumo real medido por UPME para camiones C3 (37,6–46,3), sin ajuste específico para esa ruta.

**Supuestos marcados (editables en "Ajustes"):** tara, potencia, resistencia de rodadura (0,007) y área de arrastre de los camiones rígidos. No hay tarifa pública verificada de peajes ni de otros costos por km en Bolivia, así que el usuario los ingresa. El tiempo es tiempo de manejo sin paradas.

**Datos:** la ruta y las alturas se guardan 7 días en el teléfono. Recalcular la misma ruta no vuelve a descargarlas.

### 8. Portada (`index.html`)

Recorrido en 3D por la **Ruta 7 real**, de Comarapa a Santa Cruz. Al bajar con el scroll, la cámara sigue al camión por la carretera, el odómetro marca el km y la altura, y cada panel aparece como una "sala" en su punto real de la ruta: Derrumbes en Samaipata (km 121), Incidentes en La Angostura (km 184) y Trayectorias en Santa Cruz (km 241). Los personajes del equipo esperan en su lugar y hablan cuando pasa el camión.

- **Datos reales:** `data/ruta7-terreno.json` (45 KB). Lo genera `node scripts/hornear-terreno.js` con el relieve de los Terrain Tiles de Mapzen (SRTM) en AWS Open Data y el trazado de OpenStreetMap (OSRM).
- **Librerías:** están en `js/vendor/`, así la portada no depende de un CDN: GSAP 3.13 con ScrollTrigger, Lenis 1.3 y Three.js r172.
- **Accesibilidad y datos:** con "reducir movimiento", ahorro de datos o sin WebGL, se muestra un perfil de altura plano en lugar del 3D.
- **Tipografía y colores:** Big Shoulders Stencil (marcas de carga), Overpass (letreros de carretera) y Overpass Mono. La paleta del camino (asfalto, laterita, polvo, línea amarilla) también se aplica a los paneles.

### 9. Funcionamiento con poca señal o sin internet

- **`js/red.js`** clasifica la señal en *buena*, *media*, *lenta* o *sin señal*. Usa la API de conexión del navegador (2G/3G, ahorro de datos) y, donde no existe (iPhone), mide el tiempo de respuesta del servidor. Cada panel muestra la señal en el encabezado.
- **`sw.js`** guarda en el teléfono los tres paneles (≈ 35 KB comprimido) y el relieve de los valles. Leaflet y los tiles del mapa se guardan recién la primera vez que se usan; se conservan los últimos 400 tiles vistos.
- **Derrumbes:** con buena señal abre el mapa (≈ 2 MB). Con señal débil o sin señal muestra la *consulta rápida*: 3 consultas de ≈ 1 KB por lugar o GPS. Las últimas 8 lecturas se ven sin señal, y el mapa se carga con un botón.
- **Trayectorias:**
  - Con señal débil usa una ruta simplificada y 60 puntos de altura en vez de 300. Clima y derrumbes quedan en un botón (≈ 12 KB).
  - Sin señal usa la ruta guardada. Si no hay ninguna, da una estimación marcada como tal: línea recta × 1,35, 50 km/h y relieve local si cae en los valles.
  - Si Open-Meteo no responde, las pendientes salen del relieve guardado.
- **Incidentes:** sincroniza cada 3, 5 o 10 minutos según la señal. Con señal débil no consulta a NASA. Sin señal, los reportes esperan en cola y se envían solos al volver la conexión.
- **Íconos:** SVG propios en `js/iconos.js` (≈ 2 KB), en lugar de emojis.
