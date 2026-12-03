/*
 * climate-ui.js: Climate mode. Shadows on the map for any month and hour, shade on the streets
 * (now or over the whole day), "feels like" in the sun and in the shade, the coolest walking route
 * to the nearest mosque / school / clinic / park, a heat-stress calendar and the wind rose.
 * Maths in climate.js; weather in data/climate.js. app.js passes what it owns through ClimateUI.init(ctx).
 */
const ClimateUI = (() => {
  let ctx = null, open = false;
  const W = window.MADAR_CLIMATE;
  const $ = (id) => document.getElementById(id);
  const fmt = (n, dp = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const SHADE = "#3B8F8A", SUNNY = "#F2994A";
  const st = { month: 6, hour: 15, day: false, dest: "school", season: "all", layers: { shadows: true, sunhours: false, wind: true, sunpath: true } };
  try { Object.assign(st, JSON.parse(localStorage.getItem("madar-climate") || "{}"), { day: false }); } catch (e) { /* ignore */ }
  const remember = () => { try { localStorage.setItem("madar-climate", JSON.stringify(st)); } catch (e) { /* fine */ } };

  let currentKey = "";
  let streets = null, streetsKey = "", shadow = null, routes = null, day = null, dayKey = "";
  let windStats = null, windBusy = false, windProgress = 0, sunRes = null, sunKey = "", sunBusy = 0;
  const hourIdx = () => Math.round(st.hour) % 24;
  const diag = { wind: false, sun: false, onChange: null }; // Diagram mode asks for wind / sun hours while Climate is closed
  const windWanted = () => (open && st.layers.wind) || diag.wind;
  const sunWanted = () => (open && st.layers.sunhours) || diag.sun;
  const clock = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); const pm = hh >= 12; return `${((hh + 11) % 12) + 1}${mm ? ":" + String(mm).padStart(2, "0") : ""} ${pm ? "pm" : "am"}`; };

  // --- Calculations -----------------------------------------------------------------------------------
  function ensureStreets() {
    const a = ctx.area(), key = `${a.centre.map((v) => v.toFixed(0))}|${ctx.radius().toFixed(0)}`;
    if (key !== streetsKey) { streets = Climate.streets(ctx.D, a.centre, ctx.radius()); streetsKey = key; dayKey = ""; }
  }
  function compute() {
    ensureStreets();
    const a = ctx.area(), s = Climate.sun(st.month, st.hour);
    shadow = Climate.shadows(ctx.D, a.centre, ctx.radius(), s);
    shadow.sun = s;
    shadow.share = s.up ? Climate.shadeShare(streets.points, shadow.index) : 1;
    const dest = Madar.nearest(ctx.D, st.dest, a.centre);
    routes = dest && s.up ? { dest, ...Climate.route(streets.net, a.centre, dest.place.m, shadow.index) } : dest ? { dest } : null;
    if (st.day) {
      const k = `${streetsKey}|${st.month}`;
      if (k !== dayKey) { day = Climate.dayShade(ctx.D, a.centre, ctx.radius(), st.month, streets.points); dayKey = k; }
    }
    computeWind();
    computeSunHours();
    ClimateFX.sunPath({ on: open && st.layers.sunpath, month: st.month, hour: st.day ? -1 : st.hour });
  }

  // Wind: the typical direction for this month and hour (to 15°) sets up a simulation around the circle.
  function computeWind() {
    const m = st.month - 1, h = hourIdx(), dir = Math.round(W.dir[m][h] / 15) * 15 % 360;
    const c = ctx.area().centre, r = ctx.radius();
    const key = `${c.map((v) => v.toFixed(0))}|${r.toFixed(0)}|${dir}`;
    ClimateFX.wind({
      on: windWanted(), key, speed: W.wind[m][h],
      build: () => Wind.grid(ctx.D, c, r, dir, document.body.classList.contains("mobile") ? 170 : 220),
      onUpdate: (w) => {
        windBusy = !w.done && w.progress < 1; windProgress = w.progress;
        windStats = w.ux && streets ? { ...Wind.streetStats(w.grid, w.ux, w.uy, streets.points), dir: w.grid.dir } : null;
        if (open) renderWind();
        if (diag.wind && diag.onChange) diag.onChange();
      },
    });
  }
  function computeSunHours() {
    if (!sunWanted()) return;
    ensureStreets();
    const c = ctx.area().centre, r = ctx.radius();
    const key = `${c.map((v) => v.toFixed(0))}|${r.toFixed(0)}|${st.month}`;
    if (key === sunKey) return;
    sunKey = key; sunBusy = 0.01;
    ClimateFX.sunHours({
      c, r, month: st.month, points: streets.points,
      progress: (p) => { sunBusy = Math.max(0.01, p); renderSun(); },
      done: (res) => { sunRes = res; sunBusy = 0; drawSunHours(); renderSun(); if (diag.sun && diag.onChange) diag.onChange(); },
    });
    renderSun();
  }

  // --- Map ---------------------------------------------------------------------------------------------
  const empty = { type: "FeatureCollection", features: [] };
  function addLayers() {
    const { map } = ctx;
    if (map.getSource("cl-shadows")) return;
    map.addSource("cl-shadows", { type: "geojson", data: empty });
    const blank = document.createElement("canvas"); blank.width = blank.height = 1;
    map.addSource("cl-sunhours", { type: "image", url: blank.toDataURL(), coordinates: [[54.3, 24.5], [54.31, 24.5], [54.31, 24.49], [54.3, 24.49]] });
    map.addSource("cl-day", { type: "geojson", data: empty });
    map.addSource("cl-routes", { type: "geojson", data: empty });
    map.addLayer({ id: "cl-shadows", type: "fill", source: "cl-shadows", paint: { "fill-color": "#6F7783", "fill-opacity": 0.38, "fill-antialias": false } }, "circle-fill");
    map.addLayer({ id: "cl-sunhours", type: "raster", source: "cl-sunhours", layout: { visibility: "none" }, paint: { "raster-opacity": 0.95, "raster-fade-duration": 0 } }, "cl-shadows");
    map.addLayer({ id: "cl-day", type: "circle", source: "cl-day", paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 1.2, 17, 3.5],
      "circle-color": ["interpolate", ["linear"], ["get", "s"], 0, SUNNY, 0.35, "#F7C873", 0.6, "#9DD0C1", 1, SHADE],
    } }, "bld");
    // Routes sit under the basemap's names, so street labels stay on top.
    const names = map.getStyle().layers.find((l) => l.type === "symbol" && l.source === "openmaptiles")?.id;
    map.addLayer({ id: "cl-route-short", type: "line", source: "cl-routes", filter: ["==", ["get", "k"], "short"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#6B7077", "line-width": 3, "line-dasharray": [1.2, 1.4] } }, names);
    map.addLayer({ id: "cl-route-cool", type: "line", source: "cl-routes", filter: ["==", ["get", "k"], "cool"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": SHADE, "line-width": 5 } }, names);
    map.addLayer({ id: "cl-dest", type: "circle", source: "cl-routes", filter: ["==", ["get", "k"], "dest"], paint: { "circle-radius": 8, "circle-color": "#fff", "circle-stroke-width": 3, "circle-stroke-color": SHADE } }, names);
  }
  function draw() {
    const { map, D } = ctx;
    addLayers();
    const LL = (pts) => pts.map(D.toLL);
    const showShadows = open && !st.day && st.layers.shadows;
    map.getSource("cl-shadows").setData(showShadows && shadow ? { type: "FeatureCollection", features: shadow.pieces.map((p) => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [LL(p.concat([p[0]]))] } })) } : empty);
    // Streets coloured by shade: over the whole day (share of hours), or at this time (in shade or in the sun).
    let shareOf = null;
    if (open && st.layers.sunhours) shareOf = null;
    else if (open && st.day && day) shareOf = (p, i) => day.share[i];
    else if (open && !st.day && st.layers.shadows && shadow && shadow.sun.up) shareOf = (p) => (Climate.shaded(shadow.index, p[0], p[1]) ? 1 : 0);
    if (map.getLayer("cl-day")) map.setPaintProperty("cl-day", "circle-opacity", st.layers.wind ? 0.45 : 1);
    map.getSource("cl-day").setData(shareOf ? { type: "FeatureCollection", features: streets.points.map((p, i) => ({ type: "Feature", properties: { s: shareOf(p, i) }, geometry: { type: "Point", coordinates: D.toLL(p) } })) } : empty);
    const f = [];
    if (open && routes) {
      if (routes.shortest) f.push({ type: "Feature", properties: { k: "short" }, geometry: { type: "LineString", coordinates: LL(routes.shortest.line) } });
      if (routes.coolest) f.push({ type: "Feature", properties: { k: "cool" }, geometry: { type: "LineString", coordinates: LL(routes.coolest.line) } });
      f.push({ type: "Feature", properties: { k: "dest" }, geometry: { type: "Point", coordinates: routes.dest.place.ll } });
    }
    map.getSource("cl-routes").setData({ type: "FeatureCollection", features: f });
    drawSunHours();
  }
  function drawSunHours() {
    const { map } = ctx;
    if (!map.getSource("cl-sunhours")) return;
    addLayers();
    const on = sunWanted() && sunRes && !sunBusy && sunKey.endsWith(`|${st.month}`);
    if (on && map.__madarSun !== sunRes.url) { map.getSource("cl-sunhours").updateImage({ url: sunRes.url, coordinates: sunRes.coordinates }); map.__madarSun = sunRes.url; }
    map.setLayoutProperty("cl-sunhours", "visibility", on ? "visible" : "none");
  }

  // --- Panel ---------------------------------------------------------------------------------------------
  function render() {
    const s = shadow.sun, m = st.month - 1, hr = Math.round(st.hour) % 24;
    // Shade on walkways.
    if (st.day && day) {
      const avg = day.share.reduce((x, y) => x + y, 0) / Math.max(1, day.share.length);
      $("cl-shade").textContent = `${fmt(avg * 100)}%`;
      $("cl-shade-sub").textContent = `of daylight hours, averaged over streets and paths · 21 ${MONTHS[m]}, ${day.hours.length} hours`;
    } else {
      $("cl-shade").textContent = s.up ? `${fmt(shadow.share * 100)}%` : "–";
      $("cl-shade-sub").textContent = s.up ? `of streets and paths in the circle · sun ${fmt(s.altitude)}° high, from the ${Climate.compass(s.azimuth)}` : "The sun is down at this hour";
    }
    $("cl-shade-key").innerHTML = st.day
      ? `<span style="--c:${SUNNY}">sunny all day</span><span style="--c:#F7C873">some shade</span><span style="--c:#9DD0C1">mostly shaded</span><span style="--c:${SHADE}">shaded all day</span>`
      : s.up ? `<span style="--c:${SHADE}">street in shade</span><span style="--c:${SUNNY}">street in the sun</span><span style="--c:#6F7783">building shadow</span>` : "";
    $("cl-when").textContent = st.day ? `21 ${MONTHS[m]} · all day` : `21 ${MONTHS[m]} · ${clock(st.hour)}`;
    document.querySelectorAll("#cl-mode button").forEach((b) => b.classList.toggle("on", (b.dataset.day === "1") === st.day));

    // Feels like.
    const uSun = W.sun[m][hr], uShade = W.shade[m][hr], sunny = s.up && W.radiation[m][hr] > 20;
    const a = Climate.stress(sunny ? uSun : uShade), b = Climate.stress(uShade);
    $("cl-air").textContent = `${Units.tempFull(W.temp[m][hr], 1)} air · ${W.rh[m][hr]}% humidity`;
    $("cl-sun-v").textContent = Units.temp(sunny ? uSun : uShade);
    $("cl-sun-l").textContent = sunny ? a.label : `${a.label} (no direct sun)`;
    $("cl-sun").style.background = a.colour + "26";
    $("cl-shade-v").textContent = Units.temp(uShade);
    $("cl-shade-l").textContent = b.label;
    $("cl-shadebox").style.background = b.colour + "26";

    // Route.
    document.querySelectorAll("#cl-dests button").forEach((x) => x.classList.toggle("on", x.dataset.g === st.dest));
    const box = $("cl-route");
    if (!routes) box.innerHTML = `<p class="cl-note">No ${Madar.GROUPS[st.dest].one} recorded nearby.</p>`;
    else if (!routes.coolest) box.innerHTML = `<p class="cl-note">${esc(routes.dest.place.name || "Unnamed " + Madar.GROUPS[st.dest].one)} · the sun is down, any route is in shade.</p>`;
    else {
      const c = routes.coolest, sh = routes.shortest, extra = c.length - sh.length;
      box.innerHTML = `<p class="cl-dest">${esc(routes.dest.place.name || "Unnamed " + Madar.GROUPS[st.dest].one)}</p>
        <div class="cl-rrow"><span class="cl-line cool"></span><b>Coolest</b><span>${Units.len(c.length)} · ${fmt(c.minutes, 0)} min</span><em>${fmt(c.shade * 100)}% shade</em></div>
        <div class="cl-rrow"><span class="cl-line short"></span><b>Shortest</b><span>${Units.len(sh.length)} · ${fmt(sh.minutes, 0)} min</span><em>${fmt(sh.shade * 100)}% shade</em></div>
        <p class="cl-note">${c.shade - sh.shade > 0.015 ? (extra > 3 ? `${Units.len(extra)} longer for ${fmt((c.shade - sh.shade) * 100)} points more shade.` : `Same length, ${fmt((c.shade - sh.shade) * 100)} points more shade.`) : "The shortest route is already the shadiest."} Along mapped streets and paths.</p>`;
    }

    // Heat calendar: highlight the chosen cell.
    document.querySelectorAll("#cl-heat i").forEach((cell) => cell.classList.toggle("on", Number(cell.dataset.m) === m && Number(cell.dataset.h) === hr && !st.day));

    // Timeline.
    const dl = Climate.daylight(st.month);
    document.querySelectorAll("#tl-months button").forEach((x, i) => x.classList.toggle("on", i === m));
    const slider = $("tl-hour");
    slider.value = st.hour;
    const p = ((st.hour - slider.min) / (slider.max - slider.min)) * 100;
    slider.parentElement.style.setProperty("--p", `${p}%`);
    $("tl-out").textContent = `${s.up ? "☀" : "☾"} ${clock(st.hour)}`;
    $("tl-rise").textContent = `sunrise ${clock(dl.rise)}`;
    $("tl-set").textContent = `sunset ${clock(dl.set)}`;
    $("timeline").classList.toggle("disabled", st.day);
    document.querySelectorAll("#cl-layers button").forEach((b) => b.classList.toggle("on", !!st.layers[b.dataset.l]));
    renderWind();
    renderSun();
  }

  // Wind card.
  const arrow = (deg, len = 13, colour = "#16181B", w = 2.2) => {
    // Points the way the wind blows TO (it comes from `deg`).
    const a = ((deg + 180) * Math.PI) / 180, dx = Math.sin(a), dy = -Math.cos(a);
    const x1 = -dx * len, y1 = -dy * len, x2 = dx * len, y2 = dy * len, hx = -dy * 0.45, hy = dx * 0.45, b = len * 0.55;
    return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}M${(x2 - dx * b + hx * b).toFixed(1)} ${(y2 - dy * b + hy * b).toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${(x2 - dx * b - hx * b).toFixed(1)} ${(y2 - dy * b - hy * b).toFixed(1)}" fill="none" stroke="${colour}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  };
  function renderWind() {
    const card = $("cl-windcard");
    if (!card) return;
    const m = st.month - 1, h = hourIdx(), dir = W.dir[m][h], v = W.wind[m][h];
    $("cl-wwhen").textContent = st.day ? `21 ${MONTHS[m]} · ${clock(h)}` : `21 ${MONTHS[m]} · ${clock(st.hour)}`;
    $("cl-wspeed").textContent = Units.speed(v);
    $("cl-warrow").innerHTML = `<circle r="18" fill="#F4F4F2"/>${arrow(dir, 11)}`;
    $("cl-wdir").innerHTML = `from the <b>${Wind.name16(dir)}</b><br><small>${W.steady[m][h] > 0.7 ? "steady" : W.steady[m][h] > 0.4 ? "fairly steady" : "changeable"}</small>`;
    const ws = windStats;
    if (!st.layers.wind) $("cl-wsub").textContent = "Open wind above the city. Switch Wind on to see how it moves through the streets.";
    else if (windBusy && !ws) $("cl-wsub").textContent = `Simulating the flow through the streets… ${fmt(windProgress * 100)}%`;
    else if (ws) $("cl-wsub").innerHTML = `Streets get <b>${fmt(ws.mean * 100)}%</b> of the open wind on average (about ${Units.speed(ws.mean * v)})${windBusy ? ` · settling ${fmt(windProgress * 100)}%` : ""}.`;
    const bar = $("cl-wbar"), keyEl = $("cl-wkey");
    if (ws && st.layers.wind) {
      const mid = Math.max(0, 1 - ws.breezy - ws.still);
      bar.hidden = false;
      bar.children[0].style.flexGrow = ws.breezy; bar.children[1].style.flexGrow = mid; bar.children[2].style.flexGrow = ws.still;
      keyEl.innerHTML = `<span style="--c:#7AD151">breezy ${fmt(ws.breezy * 100)}%</span><span style="--c:#21918C">some wind ${fmt(mid * 100)}%</span><span style="--c:#46337E">still ${fmt(ws.still * 100)}%</span>`;
    } else { bar.hidden = true; keyEl.innerHTML = ""; }
    $("cl-wgrad").style.background = Wind.GRADIENT;
    // Through the day: one arrow per hour, length by speed.
    $("cl-wmonth").textContent = `21 ${MONTHS[m]}`;
    const max = Math.max(...W.wind[m]);
    $("cl-wday").innerHTML = W.wind[m].map((sp, hh) => `<button type="button" data-h="${hh}" class="${hh === h && !st.day ? "on" : ""}" title="${clock(hh)}: ${Units.speed(sp)} from the ${Wind.name16(W.dir[m][hh])}"><svg viewBox="-14 -14 28 28">${arrow(W.dir[m][hh], 3 + (sp / max) * 9, hh === h && !st.day ? "#FFFFFF" : "#21918C", 2)}</svg></button>`).join("");
    const day = W.dir[m][15], night = W.dir[m][4];
    $("cl-wbreeze").textContent = Math.abs(((day - night + 540) % 360) - 180) > 40
      ? `Afternoons: ${Units.speed(W.wind[m][15])} from the ${Wind.name16(day)} (sea breeze). Before dawn: ${Units.speed(W.wind[m][4])} from the ${Wind.name16(night)}.`
      : `Mostly from the ${Wind.name16(day)} all day; strongest around ${clock(W.wind[m].indexOf(max))} (${Units.speed(max)}).`;
  }

  // Sun hours card.
  function renderSun() {
    const card = $("cl-suncard");
    if (!card) return;
    card.hidden = !st.layers.sunhours;
    if (card.hidden) return;
    const m = st.month - 1, dl = Climate.daylight(st.month);
    $("cl-swhen").textContent = `21 ${MONTHS[m]}`;
    $("cl-sgrad").style.background = ClimateFX.HOURS_GRADIENT;
    document.querySelectorAll("#cl-solst button").forEach((b) => b.classList.toggle("on", Number(b.dataset.m) === st.month));
    if (sunBusy || !sunRes) {
      $("cl-shours").textContent = "…";
      $("cl-ssub").textContent = `Tracing shadows every half hour… ${fmt((sunBusy || 0) * 100)}%`;
      $("cl-sopen").textContent = "";
      return;
    }
    $("cl-shours").innerHTML = `${fmt(sunRes.street, 1)}<small> h</small>`;
    $("cl-ssub").textContent = `mean hours of direct sun on streets and paths in the circle, out of ${fmt(sunRes.daylight, 1)} h of daylight (${fmt((sunRes.street / Math.max(0.1, sunRes.daylight)) * 100)}%)`;
    $("cl-sopen").textContent = `All open ground in the circle: ${fmt(sunRes.open, 1)} h. Building shadows every half hour from sunrise to sunset; trees not included.`;
  }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function buildStatic() {
    buildHeat();
    $("cl-heat").addEventListener("click", (e) => {
      const c = e.target.closest("i");
      if (!c) return;
      st.month = Number(c.dataset.m) + 1; st.hour = Number(c.dataset.h); st.day = false;
      update();
    });
    $("cl-heat-months").innerHTML = MONTHS.map((x) => `<span>${x[0]}</span>`).join("");
    drawRose();
    $("tl-months").innerHTML = MONTHS.map((x, i) => `<button type="button" data-m="${i + 1}">${x}</button>`).join("");
  }
  /** Heat-stress calendar (sun), 6 am – 7 pm; rebuilt when °C / °F changes (the hover titles). */
  function buildHeat() {
    $("cl-heat").innerHTML = W.sun.map((row, m) => row.slice(6, 20).map((u, i) =>
      `<i data-m="${m}" data-h="${i + 6}" style="background:${Climate.stress(u).colour}" title="${MONTHS[m]} ${clock(i + 6)}: feels like ${Units.tempFull(u)} in the sun"></i>`).join("")).join("");
  }
  function drawRose() {
    const r = st.season === "summer" ? W.roseSummer : st.season === "winter" ? W.roseWinter : W.rose;
    const max = Math.max(...r);
    const paths = r.map((v, i) => {
      const a = ((i * 22.5 - 90) * Math.PI) / 180, w = 0.17, len = 8 + (v / max) * 36;
      const p = (ang, rr) => `${(50 + rr * Math.cos(ang)).toFixed(1)} ${(50 + rr * Math.sin(ang)).toFixed(1)}`;
      return `<path d="M50 50L${p(a - w, len)}L${p(a + w, len)}Z" fill="${v === max ? "#16181B" : "#A9ADB4"}"><title>${["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][i]}: ${v}% of hours</title></path>`;
    }).join("");
    $("cl-rose").innerHTML = `<circle cx="50" cy="50" r="44" fill="none" stroke="#E6E7EA"/><circle cx="50" cy="50" r="24" fill="none" stroke="#E6E7EA"/>${paths}<text x="50" y="9" text-anchor="middle" font-size="8" font-family="Inter, sans-serif" fill="#6B7077">N</text>`;
    const top = r.indexOf(max);
    $("cl-wind").textContent = `${st.season === "all" ? "All year" : st.season === "summer" ? "Summer" : "Winter"}: most often from the ${["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][top]} (${max}% of hours).`;
    document.querySelectorAll("#cl-season button").forEach((b) => b.classList.toggle("on", b.dataset.s === st.season));
  }

  // --- Update loop (one calculation per frame while dragging) ------------------------------------------------
  let frame = null;
  function update() {
    if (!open) return;
    remember();
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      compute();
      draw();
      render();
    });
  }

  // --- Play the day ------------------------------------------------------------------------------------------
  let playing = null;
  function play() {
    if (playing) { cancelAnimationFrame(playing); playing = null; $("tl-play").textContent = "▶"; return; }
    const dl = Climate.daylight(st.month);
    if (st.hour >= dl.set - 0.25) st.hour = dl.rise;
    st.day = false;
    $("tl-play").textContent = "❚❚";
    let last = performance.now();
    const step = (t) => {
      st.hour = Math.min(dl.set, st.hour + ((t - last) / 1000) * 1.5); // 1.5 hours per second
      last = t;
      update();
      if (st.hour < dl.set && open) playing = requestAnimationFrame(step);
      else { playing = null; $("tl-play").textContent = "▶"; }
    };
    playing = requestAnimationFrame(step);
  }

  // --- Open / close --------------------------------------------------------------------------------------------
  function show() {
    if (!ctx || open) return;
    open = true;
    document.body.classList.add("climate");
    $("climate-panel").hidden = false;
    $("timeline").hidden = false;
    document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === "climate"));
    ctx.clearFocus();
    ctx.paintBuildings(["case", ["boolean", ["feature-state", "in"], false], "#FFFFFF", "#F1F1EF"]);
    update();
  }
  function hide() {
    if (!open) return;
    open = false;
    if (playing) play();
    document.body.classList.remove("climate");
    $("climate-panel").hidden = true;
    $("timeline").hidden = true;
    document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === "explore"));
    draw();
    ClimateFX.stop();
    ctx.paintBuildings(null);
  }

  function init(c) {
    ctx = c;
    ClimateFX.init(c);
    buildStatic();
    document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => (b.dataset.mode === "climate" ? show() : hide())));
    $("tl-months").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.month = Number(b.dataset.m); update(); } });
    $("tl-hour").addEventListener("input", (e) => { st.hour = Number(e.target.value); st.day = false; update(); });
    $("tl-play").addEventListener("click", play);
    $("cl-mode").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.day = b.dataset.day === "1"; update(); } });
    $("cl-dests").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.dest = b.dataset.g; update(); } });
    Units.onChange(() => { buildHeat(); update(); });
    $("cl-season").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.season = b.dataset.s; drawRose(); remember(); } });
    $("cl-layers").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const k = b.dataset.l;
      st.layers = { ...st.layers, [k]: !st.layers[k] };
      // Shadows and sun hours both colour the ground: one at a time.
      if (k === "shadows" && st.layers.shadows) st.layers.sunhours = false;
      if (k === "sunhours" && st.layers.sunhours) { st.layers.shadows = false; st.day = false; }
      if (!st.layers.sunhours) { ClimateFX.cancelSunHours(); sunKey = ""; sunBusy = 0; }
      update();
    });
    $("cl-wday").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.hour = Number(b.dataset.h); st.day = false; update(); } });
    $("cl-solst").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.month = Number(b.dataset.m); update(); } });
  }

  /** The circle moved or changed size (called by app.js after a full refresh). */
  function refresh() { if (open) update(); }

  /** For Diagram mode: shadow pieces (local metres) at the current month and hour, and a label. */
  function current() {
    if (!ctx) return null;
    // Diagram calls this on every camera move: only recalculate when the circle or the time changed.
    const key = `${ctx.area().centre.map((v) => v.toFixed(0))}|${ctx.radius().toFixed(0)}|${st.month}|${st.hour}`;
    if (!shadow || (!open && key !== currentKey)) { compute(); currentKey = key; }
    return { pieces: shadow.pieces, label: `Shadows, 21 ${MONTHS[st.month - 1]} ${clock(st.hour)}`, when: `21 ${MONTHS[st.month - 1]}, ${clock(st.hour)}`, share: shadow.share, sun: shadow.sun, routes };
  }
  function showShadowsForDiagram(on) {
    if (!ctx) return;
    addLayers();
    if (on) {
      const c = current();
      ctx.map.getSource("cl-shadows").setData({ type: "FeatureCollection", features: c.pieces.map((p) => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [p.concat([p[0]]).map(ctx.D.toLL)] } })) });
    } else draw();
  }

  // --- Diagram: wind and sun hours on the poster -----------------------------------------------------------
  /** Day and time for the climate themes (Diagram's own chips). */
  function setTime(month, hour) {
    if (month != null) st.month = month;
    if (hour != null) { st.hour = hour; st.day = false; }
    remember();
    if (diag.wind) { ensureStreets(); computeWind(); }
    if (diag.sun) computeSunHours();
  }
  function windForDiagram(on, onChange) {
    diag.wind = on; if (onChange) diag.onChange = onChange;
    ClimateFX.windStyle(on ? "lines" : "particles");
    if (on) { ensureStreets(); computeWind(); } else if (!open) ClimateFX.wind({ on: false });
  }
  function sunHoursForDiagram(on, onChange) {
    diag.sun = on; if (onChange) diag.onChange = onChange;
    if (on) computeSunHours(); else if (!open) { ClimateFX.cancelSunHours(); if (sunBusy) { sunKey = ""; sunBusy = 0; } }
    drawSunHours();
  }
  const when = () => `21 ${MONTHS[st.month - 1]}, ${clock(st.hour)}`;
  /** Numbers for the poster. */
  function windSummary() {
    const m = st.month - 1, h = hourIdx();
    return { speed: W.wind[m][h], dir: W.dir[m][h], from: Wind.name16(W.dir[m][h]), stats: windStats, busy: windBusy || !windStats, progress: windProgress, when: when() };
  }
  function sunSummary() {
    return { res: sunBusy ? null : sunRes, busy: !!sunBusy || !sunRes, progress: sunBusy, when: `21 ${MONTHS[st.month - 1]}`, month: st.month };
  }

  return { init, show, hide, refresh, isOpen: () => open, current, showShadowsForDiagram, state: st, setTime, windForDiagram, sunHoursForDiagram, windSummary, sunSummary, clock };
})();
