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
    $("walk-m").textContent = `${fmt(radius)} m`;
    countTo($("people"), a.people, (v) => (v >= 10000 ? `${fmt(v / 1000, 1)}k` : fmt(v)));
    $("people-sub").textContent = `≈ ${fmt(a.density)} people per hectare · ${fmt(a.count)} buildings · FAR ${fmt(a.far, 2)}`;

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
      li.append(ic, nm, el("span", { class: "ds" }, n ? `${fmt(n.dist)} m` : "–"));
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

  function buildingColour() {
    if (focus && focus.buildings) return ["case", lit, focus.colour || useColour, CLAY];
    if (focus && focus.quiet) return ["case", inside, "#FFFFFF", CLAY]; // let the answer's pins stand out
    if (state.layers.height) return ["case", inside, heightColour, CLAY];
    if (state.layers.landuse) return ["case", inside, useColour, CLAY];
    return ["case", inside, "#FFFFFF", CLAY];
  }

  map.on("load", () => {
    // Quiet the basemap: our own clay buildings replace its flat ones; water in the mood-board blue.
    for (const layer of map.getStyle().layers) {
      if (/building/.test(layer.id)) map.setLayoutProperty(layer.id, "visibility", "none");
      if (layer.type === "background") map.setPaintProperty(layer.id, "background-color", "#EAEBEC");
      if (layer.type === "fill" && /water/.test(layer.id)) map.setPaintProperty(layer.id, "fill-color", "#D3E2EA");
      if (layer.type === "fill" && /park|landcover|landuse/.test(layer.id)) map.setPaintProperty(layer.id, "fill-opacity", 0.25);
    }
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
  });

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
      ringLabel.getElement().textContent = `${fmt(radius)} m · ${state.minutes} min`;
      ringLabel.setLngLat(D.toLL([c[0], c[1] - radius]));
    }
    area = Madar.catchment(D, c, radius, { green: full && !light });
    if (map.getLayer("bld")) paintInside(area);
    const now = performance.now();
    if (!light || now - lastPanels > 120) { lastPanels = now; renderPanels(area); }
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
      el("span", {}, `${b.floors} floors · ${fmt(b.height)} m (${b.heightSource})`),
      el("span", {}, `${fmt(b.area)} m² footprint`),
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
  const MEASURE_HINT = "Click points to measure · snaps to building corners (Shift = free) · click the first point to close an area";
  let mPts = [], mClosed = false, mHover = null, mSnap = null, mFrame = null;
  const lenText = (m) => (m < 100 ? `${fmt(m, 1)} m` : m < 10000 ? `${fmt(m)} m` : `${fmt(m / 1000, 2)} km`);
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
    if (mClosed) text = `Area ${fmt(Madar.polygonArea(mPts.map(D.toM)))} m² · perimeter ${lenText(total)}`;
    else if (mPts.length >= 1 && (mPts.length >= 2 || live > 0)) {
      const sum = total + live;
      text = `Length ${lenText(sum)} · ${fmt(sum / Madar.WALK, 1)} min walk`;
    }
    $("measure-text").textContent = text;
  }

  function clearMeasure() {
    mPts = []; mClosed = false; mHover = null; mSnap = null;
    if (map.getSource("measure")) map.getSource("measure").setData({ type: "FeatureCollection", features: [] });
    $("measure-text").textContent = MEASURE_HINT;
  }
  $("measure-clear").addEventListener("click", clearMeasure);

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

  function renderAnswer(ans, q) {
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
      diagram.addEventListener("click", () => makeDiagram(ans.title));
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
    if (e.key === "Escape" && tool === "measure") { if (mPts.length) clearMeasure(); else setTool("walk"); }
    if (e.key === "Escape" && !$("export-menu").hidden) toggleMenu(false);
  });

  // --- Exports -------------------------------------------------------------------------------------------------------
  const fileBase = () => {
    const district = nearestDistrict(area.centre) || "Abu Dhabi";
    return `Madar ${district} ${state.minutes}min ${new Date().toISOString().slice(0, 10)}`.replace(/[\\/:*?"<>|']/g, "");
  };
  function download(name, data, type) {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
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
    if (kind === "dxf") {
      download(`${fileBase()}.dxf`, Madar.toDxf(D, full), "application/dxf");
      toast(`DXF saved: ${fmt(full.count)} buildings extruded to their height, metres, circle centre at 0,0.`);
    } else if (kind === "csv") {
      download(`${fileBase()}.csv`, Madar.toCsv(D, full), "text/csv");
      toast(`CSV saved: ${fmt(full.count)} buildings, one per row.`);
    } else {
      toast("Preparing the Rhino file…");
      try {
        const bytes = await Export3dm.build(D, full);
        download(`${fileBase()}.3dm`, new Blob([bytes], { type: "application/octet-stream" }));
        toast(`3dm saved: ${fmt(full.count)} closed buildings on layers by use, metres.`);
      } catch (err) {
        toast(err.message || "Couldn't build the 3dm file.");
      }
    }
  }));

  /** Saves the current view as a PNG with title, key numbers, legend, north arrow and sources. */
  function makeDiagram(title) {
    map.once("render", () => {
      const src = map.getCanvas();
      const k = src.width / src.clientWidth;
      const c = document.createElement("canvas");
      c.width = src.width; c.height = src.height;
      const g = c.getContext("2d");
      g.drawImage(src, 0, 0);
      const s = (v) => v * k;
      const font = (w, px) => `${w} ${s(px)}px Inter, system-ui, sans-serif`;
      const round = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
      // Title card.
      g.fillStyle = "rgba(255,255,255,0.96)";
      round(s(24), s(24), s(380), s(176), s(20));
      g.fillStyle = "#16181B";
      g.font = font(600, 20);
      g.fillText(title || `${state.minutes}-minute walk`, s(44), s(62), s(340));
      g.font = font(400, 13);
      g.fillStyle = "#6B7077";
      const district = nearestDistrict(area.centre);
      g.fillText(`${district ? district + ", " : ""}Abu Dhabi · ${fmt(radius)} m radius`, s(44), s(86));
      g.fillStyle = "#16181B";
      g.font = font(300, 40);
      g.fillText(fmt(area.people), s(44), s(140));
      g.font = font(400, 13);
      g.fillStyle = "#6B7077";
      g.fillText(`residents · ${fmt(area.count)} buildings · FAR ${fmt(area.far, 2)}`, s(44), s(166));
      // Legend: each item as wide as its text.
      const items = Object.entries(Madar.USE).map(([key, u]) => ({ u, text: `${u.label} ${fmt(area.mix[key] * 100)}%` }));
      g.font = font(500, 12);
      const widths = items.map((it) => g.measureText(it.text).width + s(18 + 22));
      g.fillStyle = "rgba(255,255,255,0.96)";
      round(s(24), c.height - s(24) - s(40), s(32) + widths.reduce((x, w) => x + w, 0), s(40), s(14));
      let lx = s(40);
      items.forEach((it, i) => {
        const y = c.height - s(24) - s(20);
        g.fillStyle = it.u.colour;
        g.fillRect(lx, y - s(6), s(12), s(12));
        g.fillStyle = "#16181B";
        g.fillText(it.text, lx + s(18), y + s(4));
        lx += widths[i];
      });
      // North arrow.
      const nx = c.width - s(56), ny = s(60);
      g.save();
      g.translate(nx, ny);
      g.rotate((-map.getBearing() * Math.PI) / 180);
      g.fillStyle = "#16181B";
      g.beginPath(); g.moveTo(0, -s(18)); g.lineTo(s(8), s(8)); g.lineTo(0, s(3)); g.lineTo(-s(8), s(8)); g.closePath(); g.fill();
      g.font = font(600, 11);
      g.textAlign = "center";
      g.fillText("N", 0, s(24));
      g.restore();
      // Sources.
      g.font = font(400, 11);
      g.fillStyle = "rgba(22,24,27,0.7)";
      g.textAlign = "right";
      g.fillText(`Data: Overture Maps, © OpenStreetMap contributors, WorldPop 2025 · ${map.getPitch() > 5 ? "3D view, not to scale" : "plan view"} · Madar`, c.width - s(24), c.height - s(28));
      c.toBlob((blob) => { download(`${fileBase()} diagram.png`, blob); toast("Diagram saved as PNG."); });
    });
    map.triggerRepaint();
  }
  $("diagram").addEventListener("click", () => makeDiagram());

  // --- Start ----------------------------------------------------------------------------------------------------------
  setSlider();
  setRight();
  renderLayers();
  if (reduce) $("intro").hidden = true;
})();
