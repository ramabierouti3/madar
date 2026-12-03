/*
 * app.js: the Madar page. Map (MapLibre), walking circle, panels, ask bar, measuring,
 * exports. All numbers come from geo.js; this file only shows them and reacts.
 * Wrapped in one function so it adds no global names.
 */
(() => {
  const D = Madar.load(window.MADAR_DATA);
  const $ = (id) => document.getElementById(id);
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const STORE = "madar-v1";

  const START = { center: [54.3712, 24.4878], zoom: 15.15, pitch: 56, bearing: -24 };
  const ICON = { mosque: "#4C9A72", school: "#9C93EE", health: "#E86F5C", park: "#7CCB86", food: "#F29B52", shop: "#E9B949",
    hotel: "#7FA7C9", office: "#8A8F98", civic: "#6F7DD8", sport: "#4FB0A5", worship: "#B48BD8", transit: "#3D7DD8" };
  const CLAY = "#F8F8F6";

  // --- State (remembered in this browser) ----------------------------------------------------------
  const state = { ll: [54.372, 24.492], minutes: 10, layers: { landuse: true, height: false, green: true, places: false, population: false }, rightHidden: false, view: "3d" };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (saved && Array.isArray(saved.ll) && saved.ll.every(Number.isFinite)) Object.assign(state, { ll: saved.ll, minutes: saved.minutes || 10, rightHidden: !!saved.rightHidden, layers: { ...state.layers, ...(saved.layers || {}) } });
  } catch (e) { /* ignore */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* fine */ } };

  let radius = state.minutes * Madar.WALK;
  let area = null;
  let focus = null; // the current answer's highlight
  let tool = "walk";

  // --- Small helpers ---------------------------------------------------------------------------------
  const fmt = (n, dp = 0) => (Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "–");
  const el = (tag, attrs = {}, text) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  let toastTimer;
  function toast(text) {
    const t = $("toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3600);
  }
  /** Numbers count up/down to their new value (a quick ease, never slows anyone down). */
  function countTo(node, to, format = (v) => fmt(v)) {
    const from = Number(node.dataset.v || 0);
    node.dataset.v = to;
    if (reduce || Math.abs(to - from) < 1e-9) { node.textContent = format(to); return; }
    const t0 = performance.now(), dur = 500;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      node.textContent = format(from + (to - from) * e);
      if (k < 1 && node.dataset.v == to) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  const nearestDistrict = (m) => {
    let best = null;
    for (const d of D.districts) {
      const p = D.toM(d.ll), dist = Math.hypot(p[0] - m[0], p[1] - m[1]);
      if (d.en && (!best || dist < best.dist)) best = { d, dist };
    }
    return best && best.dist < 2500 ? best.d.en : null;
  };

  // --- Panels -------------------------------------------------------------------------------------------
  const REACH = ["mosque", "school", "health"];
  function renderPanels(a) {
    const district = nearestDistrict(a.centre);
    $("walk-title").textContent = `${state.minutes}-minute walk`;
    $("walk-from").textContent = district ? `in ${district}` : "";
    $("walk-m").textContent = Units.len(radius);
    countTo($("people"), a.people, (v) => (v >= 10000 ? `${fmt(v / 1000, 1)}k` : fmt(v)));
    $("people-sub").textContent = `≈ ${fmt(Units.perLand(a.density))} people per ${Units.landWord()} · ${fmt(a.count)} buildings · FAR ${fmt(a.far, 2)}`;

    // Land-use mix.
    const mix = $("mix");
    if (!mix.children.length) {
      for (const k of Object.keys(Madar.USE)) {
        const s = el("span", { title: Madar.USE[k].label });
        s.style.background = Madar.USE[k].colour;
        s.style.flexGrow = 0;
        mix.append(s);
      }
    }
    Object.keys(Madar.USE).forEach((k, i) => { mix.children[i].style.flexGrow = a.mix[k] * 100; mix.children[i].style.flexBasis = 0; });
    $("keys").replaceChildren(...Object.entries(Madar.USE).map(([k, u]) => {
      const d = el("div");
      const dot = el("span", { class: "dot" });
      dot.style.background = u.colour;
      d.append(dot, document.createTextNode(u.label), el("em", {}, `${fmt(a.mix[k] * 100)}%`));
      return d;
    }));
    $("mix-note").textContent = `${fmt(a.inferredShare * 100)}% shown as residential only because nothing else is recorded there.`;

    // Within reach.
    $("reach-note").textContent = `${state.minutes} min, straight line`;
    const labels = { mosque: "Mosques", school: "Schools", health: "Clinics" };
    $("reach").replaceChildren(...REACH.map((g) => {
      const d = el("div", { role: "button", tabindex: "0", title: `Show ${Madar.GROUPS[g].label.toLowerCase()} on the map` });
      const b = el("b");
      d.append(b, el("span", {}, labels[g]));
      countTo(b, a.amenities[g] || 0);
      const go = () => runAsk(`${Madar.GROUPS[g].label} within ${state.minutes} min`);
      d.addEventListener("click", go);
      d.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      return d;
    }));
    $("all").replaceChildren(...Object.entries(Madar.GROUPS).flatMap(([g, info]) => {
      const name = el("span", { class: "link" }, info.label);
      name.addEventListener("click", () => runAsk(`${info.label} within ${state.minutes} min`));
      return [name, el("span", {}, fmt(a.amenities[g] || 0))];
    }));

    // Heights.
    const max = Math.max(1, ...a.floorsHist);
    const top = a.floorsHist.indexOf(max);
    $("bars").replaceChildren(...a.floorsHist.map((v, i) => {
      const s = el("span", { title: `${fmt(v)} buildings` });
      s.style.height = `${(v / max) * 100}%`;
      if (i === top) s.className = "hi";
      return s;
    }));
    $("height-note").textContent = `Heights recorded for ${fmt((1 - a.estimatedShare) * 100)}% of these buildings; the rest are estimated from nearby recorded buildings.`;

    // Nearest.
    $("nearest").replaceChildren(...["mosque", "school", "health", "park"].map((g) => {
      const n = Madar.nearest(D, g, a.centre);
      const li = el("li", { tabindex: "0" });
      const ic = el("span", { class: "ic" }, Madar.GROUPS[g].label[0]);
      ic.style.background = ICON[g];
      const nm = el("span", { class: "nm" }, n ? n.place.name || `Unnamed ${Madar.GROUPS[g].one}` : "None recorded");
      nm.append(el("small", {}, Madar.GROUPS[g].one));
      li.append(ic, nm, el("span", { class: "ds" }, n ? Units.len(n.dist) : "–"));
      if (n) {
        const go = () => runAsk(`nearest ${Madar.GROUPS[g].one}`);
        li.addEventListener("click", go);
        li.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      }
      return li;
    }));
  }

  // --- Layers panel ----------------------------------------------------------------------------------------
  const LAYERS = [
    ["landuse", "Land use", "linear-gradient(90deg,var(--res) 0 25%,var(--mix) 25% 50%,var(--com) 50% 75%,var(--civ) 75%)"],
    ["height", "Building height", "linear-gradient(90deg,#EDEDEF,#16181B)"],
    ["green", "Green space", "var(--green)"],
    ["places", "Places", "radial-gradient(circle,#9C93EE 3px,transparent 3.5px) 0 0/9px 9px, #F3F3F4"],
    ["population", "Population", "linear-gradient(90deg,#FFF3D6,#F2994A,#C2410C)"],
  ];
  function renderLayers() {
    $("layers").replaceChildren(...LAYERS.map(([key, label, swatch]) => {
      const b = el("button", { type: "button", class: `layer${state.layers[key] ? " on" : ""}`, "aria-pressed": String(!!state.layers[key]) });
      const sw = el("span", { class: "sw" });
      sw.style.background = swatch;
      b.append(sw, document.createTextNode(label), el("span", { class: "tog" }));
      b.addEventListener("click", () => {
        state.layers[key] = !state.layers[key];
        // Land use and height colour the same buildings: switching one on switches the other off.
        if (key === "landuse" && state.layers.landuse) state.layers.height = false;
        if (key === "height" && state.layers.height) state.layers.landuse = false;
        renderLayers();
        applyLayers();
        save();
      });
      return b;
    }));
    $("layers-on").textContent = `${Object.values(state.layers).filter(Boolean).length} on`;
  }

  // --- Map --------------------------------------------------------------------------------------------------
  if (typeof maplibregl === "undefined") {
    toast("The map needs an internet connection. The numbers on the left still work.");
    area = Madar.catchment(D, D.toM(state.ll), radius);
    renderPanels(area);
    renderLayers();
    return;
  }

  const map = new maplibregl.Map({
    container: "map",
    style: "https://tiles.openfreemap.org/styles/positron",
    center: reduce ? START.center : [54.40, 24.455],
    zoom: reduce ? START.zoom : 11.2,
    pitch: reduce ? START.pitch : 0,
    bearing: reduce ? START.bearing : 0,
    attributionControl: false,
    preserveDrawingBuffer: true, // lets "Diagram" save the map as an image
    maxPitch: 70,
    clickTolerance: 6, // a click with a tiny hand movement still counts as a click (moves the circle), not a pan
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: "Data: Overture Maps Foundation · © OpenStreetMap contributors · WorldPop 2025 · Basemap: OpenFreeMap" }), "bottom-right");

  const useColour = ["match", ["get", "u"], ...Object.entries(Madar.USE).flatMap(([k, u]) => [k, u.colour]), "#ffffff"];
  const heightColour = ["interpolate", ["linear"], ["get", "h"], 0, "#F1F1EF", 12, "#D9DADD", 30, "#A9ADB4", 70, "#5E636B", 150, "#16181B"];
  const inside = ["boolean", ["feature-state", "in"], false];
  const lit = ["boolean", ["feature-state", "hl"], false];
  let grow = reduce ? 1 : 0;

  let colourOverride = null; // Climate mode paints the buildings plain white so shadows read
  function buildingColour() {
    if (colourOverride) return colourOverride;
    if (focus && focus.buildings) return ["case", lit, focus.colour || useColour, CLAY];
    if (focus && focus.quiet) return ["case", inside, "#FFFFFF", CLAY]; // let the answer's pins stand out
    if (state.layers.height) return ["case", inside, heightColour, CLAY];
    if (state.layers.landuse) return ["case", inside, useColour, CLAY];
    return ["case", inside, "#FFFFFF", CLAY];
  }

  const basemapIds = new Set();
  function restyleBasemap() {
    for (const layer of map.getStyle().layers) {
      if (!basemapIds.has(layer.id)) continue;
      if (layer.type === "background") map.setPaintProperty(layer.id, "background-color", "#EAEBEC");
      if (layer.type === "fill" && /water/.test(layer.id)) map.setPaintProperty(layer.id, "fill-color", "#D3E2EA");
      if (layer.type === "fill" && /park|landcover|landuse/.test(layer.id)) map.setPaintProperty(layer.id, "fill-opacity", 0.25);
    }
  }

  map.on("load", () => {
    // Quiet the basemap: our own clay buildings replace its flat ones; water in the mood-board blue.
    for (const layer of map.getStyle().layers) basemapIds.add(layer.id);
    for (const layer of map.getStyle().layers) if (/building/.test(layer.id)) map.setLayoutProperty(layer.id, "visibility", "none");
    restyleBasemap();
    const firstLabel = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    map.setLight({ anchor: "viewport", color: "#ffffff", intensity: 0.32, position: [1.5, 200, 35] });

    map.addSource("greens", { type: "geojson", data: { type: "FeatureCollection", features: D.greens.map((g) => ({ type: "Feature", properties: { c: g.cls }, geometry: { type: "Polygon", coordinates: [[...g.ll, g.ll[0]]] } })) } });
    map.addLayer({ id: "greens", type: "fill", source: "greens", paint: { "fill-color": "#BFE5C5", "fill-opacity": 0, "fill-opacity-transition": { duration: 500 } } }, firstLabel);

    map.addSource("pop", { type: "geojson", data: { type: "FeatureCollection", features: D.pop.map((p) => ({ type: "Feature", properties: { v: p.v }, geometry: { type: "Point", coordinates: D.toLL(p.m) } })) } });
    map.addLayer({ id: "pop", type: "heatmap", source: "pop", layout: { visibility: "none" }, paint: {
      "heatmap-weight": ["interpolate", ["linear"], ["get", "v"], 0, 0, 120, 1],
      "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], 11, 6, 15, 46, 17, 160],
      "heatmap-intensity": 0.9,
      "heatmap-opacity": 0.75,
      "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(255,243,214,0)", 0.25, "#FFE3A3", 0.55, "#F2994A", 0.85, "#D9542B", 1, "#9F2A12"],
    } }, firstLabel);

    map.addSource("circle", { type: "geojson", data: circleData() });
    map.addLayer({ id: "circle-fill", type: "fill", source: "circle", paint: { "fill-color": "#16181B", "fill-opacity": 0.035 } }, firstLabel);

    map.addSource("b", { type: "geojson", data: { type: "FeatureCollection", features: D.buildings.map((b) => ({ type: "Feature", id: b.id, properties: { u: b.use, h: b.height }, geometry: { type: "Polygon", coordinates: [[...b.ll, b.ll[0]]] } })) } });
    map.addLayer({ id: "bld", type: "fill-extrusion", source: "b", paint: {
      "fill-extrusion-color": buildingColour(),
      "fill-extrusion-height": ["*", ["get", "h"], grow],
      "fill-extrusion-opacity": 1,
      "fill-extrusion-vertical-gradient": true,
    } });
    map.addLayer({ id: "circle-line", type: "line", source: "circle", paint: { "line-color": "#16181B", "line-width": 2, "line-opacity": 0.8 } });

    map.addSource("places", { type: "geojson", data: { type: "FeatureCollection", features: D.places.map((p) => ({ type: "Feature", id: p.id, properties: { g: p.group, n: p.name }, geometry: { type: "Point", coordinates: p.ll } })) } });
    map.addLayer({ id: "places", type: "circle", source: "places", layout: { visibility: "none" }, paint: {
      "circle-color": ["match", ["get", "g"], ...Object.entries(ICON).flat(), "#999"],
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2, 17, 6],
      "circle-stroke-color": "#fff", "circle-stroke-width": 1.2,
    } });

    map.addSource("measure", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    // A white rounded "pill" behind measurement labels (a stretchable image, drawn once at 2× for sharpness).
    const pill = document.createElement("canvas");
    pill.width = 48; pill.height = 40;
    const pg = pill.getContext("2d");
    pg.fillStyle = "rgba(0,0,0,0.10)"; pg.beginPath(); pg.roundRect(2, 4, 44, 34, 17); pg.fill();
    pg.fillStyle = "#ffffff"; pg.beginPath(); pg.roundRect(2, 2, 44, 34, 17); pg.fill();
    map.addImage("pill", pg.getImageData(0, 0, 48, 40), { pixelRatio: 2, stretchX: [[20, 28]], stretchY: [[18, 20]], content: [16, 8, 32, 30] });

    // Saved measurements: each shape keeps its own colour and a "A · 1,234 m²" label.
    map.addSource("measure-saved", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const vis = tool === "measure" ? "visible" : "none";
    map.addLayer({ id: "msaved-fill", type: "fill", source: "measure-saved", layout: { visibility: vis }, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": ["get", "c"], "fill-opacity": 0.18 } });
    map.addLayer({ id: "msaved-line", type: "line", source: "measure-saved", layout: { visibility: vis, "line-cap": "round", "line-join": "round" }, filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": ["get", "c"], "line-width": 2.6 } });
    map.addLayer({ id: "msaved-labels", type: "symbol", source: "measure-saved", filter: ["has", "label"], layout: {
      visibility: vis, "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 12.5,
      "icon-image": "pill", "icon-text-fit": "both", "icon-text-fit-padding": [3, 8, 3, 8],
      "text-allow-overlap": true, "icon-allow-overlap": true, "text-ignore-placement": true, "icon-ignore-placement": true,
    }, paint: { "text-color": ["get", "c"] } });
    drawSaved();

    map.addLayer({ id: "measure-fill", type: "fill", source: "measure", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#F2C94C", "fill-opacity": 0.22 } });
    map.addLayer({ id: "measure-line", type: "line", source: "measure", filter: ["all", ["==", ["geometry-type"], "LineString"], ["!", ["has", "live"]]], layout: { "line-cap": "round" }, paint: { "line-color": "#16181B", "line-width": 2.4 } });
    map.addLayer({ id: "measure-live", type: "line", source: "measure", filter: ["all", ["==", ["geometry-type"], "LineString"], ["has", "live"]], paint: { "line-color": "#16181B", "line-width": 2, "line-dasharray": [1.5, 1.5], "line-opacity": 0.7 } });
    map.addLayer({ id: "measure-pts", type: "circle", source: "measure", filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "first"]], paint: { "circle-color": ["case", ["==", ["get", "first"], 1], "#16181B", "#ffffff"], "circle-radius": 5, "circle-stroke-color": "#16181B", "circle-stroke-width": 2 } });
    map.addLayer({ id: "measure-snap", type: "circle", source: "measure", filter: ["has", "snap"], paint: { "circle-color": "#F2C94C", "circle-radius": 7, "circle-stroke-color": "#16181B", "circle-stroke-width": 2 } });
    map.addLayer({ id: "measure-labels", type: "symbol", source: "measure", filter: ["has", "label"], layout: {
      "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 12.5,
      "icon-image": "pill", "icon-text-fit": "both", "icon-text-fit-padding": [3, 8, 3, 8],
      "text-allow-overlap": true, "icon-allow-overlap": true, "text-ignore-placement": true, "icon-ignore-placement": true,
    }, paint: { "text-color": "#16181B" } });

    addCentreMarker();
    applyLayers();
    refresh(true);
    intro();
    ClimateUI.init({
      map, D, area: () => area, radius: () => radius,
      clearFocus: () => { clearFocus(); $("answer").hidden = true; $("chips").hidden = false; },
      paintBuildings: (expr) => { colourOverride = expr; applyLayers(); },
    });
    Diagram.init({
      map, D, Madar, ICON, reduce, basemapIds, restyleBasemap, applyLayers, nearestDistrict, toast,
      area: () => area, radius: () => radius,
      fileBase: () => fileBase(), download: (...a) => download(...a), save: (name, make) => Save.file(name, make),
      circleFeature: () => circleData(),
      hideMarkers: (hidden) => { for (const m of [centreMarker, ringLabel]) if (m) m.getElement().style.visibility = hidden ? "hidden" : ""; },
      clearFocus: () => { clearFocus(); $("answer").hidden = true; $("chips").hidden = false; },
    });
  });

  // Units (°C/°F, metric/imperial): a small menu in the top bar; every number on screen follows it.
  function unitsMenu() {
    const btn = $("units"), menu = $("units-menu");
    const paint = () => {
      btn.textContent = `${Units.st.sys === "imperial" ? "ft" : "m"} · °${Units.st.temp}`;
      menu.querySelectorAll("[data-u]").forEach((x) => x.classList.toggle("on", Units.st[x.dataset.u] === x.dataset.v));
    };
    paint();
    btn.addEventListener("click", (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute("aria-expanded", String(!menu.hidden)); });
    menu.addEventListener("click", (e) => { e.stopPropagation(); const x = e.target.closest("[data-u]"); if (x) Units.set({ [x.dataset.u]: x.dataset.v }); });
    document.addEventListener("click", () => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); });
    Units.onChange(() => {
      paint();
      refresh(true);
      drawSaved();
      if (tool === "measure") drawMeasure();
      if (lastAsk && !$("answer").hidden) renderAnswer(Madar.ask(D, area.centre, radius, lastAsk), lastAsk);
    });
  }
  unitsMenu();

  function circleData() {
    return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [Madar.circleLL(D, D.toM(state.ll), radius)] } };
  }

  /** The one orchestrated moment: fly in from above the island while the city rises. */
  function intro() {
    if (reduce) return;
    setTimeout(() => {
      map.flyTo({ ...START, center: state.ll, duration: 4200, essential: true, curve: 1.3 });
      const t0 = performance.now() + 1800, dur = 1900;
      const step = (t) => {
        const k = Math.max(0, Math.min(1, (t - t0) / dur));
        grow = 1 - Math.pow(1 - k, 3);
        map.setPaintProperty("bld", "fill-extrusion-height", ["*", ["get", "h"], grow]);
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }, 900);
  }

  function applyLayers() {
    if (!map.getLayer("bld")) return;
    map.setPaintProperty("bld", "fill-extrusion-color", buildingColour());
    map.setPaintProperty("greens", "fill-opacity", state.layers.green ? 0.85 : 0);
    map.setLayoutProperty("places", "visibility", state.layers.places ? "visible" : "none");
    map.setLayoutProperty("pop", "visibility", state.layers.population ? "visible" : "none");
  }

  // --- The walking circle ----------------------------------------------------------------------------------
  let centreMarker, ringLabel;
  function addCentreMarker() {
    const dot = el("div", { class: "centre", title: "Drag to move the walking circle" });
    centreMarker = new maplibregl.Marker({ element: dot, draggable: true }).setLngLat(state.ll).addTo(map);
    centreMarker.on("dragstart", () => cancelAnimationFrame(moveAnim));
    centreMarker.on("drag", () => { const p = centreMarker.getLngLat(); state.ll = [p.lng, p.lat]; schedule(false); });
    centreMarker.on("dragend", () => { schedule(true); save(); });
    ringLabel = new maplibregl.Marker({ element: el("div", { class: "ring-label" }), anchor: "center" }).setLngLat(state.ll).addTo(map);
  }

  let insideIds = new Set();
  function paintInside(a) {
    const next = new Set(a.buildings.map((b) => b.id));
    for (const id of insideIds) if (!next.has(id)) map.setFeatureState({ source: "b", id }, { in: false });
    for (const id of next) if (!insideIds.has(id)) map.setFeatureState({ source: "b", id }, { in: true });
    insideIds = next;
  }

  let pending = null;
  /** Recalculate on the next frame (dragging stays smooth). `full` also counts green space and redraws the panels. */
  function schedule(full) {
    if (pending) { pending.full = pending.full || full; return; }
    pending = { full };
    requestAnimationFrame(() => { const f = pending.full; pending = null; refresh(f, !f); });
  }
  let lastPanels = 0;
  /**
   * Updates the circle and everything that depends on it.
   * `light` (while the circle is moving): the circle, marker and building colours update every frame;
   * the panels at most every 120 ms, and once more, completely, when the movement ends.
   */
  function refresh(full, light = false) {
    const c = D.toM(state.ll);
    if (map.getSource("circle")) map.getSource("circle").setData(circleData());
    if (centreMarker) centreMarker.setLngLat(state.ll);
    if (ringLabel) {
      ringLabel.getElement().textContent = `${Units.len(radius)} · ${state.minutes} min`;
      ringLabel.setLngLat(D.toLL([c[0], c[1] - radius]));
    }
    area = Madar.catchment(D, c, radius, { green: full && !light });
    if (map.getLayer("bld")) paintInside(area);
    const now = performance.now();
    if (!light || now - lastPanels > 120) { lastPanels = now; renderPanels(area); }
    if (full && !light && typeof Diagram !== "undefined") Diagram.refresh();
    if (full && !light && typeof ClimateUI !== "undefined") ClimateUI.refresh();
  }

  /**
   * Move the circle to a new place: a quick glide (220 ms). A new click always wins:
   * the previous glide is cancelled, so the circle never drifts back to an older spot.
   */
  let moveAnim = null;
  function moveTo(ll, fly) {
    cancelAnimationFrame(moveAnim);
    const from = state.ll.slice();
    if (fly) map.easeTo({ center: ll, duration: reduce ? 0 : 900 });
    if (reduce) { state.ll = ll; refresh(true); save(); return; }
    const t0 = performance.now(), dur = 220;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      state.ll = [from[0] + (ll[0] - from[0]) * e, from[1] + (ll[1] - from[1]) * e];
      if (k < 1) { refresh(false, true); moveAnim = requestAnimationFrame(step); }
      else { moveAnim = null; refresh(true); save(); }
    };
    moveAnim = requestAnimationFrame(step);
  }

  // Slider: the circle grows or shrinks as you drag.
  const slider = $("minutes");
  const setSlider = () => {
    slider.value = state.minutes;
    const p = ((state.minutes - slider.min) / (slider.max - slider.min)) * 100;
    slider.parentElement.style.setProperty("--p", `${p}%`);
    $("minutes-out").textContent = `${state.minutes} min`;
  };
  let radiusAnim = null;
  function setMinutes(min, animate = true) {
    state.minutes = Math.max(2, Math.min(20, Math.round(min)));
    setSlider();
    const from = radius, to = state.minutes * Madar.WALK;
    cancelAnimationFrame(radiusAnim);
    if (!animate || reduce) { radius = to; refresh(true); save(); return; }
    const t0 = performance.now(), dur = 320;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      radius = from + (to - from) * e;
      if (k < 1) refresh(false, true); else refresh(true);
      if (k < 1) radiusAnim = requestAnimationFrame(step); else save();
    };
    radiusAnim = requestAnimationFrame(step);
  }
  slider.addEventListener("input", () => setMinutes(Number(slider.value)));

  // --- Map clicks: move the circle, or measure -----------------------------------------------------------------------
  map.on("click", (e) => {
    if (Diagram.isOpen()) return; // in Diagram mode the mouse only moves the camera
    if (tool === "measure") return addMeasurePoint(snapPoint(e));
    moveTo([e.lngLat.lng, e.lngLat.lat], false);
  });

  // Building tooltip.
  const tip = $("tip");
  map.on("mousemove", "bld", (e) => {
    const f = e.features && e.features[0];
    if (!f || tool === "measure") { tip.hidden = true; return; }
    const b = D.buildings[f.id];
    tip.replaceChildren(
      el("b", {}, b.name || Madar.USE[b.use].label),
      el("span", {}, `${Madar.USE[b.use].label}${b.useBasis === "recorded" ? "" : ` (${b.useBasis})`}`),
      el("span", {}, `${b.floors} floors · ${Units.height(b.height)} (${b.heightSource})`),
      el("span", {}, `${Units.area(b.area)} footprint`),
    );
    tip.style.left = `${e.point.x + 16}px`;
    tip.style.top = `${e.point.y + 16}px`;
    tip.hidden = false;
    map.getCanvas().style.cursor = tool === "measure" ? "crosshair" : "pointer";
  });
  map.on("mouseleave", "bld", () => { tip.hidden = true; map.getCanvas().style.cursor = tool === "measure" ? "crosshair" : ""; });

  // --- Measure ---------------------------------------------------------------------------------------------------
  // Drawn by the map itself (lines, points and text), so the labels stay sharp and move exactly with the map.
  // While measuring, a live segment follows the mouse; it snaps to building corners (hold Shift to switch off)
  // and to the first point, which closes the shape into an area.
  const MEASURE_HINT = "Click to measure · snaps to corners (Shift = free) · click the first point to close";
  let mPts = [], mClosed = false, mHover = null, mSnap = null, mFrame = null;
  const lenText = (m) => Units.len(m, true);
  const metres = (a, b) => { const p = D.toM(a), q = D.toM(b); return Math.hypot(q[0] - p[0], q[1] - p[1]); };

  /** The point under the mouse, snapped to the first point or a nearby building corner (within 10 px). */
  function snapPoint(e) {
    const ll = [e.lngLat.lng, e.lngLat.lat];
    if (e.originalEvent && e.originalEvent.shiftKey) return { ll, kind: null };
    const px = e.point, limit = 10;
    if (mPts.length >= 3 && !mClosed) {
      const f = map.project(mPts[0]);
      if (Math.hypot(f.x - px.x, f.y - px.y) < 12) return { ll: mPts[0], kind: "close" };
    }
    let best = null;
    const reach = Math.max(15, (limit * 2 * 40075016 * Math.cos((ll[1] * Math.PI) / 180)) / (512 * 2 ** map.getZoom()));
    for (const b of Madar.near(D.grid.b, (x) => x.c, D.toM(ll), reach + 80)) {
      for (const v of b.ll) {
        const q = map.project(v), d = Math.hypot(q.x - px.x, q.y - px.y);
        if (d < limit && (!best || d < best.d)) best = { d, ll: v };
      }
    }
    return best ? { ll: best.ll, kind: "corner" } : { ll, kind: null };
  }

  function addMeasurePoint(hit) {
    if (mClosed) clearMeasure();
    if (hit.kind === "close") { mClosed = true; mHover = null; drawMeasure(); return; }
    mPts.push(hit.ll);
    drawMeasure();
  }

  function drawMeasure() {
    const ring = mClosed ? [...mPts, mPts[0]] : mPts;
    const F = (geometry, properties = {}) => ({ type: "Feature", properties, geometry });
    const features = mPts.map((p, i) => F({ type: "Point", coordinates: p }, { first: i === 0 ? 1 : 0 }));
    if (ring.length >= 2) features.push(F({ type: "LineString", coordinates: ring }));
    if (mClosed) features.push(F({ type: "Polygon", coordinates: [ring] }));
    let total = 0;
    for (let i = 1; i < ring.length; i++) {
      const len = metres(ring[i - 1], ring[i]);
      total += len;
      features.push(F({ type: "Point", coordinates: [(ring[i - 1][0] + ring[i][0]) / 2, (ring[i - 1][1] + ring[i][1]) / 2] }, { label: lenText(len) }));
    }
    // Live segment from the last point to the mouse.
    let live = 0;
    if (mHover && mPts.length && !mClosed) {
      const last = mPts[mPts.length - 1];
      live = metres(last, mHover);
      features.push(F({ type: "LineString", coordinates: [last, mHover] }, { live: 1 }));
      if (live > 0.05) features.push(F({ type: "Point", coordinates: [(last[0] + mHover[0]) / 2, (last[1] + mHover[1]) / 2] }, { label: lenText(live), live: 1 }));
    }
    if (mSnap && tool === "measure") features.push(F({ type: "Point", coordinates: mSnap.ll }, { snap: mSnap.kind }));
    map.getSource("measure").setData({ type: "FeatureCollection", features });

    let text = MEASURE_HINT;
    if (mClosed) text = `Area ${Units.area(Madar.polygonArea(mPts.map(D.toM)))} · perimeter ${lenText(total)}`;
    else if (mPts.length >= 1 && (mPts.length >= 2 || live > 0)) {
      const sum = total + live;
      text = `Length ${lenText(sum)} · ${fmt(sum / Madar.WALK, 1)} min walk`;
    }
    $("measure-text").textContent = text;
    $("measure-save").hidden = !canSave();
  }

  function clearMeasure() {
    mPts = []; mClosed = false; mHover = null; mSnap = null;
    if (map.getSource("measure")) map.getSource("measure").setData({ type: "FeatureCollection", features: [] });
    $("measure-text").textContent = MEASURE_HINT;
    $("measure-save").hidden = true;
  }
  $("measure-clear").addEventListener("click", clearMeasure);

  // --- Saved measurements ------------------------------------------------------------------------------------------
  // "Save" keeps the finished shape (an area, or a line of 2+ points) on the map in its own colour and lists it
  // under the measure bar, so several can be compared. Kept in this browser between visits.
  const SAVE_COLOURS = ["#2F6FED", "#C2409A", "#12A39A", "#E07B00", "#6B4FD8", "#3E8E3E", "#16181B", "#B5452B"];
  const SAVE_KEY = "madar.measures.v1";
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(SAVE_KEY) || "[]").filter((m) => m && Array.isArray(m.pts)); } catch (e) { saved = []; }
  const keepSaved = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(saved)); } catch (e) { /* private window: keep in memory only */ } };
  const canSave = () => mClosed || mPts.length >= 2;
  const nextLetter = () => { for (let i = 0; ; i++) { const n = i < 26 ? String.fromCharCode(65 + i) : `M${i + 1}`; if (!saved.some((m) => m.name === n)) return n; } };
  const nextColour = () => SAVE_COLOURS.find((c) => !saved.some((m) => m.c === c)) || SAVE_COLOURS[saved.length % SAVE_COLOURS.length];

  function shapeNumbers(m) {
    const ring = m.closed ? [...m.pts, m.pts[0]] : m.pts;
    let length = 0;
    for (let i = 1; i < ring.length; i++) length += metres(ring[i - 1], ring[i]);
    return { length, area: m.closed ? Madar.polygonArea(m.pts.map(D.toM)) : 0 };
  }

  function saveMeasure() {
    if (!canSave()) return;
    saved.push({ name: nextLetter(), c: nextColour(), closed: mClosed, pts: mPts.slice() });
    keepSaved();
    clearMeasure();
    drawSaved();
  }
  $("measure-save").addEventListener("click", saveMeasure);

  function drawSaved() {
    const F = (geometry, properties) => ({ type: "Feature", properties, geometry });
    const features = [];
    for (const m of saved) {
      const n = shapeNumbers(m);
      const ring = m.closed ? [...m.pts, m.pts[0]] : m.pts;
      features.push(F({ type: "LineString", coordinates: ring }, { c: m.c }));
      let at;
      if (m.closed) {
        features.push(F({ type: "Polygon", coordinates: [ring] }, { c: m.c }));
        at = [m.pts.reduce((a, p) => a + p[0], 0) / m.pts.length, m.pts.reduce((a, p) => a + p[1], 0) / m.pts.length];
      } else at = m.pts[Math.floor((m.pts.length - 1) / 2)].map((v, k) => (v + m.pts[Math.ceil((m.pts.length - 1) / 2)][k]) / 2);
      features.push(F({ type: "Point", coordinates: at }, { c: m.c, label: `${m.name} · ${m.closed ? Units.area(n.area) : lenText(n.length)}` }));
    }
    if (map.getSource("measure-saved")) map.getSource("measure-saved").setData({ type: "FeatureCollection", features });
    renderSavedList();
  }

  function renderSavedList() {
    const box = $("measure-list");
    box.hidden = tool !== "measure" || !saved.length;
    if (box.hidden) return;
    const ref = saved.find((m) => m.closed), refN = ref && shapeNumbers(ref);
    const refLine = saved.find((m) => !m.closed), refL = refLine && shapeNumbers(refLine);
    const rows = saved.map((m, i) => {
      const n = shapeNumbers(m);
      let cmp = "";
      if (m.closed && ref && ref !== m && refN.area > 0) cmp = `${fmt(n.area / refN.area, 2)}× ${esc(ref.name)}`;
      if (!m.closed && refLine && refLine !== m && refL.length > 0) cmp = `${fmt(n.length / refL.length, 2)}× ${esc(refLine.name)}`;
      const main = m.closed ? `${Units.area(n.area)} <small>${Units.land(n.area)}</small>` : lenText(n.length);
      const sub = m.closed ? `perimeter ${lenText(n.length)}` : `${fmt(n.length / Madar.WALK, 1)} min walk`;
      return `<li data-i="${i}">
        <span class="sw" style="background:${m.c}"></span>
        <input class="nm" value="${esc(m.name)}" maxlength="24" aria-label="Name" spellcheck="false" />
        <span class="val"><b>${main}</b><span>${sub}</span></span>
        <span class="cmp">${cmp}</span>
        <button type="button" class="go" title="Zoom to it" aria-label="Zoom to ${esc(m.name)}"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
        <button type="button" class="del" title="Delete" aria-label="Delete ${esc(m.name)}">×</button>
      </li>`;
    }).join("");
    box.innerHTML = `<div class="mh"><b>Saved measurements</b><span>${saved.length}</span></div><ul>${rows}</ul>
      <div class="mf"><button type="button" class="btn" id="msaved-copy">Copy table</button><button type="button" class="btn" id="msaved-clear">Delete all</button></div>`;
  }
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

  $("measure-list").addEventListener("click", (e) => {
    const li = e.target.closest("li"), i = li ? +li.dataset.i : -1;
    if (e.target.closest(".del")) { saved.splice(i, 1); keepSaved(); drawSaved(); return; }
    if (e.target.closest(".go")) {
      const b = new maplibregl.LngLatBounds();
      saved[i].pts.forEach((p) => b.extend(p));
      map.fitBounds(b, { padding: 160, maxZoom: 18, duration: reduce ? 0 : 700 });
      return;
    }
    if (e.target.id === "msaved-clear") { saved = []; keepSaved(); drawSaved(); return; }
    if (e.target.id === "msaved-copy") {
      const lu = Units.st.sys === "imperial" ? "ft" : "m", lf = Units.st.sys === "imperial" ? Units.FT : 1;
      const lines = [`Name\tType\tArea (${Units.areaUnit()})\tArea (${Units.landUnit()})\tPerimeter / length (${lu})`];
      for (const m of saved) {
        const n = shapeNumbers(m);
        lines.push([m.name, m.closed ? "Area" : "Line", m.closed ? Math.round(Units.areaValue(n.area)) : "", m.closed ? Units.landValue(n.area).toFixed(2) : "", Math.round(n.length * lf)].join("\t"));
      }
      navigator.clipboard.writeText(lines.join("\n")).then(() => toast("Copied. Paste it into Excel or your report."), () => toast("Couldn't copy."));
    }
  });
  $("measure-list").addEventListener("change", (e) => {
    if (!e.target.classList.contains("nm")) return;
    const m = saved[+e.target.closest("li").dataset.i];
    m.name = e.target.value.trim() || m.name;
    keepSaved(); drawSaved();
  });
  $("measure-list").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("nm")) e.target.blur(); e.stopPropagation(); });

  map.on("mousemove", (e) => {
    if (tool !== "measure") return;
    const hit = snapPoint(e);
    mSnap = hit.kind ? hit : null;
    mHover = hit.ll;
    if (!mFrame) mFrame = requestAnimationFrame(() => { mFrame = null; drawMeasure(); });
  });
  map.on("mouseout", () => { if (tool === "measure") { mHover = null; mSnap = null; drawMeasure(); } });

  function setTool(t) {
    tool = t;
    document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    $("measure-pill").hidden = t !== "measure";
    map.getCanvas().style.cursor = t === "measure" ? "crosshair" : "";
    if (t === "measure") map.doubleClickZoom.disable(); else { map.doubleClickZoom.enable(); clearMeasure(); }
    for (const id of ["msaved-fill", "msaved-line", "msaved-labels"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", t === "measure" ? "visible" : "none");
    renderSavedList();
  }
  document.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

  // --- View, compass, zoom, right panel ----------------------------------------------------------------------------
  document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
    state.view = b.dataset.view;
    document.querySelectorAll("[data-view]").forEach((x) => x.classList.toggle("on", x === b));
    map.easeTo(state.view === "2d" ? { pitch: 0, bearing: 0, duration: 900 } : { pitch: START.pitch, bearing: START.bearing, duration: 900 });
  }));
  map.on("rotate", () => { $("compass").firstElementChild.style.transform = `rotate(${-map.getBearing()}deg)`; });
  $("compass").addEventListener("click", () => map.easeTo({ bearing: 0, duration: 700 }));
  $("zoom-in").addEventListener("click", () => map.zoomIn());
  $("zoom-out").addEventListener("click", () => map.zoomOut());
  $("home").addEventListener("click", (e) => { e.preventDefault(); map.flyTo({ ...START, center: state.ll, duration: reduce ? 0 : 1600 }); });
  const setRight = () => {
    document.body.classList.toggle("right-hidden", state.rightHidden);
    $("toggle-right").setAttribute("aria-pressed", String(state.rightHidden));
    $("toggle-right").title = state.rightHidden ? "Show the right panel" : "Hide the right panel for a bigger map";
  };
  $("toggle-right").addEventListener("click", () => { state.rightHidden = !state.rightHidden; setRight(); save(); });
  $("more").addEventListener("click", () => {
    const open = $("all").hidden;
    $("all").hidden = !open;
    $("more").textContent = open ? "Fewer places" : "All places";
    $("more").setAttribute("aria-expanded", String(open));
  });

  // --- Search -------------------------------------------------------------------------------------------------------
  const search = $("search"), results = $("results");
  let hits = [], sel = -1;
  function findHits(q) {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    const out = [];
    for (const d of D.districts) if ((d.en && d.en.toLowerCase().includes(t)) || (d.ar && d.ar.includes(q.trim()))) out.push({ name: d.en || d.ar, kind: "District", ll: d.ll });
    for (const p of D.places) {
      if (out.length >= 9) break;
      if (p.name && p.name.toLowerCase().includes(t)) out.push({ name: p.name, kind: Madar.GROUPS[p.group].one, ll: p.ll });
    }
    return out.slice(0, 9);
  }
  function showHits() {
    results.replaceChildren(...hits.map((h, i) => {
      const li = el("li", { role: "option", "aria-selected": String(i === sel) });
      li.append(document.createTextNode(h.name), el("span", {}, h.kind));
      li.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); });
      return li;
    }));
    results.hidden = !hits.length;
  }
  function pick(i) {
    const h = hits[i];
    if (!h) return;
    search.value = h.name;
    results.hidden = true;
    search.blur();
    map.flyTo({ center: h.ll, zoom: Math.max(map.getZoom(), 15), duration: reduce ? 0 : 1800 });
    moveTo(h.ll, false);
  }
  search.addEventListener("input", () => { hits = findHits(search.value); sel = hits.length ? 0 : -1; showHits(); });
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(hits.length - 1, sel + 1); showHits(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); showHits(); e.preventDefault(); }
    if (e.key === "Enter") pick(sel);
    if (e.key === "Escape") { results.hidden = true; search.blur(); }
  });
  search.addEventListener("blur", () => setTimeout(() => (results.hidden = true), 120));

  // --- Ask -----------------------------------------------------------------------------------------------------------
  let pins = [];
  function clearFocus() {
    pins.forEach((p) => p.remove());
    pins = [];
    if (focus && focus.buildings) for (const id of focus.buildings) map.setFeatureState({ source: "b", id }, { hl: false });
    focus = null;
    applyLayers();
  }
  function applyFocus(show) {
    clearFocus();
    if (!show) return;
    if (show.buildings && show.buildings.length) {
      focus = { buildings: show.buildings };
      for (const id of show.buildings) map.setFeatureState({ source: "b", id }, { hl: true });
    } else if (show.places && show.places.length) {
      focus = { quiet: true };
    }
    if (show.greens && !state.layers.green) { state.layers.green = true; renderLayers(); }
    applyLayers();
    const list = (show.places || []).map((id) => D.places[id]).filter(Boolean)
      .map((p) => ({ p, d: Math.hypot(...D.toM(p.ll).map((v, i) => v - area.centre[i])) })).sort((a, b) => a.d - b.d).slice(0, 12);
    list.forEach(({ p }, i) => {
      const pin = el("div", { class: "pin" });
      pin.style.animationDelay = reduce ? "0s" : `${i * 70}ms`;
      const bub = el("div", { class: "bub" });
      const ic = el("span", { class: "ic" }, String.fromCharCode(65 + i));
      ic.style.background = ICON[p.group];
      bub.append(ic, document.createTextNode(p.name || `Unnamed ${Madar.GROUPS[p.group].one}`));
      pin.append(bub, el("div", { class: "stem" }), el("div", { class: "foot" }));
      pins.push(new maplibregl.Marker({ element: pin, anchor: "bottom" }).setLngLat(p.ll).addTo(map));
    });
    if (show.flyTo) map.flyTo({ center: show.flyTo, zoom: Math.max(map.getZoom(), 15.5), duration: reduce ? 0 : 1400 });
  }

  function runAsk(q) {
    $("ask-input").value = q;
    const form = $("ask-form");
    form.classList.add("thinking");
    setTimeout(() => {
      form.classList.remove("thinking");
      const ans = Madar.ask(D, area.centre, radius, q);
      if (ans.show && ans.show.radius && Math.abs(ans.show.radius - radius) > 1) {
        const min = ans.show.radius / Madar.WALK;
        if (min >= 2 && min <= 20) setMinutes(min, true);
      }
      renderAnswer(ans, q);
      setTimeout(() => applyFocus(ans.show), reduce ? 0 : 340);
    }, reduce ? 0 : 260);
  }

  let lastAsk = null;
  function renderAnswer(ans, q) {
    lastAsk = q;
    const box = $("answer");
    const h = el("div", { class: "h" }, ans.title);
    h.append(el("i", {}, ans.notUnderstood ? "" : "from the map data"));
    const nums = el("div", { class: "nums" });
    for (const n of ans.nums) {
      const d = el("div");
      d.append(el("b", {}, n.value), el("span", {}, n.label));
      nums.append(d);
    }
    const src = el("div", { class: "src" });
    for (const s of ans.sources) src.append(el("span", {}, s));
    const acts = el("div", { class: "acts" });
    if (!ans.notUnderstood) {
      const copy = el("button", { type: "button", class: "btn dark" }, "Copy for report");
      copy.addEventListener("click", () => {
        const text = `${ans.title}: ${ans.nums.map((n) => `${n.value} ${n.label}`).join("; ")}. ${ans.text} Sources: ${ans.sources.join("; ")}.`;
        navigator.clipboard.writeText(text).then(() => toast("Copied. Paste it into your report."), () => toast("Couldn't copy: select the text instead."));
      });
      const diagram = el("button", { type: "button", class: "btn" }, "Make diagram");
      diagram.addEventListener("click", () => { setTool("walk"); Diagram.show(ans.title); });
      acts.append(copy, diagram);
    }
    const close = el("button", { type: "button", class: "btn" }, "Clear");
    close.addEventListener("click", () => { box.hidden = true; $("chips").hidden = false; clearFocus(); $("ask-input").value = ""; });
    acts.append(close);
    box.replaceChildren(h, ...(ans.nums.length ? [nums] : []), el("p", {}, ans.text), ...(ans.sources.length ? [src] : []), acts);
    box.hidden = false;
    box.style.animation = "none";
    void box.offsetWidth; // restart the entrance animation for each answer
    box.style.animation = "";
    $("chips").hidden = true;
  }
  $("ask-form").addEventListener("submit", (e) => { e.preventDefault(); const q = $("ask-input").value.trim(); if (q) runAsk(q); });
  $("chips").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => runAsk(b.textContent)));
  document.addEventListener("keydown", (e) => {
    const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName);
    if (e.key === "/" && !typing) { e.preventDefault(); $("ask-input").focus(); }
    if (e.key === "Enter" && !typing && tool === "measure" && canSave()) saveMeasure();
    if (e.key === "Escape" && tool === "measure") { if (mPts.length) clearMeasure(); else setTool("walk"); }
    if (e.key === "Escape" && !$("export-menu").hidden) toggleMenu(false);
  });

  // --- Exports -------------------------------------------------------------------------------------------------------
  const fileBase = () => {
    const district = nearestDistrict(area.centre) || "Abu Dhabi";
    return `Madar ${district} ${state.minutes}min ${new Date().toISOString().slice(0, 10)}`.replace(/[\\/:*?"<>|']/g, "");
  };
  /** All exports go through Save.file (a "Save as" window where the browser has one). */
  function download(name, data) { return Save.file(name, () => data); }
  function toggleMenu(open) {
    $("export-menu").hidden = !open;
    $("export").setAttribute("aria-expanded", String(open));
  }
  $("export").addEventListener("click", (e) => { e.stopPropagation(); toggleMenu($("export-menu").hidden); });
  document.addEventListener("click", (e) => { if (!$("export-menu").contains(e.target)) toggleMenu(false); });
  $("export-menu").querySelectorAll("[data-export]").forEach((b) => b.addEventListener("click", async () => {
    toggleMenu(false);
    const full = Madar.catchment(D, area.centre, radius, { green: true });
    const kind = b.dataset.export;
    const done = (result, text) => { if (result !== "cancelled") toast(text); };
    try {
      if (kind === "dxf") {
        done(await Save.file(`${fileBase()}.dxf`, () => Madar.toDxf(D, full)), `DXF saved: ${fmt(full.count)} buildings extruded to their height, metres, circle centre at 0,0.`);
      } else if (kind === "csv") {
        done(await Save.file(`${fileBase()}.csv`, () => Madar.toCsv(D, full)), `CSV saved: ${fmt(full.count)} buildings, one per row.`);
      } else {
        const result = await Save.file(`${fileBase()}.3dm`, () => { toast("Preparing the Rhino file…"); return Export3dm.build(D, full); });
        done(result, `3dm saved: ${fmt(full.count)} closed buildings on layers by use, metres.`);
      }
    } catch (err) {
      toast(err.message || "Couldn't save the file.");
    }
  }));

  $("diagram").addEventListener("click", () => { setTool("walk"); Diagram.show(); });
  $("m-diagram").addEventListener("click", () => { setTool("walk"); Diagram.show(); });

  // Phone layout: keep the circle visible above the bottom sheet (mobile.js sends its height).
  window.addEventListener("madar:sheet", (e) => {
    if (!e.detail.final) return;
    map.easeTo({ padding: { top: e.detail.height ? 60 : 0, bottom: e.detail.height, left: 0, right: 0 }, duration: reduce ? 0 : 400 });
  });

  // --- Start ----------------------------------------------------------------------------------------------------------
  setSlider();
  setRight();
  renderLayers();
  if (reduce) $("intro").hidden = true;
})();
