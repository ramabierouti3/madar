/*
 * diagram.js: Diagram mode. You set up a page (theme, camera, size, style, what to show), see it
 * framed on the map, and export it:
 *   PNG  exactly what is in the frame, at 3× screen resolution, any camera
 *   SVG  vectors, Plan view only: every layer is a named group (buildings by use, streets, green,
 *        water, places, population, the circle, title, legend…) to edit in Illustrator, Affinity, Figma
 *   PDF  the same vectors on a real page size (A3, A4 …), via jsPDF + svg2pdf.js loaded from a CDN
 *
 * The title, numbers and legend are one SVG overlay drawn from pageOverlay(); the screen preview,
 * the PNG and the vector files all use it, so they always match.
 *
 * app.js passes in what it owns (the map, the data, the current circle) through Diagram.init(ctx).
 */
const Diagram = (() => {
  let ctx = null;
  let open = false;
  let before = null; // camera to go back to
  let wasClimate = false; // Climate mode was open when the diagram started
  const $ = (id) => document.getElementById(id);

  // --- What a diagram is ---------------------------------------------------------------------------
  const THEMES = {
    landuse: { label: "Land use" },
    heights: { label: "Heights" },
    figure: { label: "Figure-ground" },
    green: { label: "Green network" },
    walk: { label: "Walk to places" },
    population: { label: "Population" },
    shade: { label: "Shade" },
    wind: { label: "Wind" },
    sunhours: { label: "Sun hours" },
  };
  const CLIMATE_THEMES = ["shade", "wind", "sunhours"];
  const hasClimate = () => typeof ClimateUI !== "undefined";
  const VIEWS = {
    plan: { label: "Plan", bearing: 0, pitch: 0 },
    ne: { label: "↗ NE", bearing: 45, pitch: 55 },
    nw: { label: "↖ NW", bearing: -45, pitch: 55 },
    sw: { label: "↙ SW", bearing: -135, pitch: 55 },
    se: { label: "↘ SE", bearing: 135, pitch: 55 },
  };
  const PAGES = {
    a3: { label: "A3 ↔", w: 420, h: 297, name: "A3 landscape" },
    a4: { label: "A4 ↕", w: 210, h: 297, name: "A4 portrait" },
    slide: { label: "16:9 slide", w: 338.67, h: 190.5, name: "16:9 slide" },
    square: { label: "Square", w: 250, h: 250, name: "Square" },
  };
  // Ink is a soft charcoal, not black (black felt too heavy).
  const STYLES = {
    light: { label: "Light", bg: "#F4F4F2", water: "#D3E2EA", street: "#FFFFFF", streetLine: "#E2E2DE", clayIn: "#FFFFFF", clayOut: "#E4E4E1", edge: "#C9C9C5", ink: "#4A5058", text: "#22262B", muted: "#6B7077", card: "#FFFFFF", green: "#BFE3C4", circle: "#4A5058" },
    ink: { label: "Ink", bg: "#FAFAF8", water: "#E6E9EB", street: "#FFFFFF", streetLine: "#E6E6E3", clayIn: "#FFFFFF", clayOut: "#E2E2DF", edge: "#BDBDB9", ink: "#4A5058", text: "#2E3338", muted: "#7A7F85", card: "#FFFFFF", green: "#DDE3DA", circle: "#4A5058" },
    night: { label: "Night", bg: "#1E2226", water: "#253543", street: "#2B3036", streetLine: "#2B3036", clayIn: "#565D66", clayOut: "#353B42", edge: "#2A2F35", ink: "#D9DCE0", text: "#F1F2F3", muted: "#A3A8AE", card: "#2A2F35", green: "#3F6B4A", circle: "#E8EAEC" },
  };
  // Land use in Ink style: greys, so the diagram stays black-and-white.
  const HOMES = "#E8893F"; // Population theme: buildings where people live
  const INK_USE = { res: "#DCDCD8", mix: "#A6A9AD", com: "#80858B", civ: "#5D636A", ind: "#C3C6C9" };
  const PLACE_GROUPS = ["mosque", "school", "health", "park", "transit", "food", "shop"];

  const st = {
    theme: "landuse", view: "ne", angle: 55, page: "a3", style: "light",
    title: "", subtitle: "", nums: [{}, {}, {}],
    cats: { res: true, mix: true, com: true, civ: true, ind: true, outside: true, green: true, circle: true,
      mosque: true, school: true, health: true, park: true, transit: false, food: false, shop: false },
    show: { title: true, numbers: true, legend: true, north: true, scale: true, labels: false, basemap: true, sources: true },
  };
  try { Object.assign(st, JSON.parse(localStorage.getItem("madar-diagram") || "{}"), { title: "", subtitle: "", nums: [{}, {}, {}] }); } catch (e) { /* ignore */ }
  const remember = () => { try { const { title, subtitle, nums, ...rest } = st; localStorage.setItem("madar-diagram", JSON.stringify(rest)); } catch (e) { /* fine */ } };

  /** The categories you can switch on/off for the current theme: [key, label, colour]. */
  function categories() {
    const S = STYLES[st.style], U = ctx.Madar.USE;
    const useCol = (k) => (st.style === "ink" ? INK_USE[k] : U[k].colour);
    const common = [["outside", "Buildings outside the circle", S.clayOut], ["green", "Green space", S.green], ["circle", "Walking circle", S.circle]];
    if (st.theme === "landuse") return [...Object.keys(U).map((k) => [k, U[k].label, useCol(k)]), ...common];
    if (st.theme === "walk") return [...PLACE_GROUPS.map((g) => [g, ctx.Madar.GROUPS[g].label, ctx.ICON[g]]), ...common];
    return common;
  }

  // --- Frame on screen -----------------------------------------------------------------------------------
  function frameRect() {
    const page = PAGES[st.page];
    // Desktop: right of the settings panel. Phone: above the settings sheet at the bottom.
    const phone = document.body.classList.contains("mobile");
    const sheetH = phone ? (document.querySelector(".d-panel")?.getBoundingClientRect().height || window.innerHeight * 0.5) : 0;
    const left = phone ? 12 : 396, top = phone ? 70 : 92, right = phone ? 12 : 24, bottom = phone ? sheetH + 14 : 84;
    const aw = Math.max(200, window.innerWidth - left - right), ah = Math.max(200, window.innerHeight - top - bottom);
    const k = Math.min(aw / page.w, ah / page.h);
    const w = page.w * k, h = page.h * k;
    return { x: left + (aw - w) / 2, y: top + (ah - h) / 2, w, h };
  }

  // --- Map styling for the theme ---------------------------------------------------------------------------
  function paint() {
    const { map } = ctx, S = STYLES[st.style], U = ctx.Madar.USE;
    const inside = ["boolean", ["feature-state", "in"], false];
    let inCol;
    if (st.theme === "landuse") {
      inCol = ["match", ["get", "u"], ...Object.keys(U).flatMap((k) => [k, st.cats[k] ? (st.style === "ink" ? INK_USE[k] : U[k].colour) : S.clayIn]), S.clayIn];
    } else if (st.theme === "heights") {
      inCol = st.style === "night"
        ? ["interpolate", ["linear"], ["get", "h"], 0, "#4A5058", 30, "#8A929B", 80, "#C9CED3", 150, "#F1F2F3"]
        : ["interpolate", ["linear"], ["get", "h"], 0, "#ECECEA", 12, "#D3D5D8", 30, "#A5AAB1", 70, "#6C727A", 150, "#3E444B"];
    } else if (st.theme === "figure") {
      inCol = S.ink;
    } else if (st.theme === "population") {
      inCol = ["match", ["get", "u"], ["res", "mix"], HOMES, S.clayIn]; // where people live; the numbers carry the count
    } else {
      inCol = S.clayIn;
    }
    const outCol = st.cats.outside ? S.clayOut : S.bg;
    map.setPaintProperty("bld", "fill-extrusion-color", ["case", inside, inCol, outCol]);
    // Plan view: flat footprints, so the screen matches the vector export exactly.
    const h = st.view === "plan" ? 0 : ["get", "h"];
    map.setPaintProperty("bld", "fill-extrusion-height", st.cats.outside ? h : ["case", inside, h, 0]);

    // Basemap: on/off, labels on/off, and the style's colours.
    for (const layer of map.getStyle().layers) {
      if (!ctx.basemapIds.has(layer.id)) continue;
      const isLabel = layer.type === "symbol";
      const isWater = /water/.test(layer.id) && layer.type === "fill";
      const visible = layer.type === "background" || isWater || (st.show.basemap && (isLabel ? st.show.labels : true));
      map.setLayoutProperty(layer.id, "visibility", visible && !/building/.test(layer.id) ? "visible" : "none");
      if (layer.type === "background") map.setPaintProperty(layer.id, "background-color", S.bg);
      if (isWater) map.setPaintProperty(layer.id, "fill-color", S.water);
    }
    map.setPaintProperty("greens", "fill-color", S.green);
    map.setPaintProperty("greens", "fill-opacity", st.cats.green || st.theme === "green" ? (st.theme === "green" ? 1 : 0.85) : 0);
    for (const id of ["circle-line", "circle-fill"]) map.setLayoutProperty(id, "visibility", st.cats.circle ? "visible" : "none");
    map.setPaintProperty("circle-line", "line-color", S.circle);
    map.setPaintProperty("circle-line", "line-dasharray", [3, 2]);
    map.setPaintProperty("circle-fill", "fill-opacity", 0);

    // Walk to places: coloured dots for the switched-on groups, inside the circle only.
    const groups = PLACE_GROUPS.filter((g) => st.cats[g]);
    map.setLayoutProperty("places", "visibility", st.theme === "walk" && groups.length ? "visible" : "none");
    map.setFilter("places", ["all", ["in", ["get", "g"], ["literal", groups]], ["within", ctx.circleFeature()]]);
    map.setPaintProperty("places", "circle-radius", ["interpolate", ["linear"], ["zoom"], 13, 3, 17, 8]);
    if (hasClimate()) {
      ClimateUI.showShadowsForDiagram(st.theme === "shade");
      ClimateUI.windForDiagram(st.theme === "wind", climateChanged);
      ClimateUI.sunHoursForDiagram(st.theme === "sunhours", climateChanged);
    }
    ctx.hideMarkers(true);
  }

  function restore() {
    const { map } = ctx;
    for (const layer of map.getStyle().layers) {
      if (!ctx.basemapIds.has(layer.id)) continue;
      map.setLayoutProperty(layer.id, "visibility", /building/.test(layer.id) ? "none" : "visible");
    }
    ctx.restyleBasemap();
    map.setPaintProperty("bld", "fill-extrusion-height", ["get", "h"]);
    map.setPaintProperty("greens", "fill-color", "#BFE5C5");
    map.setFilter("places", null);
    map.setPaintProperty("places", "circle-radius", ["interpolate", ["linear"], ["zoom"], 13, 2, 17, 6]);
    for (const id of ["circle-line", "circle-fill"]) map.setLayoutProperty(id, "visibility", "visible");
    map.setPaintProperty("circle-line", "line-color", "#16181B");
    map.setPaintProperty("circle-line", "line-dasharray", [1, 0]);
    map.setPaintProperty("circle-fill", "fill-opacity", 0.035);
    ctx.hideMarkers(false);
    if (hasClimate()) { ClimateUI.showShadowsForDiagram(false); ClimateUI.windForDiagram(false); ClimateUI.sunHoursForDiagram(false); }
    ctx.applyLayers();
  }

  // --- Camera ----------------------------------------------------------------------------------------------
  /** Fit the walking circle into the frame, from the chosen view. */
  function fit(animate = true) {
    const { map } = ctx, f = frameRect(), v = VIEWS[st.view];
    const ring = ctx.Madar.circleLL(ctx.D, ctx.area().centre, ctx.radius() * 1.12, 48);
    const lons = ring.map((p) => p[0]), lats = ring.map((p) => p[1]);
    const pad = { left: f.x + f.w * 0.06, top: f.y + f.h * 0.08, right: window.innerWidth - f.x - f.w + f.w * 0.06, bottom: window.innerHeight - f.y - f.h + f.h * 0.08 };
    const cam = map.cameraForBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: pad, bearing: v.bearing, pitch: st.view === "plan" ? 0 : st.angle });
    if (!cam) return;
    if (st.view !== "plan") cam.zoom += 0.55; // bounds of a tilted view are generous: come a little closer
    map.easeTo({ ...cam, bearing: v.bearing, pitch: st.view === "plan" ? 0 : st.angle, duration: animate && !ctx.reduce ? 900 : 0 });
  }

  // --- The page overlay (title, numbers, legend, north arrow, scale bar, sources) --------------------------------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (n, dp = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });

  function defaultTitle() {
    const m = Math.round(ctx.radius() / ctx.Madar.WALK);
    if (st.theme === "wind" && hasClimate()) return `Wind at street level, ${ClimateUI.windSummary().when}`;
    if (st.theme === "sunhours" && hasClimate()) return `Hours of sun, ${ClimateUI.sunSummary().when}`;
    return { landuse: "Land use", heights: "Building heights", figure: "Figure-ground", green: "Green network", walk: "Walk to places", population: "Population", shade: "Shade" }[st.theme] + (st.theme === "shade" && hasClimate() ? `, ${ClimateUI.current().when}` : `, ${m}-minute walk`);
  }
  function defaultSubtitle() {
    const district = ctx.nearestDistrict(ctx.area().centre);
    return `${district ? district + ", " : ""}Abu Dhabi · ${Units.len(ctx.radius())} · ${st.view === "plan" ? "plan, north up" : "3D view"}`;
  }
  function keyNumbers(a) {
    const g = a.green.share >= 0 ? a.green : ctx.Madar.catchment(ctx.D, a.centre, a.radius).green;
    if (st.theme === "green") return [[`${fmt(g.share * 100, 1)}%`, "green"], [Units.land(g.area, 1), "green area"], [fmt(a.people), "residents"]];
    if (st.theme === "walk") return PLACE_GROUPS.filter((k) => st.cats[k]).slice(0, 3).map((k) => [fmt(a.amenities[k] || 0), ctx.Madar.GROUPS[k].label.toLowerCase()]);
    if (st.theme === "heights") return [[fmt(Units.st.sys === "imperial" ? (a.tallest ? a.tallest.height : 0) * Units.FT : (a.tallest ? a.tallest.height : 0)), `${Units.heightUnit()} tallest`], [fmt(a.far, 2), "FAR"], [fmt(a.count), "buildings"]];
    if (st.theme === "figure") return [[fmt(a.count), "buildings"], [`${fmt(a.coverage * 100)}%`, "covered"], [fmt(a.far, 2), "FAR"]];
    if (st.theme === "population") return [[fmt(a.people), "residents"], [fmt(Units.perLand(a.density)), `people per ${Units.landWord()}`], [`${fmt(Units.areaValue(a.floorArea / Math.max(1, a.people)))} ${Units.areaUnit()}`, "floor area per person"]];
    if (st.theme === "shade" && hasClimate()) { const c = ClimateUI.current(); return [[`${fmt(c.share * 100)}%`, "streets in shade"], [`${fmt(c.sun.altitude)}°`, "sun height"], [fmt(a.count), "buildings"]]; }
    if (st.theme === "wind" && hasClimate()) {
      const w = ClimateUI.windSummary();
      if (!w.stats) return [["…", "simulating the wind"], [Units.speed(w.speed), `open wind from the ${w.from}`]];
      return [[`${fmt(w.stats.mean * 100)}%`, "of the open wind reaches the streets"], [Units.speed(w.speed), `open wind from the ${w.from}`], [`${fmt(w.stats.still * 100)}%`, "of streets nearly still"]];
    }
    if (st.theme === "sunhours" && hasClimate()) {
      const sh = ClimateUI.sunSummary();
      if (!sh.res) return [["…", "tracing shadows"]];
      return [[`${fmt(sh.res.street, 1)} h`, "of sun on streets (mean)"], [`${fmt(sh.res.open, 1)} h`, "on all open ground"], [`${fmt(sh.res.daylight, 1)} h`, "of daylight"]];
    }
    return [[fmt(a.people), "residents"], [fmt(a.far, 2), "FAR"], [fmt(a.count), "buildings"]];
  }
  /** The key numbers as shown: each of the 3 slots is the default unless typed over (value and label separately). */
  function shownNumbers(a) {
    const def = keyNumbers(a);
    return [0, 1, 2].map((i) => {
      const d = def[i] || ["", ""], o = st.nums[i] || {};
      return [o.v != null && o.v !== "" ? o.v : d[0], o.l != null && o.l !== "" ? o.l : d[1]];
    }).filter(([v, l]) => v || l);
  }
  function renderNums() {
    const def = keyNumbers(ctx.area()), box = $("d-nums");
    if (box.children.length !== 3) {
      box.replaceChildren(...[0, 1, 2].map((i) => {
        const row = document.createElement("div");
        row.className = "row";
        for (const [k, name] of [["v", "Number"], ["l", "Label"]]) {
          const inp = document.createElement("input");
          Object.assign(inp, { className: "d-input", type: "text" });
          inp.dataset.i = i; inp.dataset.k = k;
          inp.setAttribute("aria-label", `${name} ${i + 1}`);
          inp.addEventListener("input", () => { st.nums[i] = { ...st.nums[i], [k]: inp.value }; drawFrame(); });
          row.append(inp);
        }
        return row;
      }));
    }
    for (const inp of box.querySelectorAll("input")) {
      const d = def[inp.dataset.i] || ["", ""];
      inp.placeholder = inp.dataset.k === "v" ? d[0] || "Number" : d[1] || "Label";
      inp.value = (st.nums[inp.dataset.i] || {})[inp.dataset.k] || "";
    }
  }
  function legendItems(a) {
    const items = [];
    if (st.theme === "landuse") for (const [k, label, colour] of categories()) if (ctx.Madar.USE[k] && st.cats[k]) items.push([colour, `${label} ${fmt(a.mix[k] * 100)}%`]);
    if (st.theme === "walk") for (const [k, label, colour] of categories()) if (ctx.Madar.GROUPS[k] && st.cats[k]) items.push([colour, label]);
    if (st.theme === "heights") items.push(["grad:heights", "Low → high"]);
    if (st.theme === "figure") items.push([STYLES[st.style].ink, "Buildings in the circle"]);
    if (st.theme === "population") items.push([HOMES, "Homes (residential and mixed use)"]);
    if (st.theme === "shade" && hasClimate()) items.push(["#9AA1AB", ClimateUI.current().label]);
    if (st.theme === "wind") items.push(["grad:wind", "Wind speed ÷ open wind: still → as fast"]);
    if (st.theme === "sunhours") items.push(["grad:sun", "Hours of direct sun: 0 → 13+"]);
    if (st.cats.green && st.theme !== "walk") items.push([STYLES[st.style].green, "Green space"]);
    return items;
  }

  /**
   * The overlay as SVG markup, in page millimetres (W × H). `bearing` turns the north arrow;
   * `mPerUnit` = metres per page millimetre, for the scale bar (Plan view only).
   */
  function pageOverlay(W, H, bearing, mPerUnit, font = "Inter, 'Helvetica Neue', Arial, sans-serif") {
    const a = ctx.area(), S = STYLES[st.style], u = Math.min(W, H) / 297;
    const out = [];
    const t = (x, y, size, weight, colour, text, anchor = "start") =>
      `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${size.toFixed(2)}" font-weight="${weight}" fill="${colour}" font-family="${font}" text-anchor="${anchor}">${esc(text)}</text>`;
    const textW = (s, size) => s.length * size * 0.56;
    const m = 9 * u;

    if (st.show.title || st.show.numbers) {
      const title = st.title || defaultTitle(), sub = st.subtitle || defaultSubtitle();
      const nums = st.show.numbers ? shownNumbers(a) : [];
      // Each number gets the room its text needs (typed numbers can be longer than the defaults).
      const cols = nums.map(([v, label]) => Math.max(32 * u, textW(String(v), 13 * u) * 0.8 + 8 * u, textW(String(label), 3.6 * u) + 8 * u));
      const numsW = cols.reduce((s2, x) => s2 + x, 0);
      const w = Math.max(st.show.title ? Math.max(textW(title, 9.4 * u), textW(sub, 4.2 * u)) : 0, numsW) + 14 * u;
      const h = (st.show.title ? 22 * u : 0) + (nums.length ? 24 * u : 0) + 6 * u;
      out.push(`<g id="Title"><rect x="${m}" y="${m}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="${4 * u}" fill="${S.card}"/>`);
      let y = m + 6 * u;
      if (st.show.title) {
        out.push(t(m + 7 * u, y + 7 * u, 9.4 * u, 600, S.text, title), t(m + 7 * u, y + 16 * u, 4.2 * u, 400, S.muted, sub));
        y += 22 * u;
      }
      let x = m + 7 * u;
      nums.forEach(([v, label], i) => {
        if (i) x += cols[i - 1];
        out.push(t(x, y + 11 * u, 13 * u, 200, S.text, v), t(x, y + 19 * u, 3.6 * u, 400, S.muted, label));
      });
      out.push("</g>");
    }

    let bottom = H - m;
    if (st.show.sources) out.push(`<g id="Sources">${t(W - m, H - m * 0.8, 3 * u, 400, S.muted, "Data: Overture Maps · © OpenStreetMap contributors · WorldPop 2025 · Madar", "end")}</g>`);
    if (st.show.legend) {
      const items = legendItems(a);
      if (items.length) {
        const size = 4 * u, gap = 7 * u;
        const swatch = (colour) => (colour === "grad:wind" || colour === "grad:sun" ? 16 * u : 3.4 * u);
        const widths = items.map(([colour, label]) => 1.1 * u + swatch(colour) + textW(label, size) + gap);
        const total = widths.reduce((s, x) => s + x, 0) + 6 * u;
        const rows = [[]];
        let rowW = 0;
        const maxW = W * 0.62;
        items.forEach((it, i) => { if (rowW + widths[i] > maxW && rows[rows.length - 1].length) { rows.push([]); rowW = 0; } rows[rows.length - 1].push([it, widths[i]]); rowW += widths[i]; });
        const h = rows.length * 8.5 * u + 4 * u;
        const w = Math.min(total, maxW + 6 * u);
        const y0 = bottom - h;
        out.push(`<g id="Legend"><rect x="${m}" y="${y0.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="${3 * u}" fill="${S.card}"/>`);
        rows.forEach((row, r) => {
          let x = m + 4 * u;
          const y = y0 + 2 * u + r * 8.5 * u + 4.2 * u;
          for (const [[colour, label], wd] of row) {
            const sw = swatch(colour);
            if (colour.startsWith("grad:")) {
              const stops = colour === "grad:pop" ? ["#FFE3A3", "#F2994A", "#9F2A12"]
                : colour === "grad:wind" ? ["#440154", "#3B528B", "#21918C", "#5EC962", "#FDE725"]
                : colour === "grad:sun" ? ["#252E3B", "#4A5C77", "#8E9EB5", "#D9D2B8", "#F3CB6E", "#EFA43A", "#DD7A16"]
                : st.style === "night" ? ["#4A5058", "#C9CED3"] : ["#ECECEA", "#3E444B"];
              const gid = `lg-${colour.slice(5)}-${r}`;
              out.push(`<defs><linearGradient id="${gid}">${stops.map((c2, i) => `<stop offset="${(i / (stops.length - 1)).toFixed(2)}" stop-color="${c2}"/>`).join("")}</linearGradient></defs>`);
              out.push(`<rect x="${x.toFixed(2)}" y="${(y - 1.7 * u).toFixed(2)}" width="${sw.toFixed(2)}" height="${3.4 * u}" rx="${0.8 * u}" fill="url(#${gid})"/>`);
            } else out.push(`<rect x="${x.toFixed(2)}" y="${(y - 1.7 * u).toFixed(2)}" width="${sw.toFixed(2)}" height="${3.4 * u}" rx="${0.8 * u}" fill="${colour}"/>`);
            out.push(t(x + sw + 1.4 * u, y + 1.1 * u, size, 500, S.text, label));
            x += wd;
          }
        });
        out.push("</g>");
        bottom = y0 - 3 * u;
      }
    }
    if (st.show.scale && mPerUnit) {
      const targetM = (W * 0.16) * mPerUnit;
      const nice = Units.nice(targetM);
      const len = nice.metres / mPerUnit, y = bottom - 2 * u;
      out.push(`<g id="Scale bar"><rect x="${m}" y="${(y - 1.6 * u).toFixed(2)}" width="${len.toFixed(2)}" height="${1.6 * u}" fill="${S.text}"/>`,
        `<rect x="${(m + len / 2).toFixed(2)}" y="${(y - 1.6 * u).toFixed(2)}" width="${(len / 2).toFixed(2)}" height="${1.6 * u}" fill="${S.card}" stroke="${S.text}" stroke-width="${0.25 * u}"/>`,
        t(m + len + 2.5 * u, y, 3 * u, 500, S.text, nice.label), "</g>");
    }
    if (st.show.north) {
      const x = W - m - 4 * u, y = m + 7 * u;
      out.push(`<g id="North arrow" transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${(-bearing).toFixed(1)})"><path d="M0 ${-6 * u}L${2.6 * u} ${3 * u}L0 ${1.2 * u}L${-2.6 * u} ${3 * u}Z" fill="${S.text}"/>${t(0, 8 * u, 3 * u, 600, S.text, "N", "middle")}</g>`);
    }
    return out.join("");
  }

  // --- Vector map (Plan view): everything in the frame as SVG groups -------------------------------------------
  function vectorMap(W, H) {
    const { map, D, Madar } = ctx, S = STYLES[st.style], f = frameRect(), k = W / f.w;
    const a = ctx.area(), c = a.centre, r = ctx.radius();
    const P = (ll) => { const p = map.project(ll); return [((p.x - f.x) * k), ((p.y - f.y) * k)]; };
    // Shapes are cut to the page here (no clipping mask: Illustrator warns about masks and keeps hidden parts).
    const fx = (v) => v.toFixed(2);
    const clipPoly = (pts) => {
      const edges = [[(p) => p[0] >= 0, (a, b) => [0, a[1] + ((b[1] - a[1]) * (0 - a[0])) / (b[0] - a[0])]],
        [(p) => p[0] <= W, (a, b) => [W, a[1] + ((b[1] - a[1]) * (W - a[0])) / (b[0] - a[0])]],
        [(p) => p[1] >= 0, (a, b) => [a[0] + ((b[0] - a[0]) * (0 - a[1])) / (b[1] - a[1]), 0]],
        [(p) => p[1] <= H, (a, b) => [a[0] + ((b[0] - a[0]) * (H - a[1])) / (b[1] - a[1]), H]]];
      let out = pts;
      for (const [isIn, cut] of edges) {
        const input = out; out = [];
        for (let i = 0; i < input.length; i++) {
          const a = input[(i - 1 + input.length) % input.length], b = input[i];
          if (isIn(b)) { if (!isIn(a)) out.push(cut(a, b)); out.push(b); } else if (isIn(a)) out.push(cut(a, b));
        }
        if (!out.length) break;
      }
      return out;
    };
    const clipSeg = (a, b) => { // Liang–Barsky: the part of segment a→b on the page, or null
      let t0 = 0, t1 = 1;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      for (const [p, q] of [[-dx, a[0]], [dx, W - a[0]], [-dy, a[1]], [dy, H - a[1]]]) {
        if (p === 0) { if (q < 0) return null; continue; }
        const t = q / p;
        if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
      }
      return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
    };
    const d = (lls, close = true) => {
      const pts = lls.map(P);
      if (close) {
        const c2 = clipPoly(pts);
        return c2.length >= 3 ? "M" + c2.map((p) => `${fx(p[0])},${fx(p[1])}`).join("L") + "Z" : "";
      }
      let s = "", last = null;
      for (let i = 1; i < pts.length; i++) {
        const seg = clipSeg(pts[i - 1], pts[i]);
        if (!seg) { last = null; continue; }
        const [p, q] = seg;
        if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) s += `M${fx(p[0])},${fx(p[1])}`;
        s += `L${fx(q[0])},${fx(q[1])}`;
        last = q;
      }
      return s;
    };
    const onPage = (x, y, pad = 0) => x >= -pad && x <= W + pad && y >= -pad && y <= H + pad;
    // What is visible: the frame's corners on the ground, in local metres (+ a margin).
    const corners = [[f.x, f.y], [f.x + f.w, f.y], [f.x, f.y + f.h], [f.x + f.w, f.y + f.h]].map(([x, y]) => { const ll = map.unproject([x, y]); return D.toM([ll.lng, ll.lat]); });
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const box = [Math.min(...xs) - 60, Math.min(...ys) - 60, Math.max(...xs) + 60, Math.max(...ys) + 60];
    const inBox = (m) => m.some(([x, y]) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]);
    const mPerPx = (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
    const mm = (metres) => (metres / mPerPx) * k;
    const groups = [];
    const group = (id, attrs, items) => {
      items = items.filter((s) => !/ d=""/.test(s)); // shapes entirely off the page
      if (items.length) groups.push(`<g id="${esc(id)}" ${attrs}>${items.join("")}</g>`);
    };

    groups.push(`<g id="Background"><rect width="${W}" height="${H}" fill="${S.bg}"/></g>`);
    // Water from the basemap tiles currently loaded.
    const water = [];
    for (const feat of map.querySourceFeatures("openmaptiles", { sourceLayer: "water" })) {
      const geom = feat.geometry;
      const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
      for (const poly of polys) water.push(`<path d="${poly.map((ring) => d(ring)).join("")}" fill-rule="evenodd"/>`);
    }
    group("Water", `fill="${S.water}"`, water);
    if (st.cats.green || st.theme === "green") group("Green space", `fill="${S.green}"`, D.greens.filter((g) => inBox(g.m)).map((g) => `<path d="${d(g.ll)}"/>`));
    if (st.show.basemap) {
      const widths = [26, 20, 14, 9, 6, 2.5];
      const byClass = {};
      for (const road of D.roads) {
        const m = road.ll.map(D.toM);
        if (!inBox(m)) continue;
        (byClass[road.k] = byClass[road.k] || []).push(`<path d="${d(road.ll, false)}"/>`);
      }
      const names = ["Main roads", "Primary roads", "Secondary roads", "Local streets", "Service roads", "Footpaths"];
      for (const kk of [5, 4, 3, 2, 1, 0]) {
        if (!byClass[kk]) continue;
        group(`Streets – ${names[kk]}`, `fill="none" stroke="${kk === 5 ? S.streetLine : S.street}" stroke-width="${mm(widths[kk]).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"`, byClass[kk]);
      }
    }
    if (st.theme === "shade" && typeof ClimateUI !== "undefined") {
      const pcs = ClimateUI.current().pieces.filter((p) => inBox(p));
      group("Shadows", `fill="${st.style === "night" ? "#11151A" : "#B5BBC3"}"`, pcs.map((p) => `<path d="${d(p.map(D.toLL))}"/>`));
    }
    if (st.theme === "sunhours" && hasClimate()) {
      const sh = ClimateUI.sunSummary().res;
      if (sh) {
        const [x0, y0] = P(sh.coordinates[0]), [x1, y1] = P(sh.coordinates[2]);
        groups.push(`<g id="Sun hours"><image x="${fx(x0)}" y="${fx(y0)}" width="${fx(x1 - x0)}" height="${fx(y1 - y0)}" preserveAspectRatio="none" href="${sh.url}" xlink:href="${sh.url}"/></g>`);
      }
    }
    const visible = D.buildings.filter((b) => inBox(b.m));
    const isIn = (b) => Math.hypot(b.c[0] - c[0], b.c[1] - c[1]) <= r;
    if (st.cats.outside) group("Buildings outside the circle", `fill="${S.clayOut}"`, visible.filter((b) => !isIn(b)).map((b) => `<path d="${d(b.ll)}"/>`));
    const inside = visible.filter(isIn);
    const edge = `stroke="${S.edge}" stroke-width="${(0.12).toFixed(2)}"`;
    if (st.theme === "landuse") {
      for (const [key, u] of Object.entries(Madar.USE)) {
        const list = inside.filter((b) => b.use === key);
        const colour = st.cats[key] ? (st.style === "ink" ? INK_USE[key] : u.colour) : S.clayIn;
        group(`Buildings – ${u.label}`, `fill="${colour}" ${edge}`, list.map((b) => `<path d="${d(b.ll)}"/>`));
      }
    } else if (st.theme === "heights") {
      const bands = [[0, 7, "#ECECEA", "1–2 floors"], [7, 18, "#D3D5D8", "3–5 floors"], [18, 35, "#A5AAB1", "6–10 floors"], [35, 70, "#6C727A", "11–20 floors"], [70, 1e9, "#3E444B", "21+ floors"]];
      for (const [lo, hi, colour, label] of bands) group(`Buildings – ${label}`, `fill="${colour}" ${edge}`, inside.filter((b) => b.height >= lo && b.height < hi).map((b) => `<path d="${d(b.ll)}"/>`));
    } else if (st.theme === "population") {
      const home = (b) => b.use === "res" || b.use === "mix";
      group("Buildings – Homes", `fill="${HOMES}" ${edge}`, inside.filter(home).map((b) => `<path d="${d(b.ll)}"/>`));
      group("Buildings – Other", `fill="${S.clayIn}" ${edge}`, inside.filter((b) => !home(b)).map((b) => `<path d="${d(b.ll)}"/>`));
    } else if (st.theme === "figure") {
      group("Buildings in the circle", `fill="${S.ink}"`, inside.map((b) => `<path d="${d(b.ll)}"/>`));
    } else {
      group("Buildings in the circle", `fill="${S.clayIn}" ${edge}`, inside.map((b) => `<path d="${d(b.ll)}"/>`));
    }
    if (st.theme === "walk") {
      for (const g of PLACE_GROUPS) {
        if (!st.cats[g]) continue;
        const list = a.places.filter((p) => p.group === g).map((p) => { const [x, y] = P(p.ll); if (!onPage(x, y)) return ' d=""'; return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${(1.3 * Math.min(W, H) / 297).toFixed(2)}"/>`; });
        group(`Places – ${Madar.GROUPS[g].label}`, `fill="${ctx.ICON[g]}" stroke="#fff" stroke-width="0.3"`, list);
      }
    }
    if (st.theme === "wind" && typeof ClimateFX !== "undefined") {
      // Flow lines, one group per speed band (so each band is its own layer in Illustrator).
      const bands = [[0, 0.2, "still"], [0.2, 0.4, "light"], [0.4, 0.6, "moderate"], [0.6, 0.8, "breezy"], [0.8, 1e9, "as fast as the open wind"]];
      const runs = bands.map(() => []);
      for (const line of ClimateFX.lines()) {
        let cur = null, band = -1;
        for (const [x, y, sp] of line) {
          const bi = bands.findIndex(([lo, hi]) => sp >= lo && sp < hi);
          if (bi !== band) { if (cur && cur.length > 1) runs[band].push(cur); cur = cur ? [cur[cur.length - 1]] : []; band = bi; }
          cur.push(D.toLL([x, y]));
        }
        if (cur && cur.length > 1) runs[band].push(cur);
      }
      bands.forEach(([lo, hi, label], i) => group(`Wind – ${label}`, `fill="none" stroke="${Wind.colour(Math.min(1, (lo + Math.min(hi, 1)) / 2))}" stroke-width="0.32" stroke-linecap="round" stroke-linejoin="round"`, runs[i].map((ln) => `<path d="${d(ln, false)}"/>`)));
    }
    if (st.cats.circle) group("Walking circle", `fill="none" stroke="${S.circle}" stroke-width="0.4" stroke-dasharray="2 1.4"`, [`<path d="${d(Madar.circleLL(D, c, r, 128))}"/>`]);
    return { svg: groups.join(""), mPerUnit: mPerPx / k };
  }

  function pageSize() { const p = PAGES[st.page]; return { W: p.w, H: p.h }; }

  function buildSvg(forPdf = false) {
    const { W, H } = pageSize();
    const v = vectorMap(W, H);
    const font = forPdf ? "Helvetica" : "Inter, 'Helvetica Neue', Arial, sans-serif";
    // Every category is a top-level group: Illustrator makes each one a layer (inside "Layer 1";
    // the helper script in extras/ lifts them to the top level).
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">` +
      v.svg + pageOverlay(W, H, ctx.map.getBearing(), v.mPerUnit, font) + `</svg>`;
  }

  // --- Exports -------------------------------------------------------------------------------------------
  const baseName = () => `${ctx.fileBase()} ${THEMES[st.theme].label}`;

  async function exportPng() {
    let size = "";
    const result = await ctx.save(`${baseName()}.png`, async () => {
      const { map } = ctx, f = frameRect(), { W, H } = pageSize();
      ctx.toast("Rendering at high resolution…");
      const ratio = Math.min(3, Math.floor(8192 / Math.max(window.innerWidth, window.innerHeight)));
      const old = map.getPixelRatio();
      map.setPixelRatio(ratio);
      await new Promise((res) => { map.once("idle", res); map.triggerRepaint(); });
      const src = map.getCanvas(), k = src.width / src.clientWidth;
      const out = document.createElement("canvas");
      out.width = Math.round(f.w * k); out.height = Math.round(f.h * k);
      const g = out.getContext("2d");
      g.drawImage(src, f.x * k, f.y * k, f.w * k, f.h * k, 0, 0, out.width, out.height);
      if (st.theme === "wind" && typeof ClimateFX !== "undefined") ClimateFX.drawLinesOn(g, out.width / f.w, f.x * (out.width / f.w), f.y * (out.width / f.w));
      map.setPixelRatio(old);
      const mPerPx = (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
      const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${out.width}" height="${out.height}" viewBox="0 0 ${W} ${H}">${pageOverlay(W, H, map.getBearing(), map.getPitch() < 1 ? mPerPx * (f.w / W) : 0)}</svg>`;
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(overlay); });
      g.drawImage(img, 0, 0, out.width, out.height);
      size = `${out.width} × ${out.height} px`;
      return new Promise((res) => out.toBlob(res, "image/png"));
    });
    if (result !== "cancelled") ctx.toast(`PNG saved, ${size}.`);
  }

  async function exportSvg() {
    const result = await ctx.save(`${baseName()}.svg`, () => buildSvg(false));
    if (result !== "cancelled") ctx.toast("SVG saved: open it in Illustrator; every category is its own group.");
  }

  let pdfLibs = null;
  function loadPdfLibs() {
    if (pdfLibs) return pdfLibs;
    const load = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Couldn't load the PDF library (needs internet).")); document.head.append(s); });
    pdfLibs = load("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js")
      .then(() => load("https://cdn.jsdelivr.net/npm/svg2pdf.js@2.2.3/dist/svg2pdf.umd.min.js"))
      .catch((e) => { pdfLibs = null; throw e; });
    return pdfLibs;
  }
  async function exportPdf() {
    try {
      const result = await ctx.save(`${baseName()}.pdf`, async () => {
        ctx.toast("Preparing the PDF…");
        await loadPdfLibs();
        const { W, H } = pageSize();
        const holder = document.createElement("div");
        holder.style.cssText = "position:fixed;left:-99999px;top:0";
        holder.innerHTML = buildSvg(true);
        document.body.append(holder);
        const doc = new window.jspdf.jsPDF({ orientation: W > H ? "landscape" : "portrait", unit: "mm", format: [W, H] });
        await doc.svg(holder.firstElementChild, { x: 0, y: 0, width: W, height: H });
        holder.remove();
        return doc.output("blob");
      });
      if (result !== "cancelled") ctx.toast(`PDF saved (${PAGES[st.page].name}, vectors).`);
    } catch (err) {
      ctx.toast(err.message || "Couldn't make the PDF.");
    }
  }

  // --- Panel ---------------------------------------------------------------------------------------------
  const ICONS = {
    landuse: (s) => s(["#F5D77E", "#EE9585", "#F5B27A", "#B3ACF2"]),
    heights: (s) => s(["#ECECEA", "#A5AAB1", "#6C727A", "#3E444B"]),
    figure: (s) => s(["#4A5058"]),
    green: (s) => s(["#FFFFFF", "#8FD39A", "#FFFFFF"]),
    walk: () => '<circle cx="30" cy="20" r="15" fill="none" stroke="#4A5058" stroke-dasharray="3 2"/><circle cx="22" cy="15" r="3" fill="#9C93EE"/><circle cx="38" cy="25" r="3" fill="#E86F5C"/><circle cx="33" cy="12" r="3" fill="#4C9A72"/><circle cx="30" cy="20" r="2" fill="#4A5058"/>',
    shade: () => '<rect width="60" height="40" fill="#fff"/><rect x="10" y="10" width="12" height="12" rx="1.5" fill="#E4E4E1"/><path d="M22 10l10 6v12l-10-6z" fill="#9AA1AB"/><rect x="34" y="16" width="10" height="10" rx="1.5" fill="#E4E4E1"/><path d="M44 16l8 5v9l-8-4z" fill="#9AA1AB"/><path d="M8 34h44" stroke="#F2994A" stroke-width="2" stroke-dasharray="3 2"/>',
    wind: () => '<rect width="60" height="40" fill="#fff"/><rect x="24" y="12" width="12" height="16" rx="1.5" fill="#E4E4E1"/><path d="M4 9C16 9 18 8 24 10" stroke="#5EC962" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M4 20C14 20 18 20 22 20" stroke="#3B528B" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M4 32C18 32 26 33 56 33" stroke="#FDE725" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M36 8C44 7 50 8 56 9" stroke="#21918C" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M37 21c4 0 6-2 8-1" stroke="#46337E" stroke-width="2" fill="none" stroke-linecap="round"/>',
    sunhours: () => '<rect width="60" height="40" fill="#DD7A16"/><rect x="0" y="0" width="60" height="16" fill="#EFA43A"/><rect x="10" y="10" width="12" height="12" rx="1.5" fill="#fff"/><path d="M22 10h6v18H10v-6h12z" fill="#4A5C77"/><rect x="36" y="18" width="12" height="12" rx="1.5" fill="#fff"/><path d="M48 18h4v16H36v-4h12z" fill="#8E9EB5"/>',
    population: () => `<rect width="60" height="40" fill="#fff"/>${squares(["#E8893F", "#E4E4E1", "#E8893F", "#E8893F", "#E4E4E1", "#E8893F"])}<text x="30" y="27" text-anchor="middle" font-size="15" font-weight="700" fill="#16181B" font-family="Inter, Arial, sans-serif">3,456</text>`,
  };
  const squares = (c) => Array.from({ length: 12 }, (_, i) => `<rect x="${4 + (i % 4) * 14}" y="${4 + Math.floor(i / 4) * 12}" width="10" height="8" rx="1.5" fill="${c[i % c.length]}"/>`).join("");

  function chips(container, options, current, onPick, extraClass = "") {
    container.replaceChildren(...Object.entries(options).map(([key, o]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `chip ${extraClass}${key === current ? " on" : ""}`;
      b.setAttribute("aria-pressed", String(key === current));
      if (extraClass === "theme") b.innerHTML = `<svg viewBox="0 0 60 40" aria-hidden="true">${ICONS[key](squares)}</svg>`;
      b.append(document.createTextNode(o.label));
      b.addEventListener("click", () => onPick(key));
      return b;
    }));
  }

  function toggles(container, rows, values, onToggle) {
    container.replaceChildren(...rows.map(([key, label, colour, disabled]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `dtog${values[key] ? " on" : ""}`;
      b.setAttribute("aria-pressed", String(!!values[key]));
      if (disabled) { b.disabled = true; b.title = disabled; }
      if (colour) { const sw = document.createElement("span"); sw.className = "swatch"; sw.style.background = colour; b.append(sw); }
      b.append(document.createTextNode(label));
      const t = document.createElement("span"); t.className = "tog"; b.append(t);
      b.addEventListener("click", () => onToggle(key));
      return b;
    }));
  }

  function render() {
    chips($("d-theme"), THEMES, st.theme, (k) => { if (k !== st.theme) st.nums = [{}, {}, {}]; st.theme = k; update(); }, "theme");
    chips($("d-view"), VIEWS, st.view, (k) => { st.view = k; update(); fit(); });
    chips($("d-angle"), { 40: { label: "Low angle" }, 55: { label: "Medium" }, 68: { label: "High angle" } }, String(st.angle), (k) => { st.angle = Number(k); if (st.view === "plan") st.view = "ne"; update(); fit(); });
    $("d-angle").hidden = st.view === "plan";
    const climate = CLIMATE_THEMES.includes(st.theme) && hasClimate();
    $("d-climate").hidden = !climate;
    if (climate) {
      const cs = ClimateUI.state, MON = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
      const months = {}; for (const mm of [3, 6, 9, 12, cs.month].sort((x, y) => x - y)) months[mm] = { label: `21 ${MON[mm - 1]}` + (mm === 6 ? " · summer" : mm === 12 ? " · winter" : "") };
      chips($("d-month"), months, String(cs.month), (k) => { ClimateUI.setTime(Number(k), null); update(); });
      const hours = {}; for (const hh of [9, 12, 15, 18, Math.round(cs.hour)].sort((x, y) => x - y)) hours[hh] = { label: ClimateUI.clock(hh) };
      chips($("d-hour"), hours, String(Math.round(cs.hour)), (k) => { ClimateUI.setTime(null, Number(k)); update(); });
      $("d-hour").hidden = st.theme === "sunhours";
    }
    chips($("d-page"), PAGES, st.page, (k) => { st.page = k; update(); fit(); });
    chips($("d-style"), STYLES, st.style, (k) => { st.style = k; update(); });
    toggles($("d-cats"), categories().map(([k, label, colour]) => [k, label, colour]), st.cats, (k) => { st.cats[k] = !st.cats[k]; update(); });
    const plan = st.view === "plan";
    toggles($("d-show"), [["title", "Title"], ["numbers", "Key numbers"], ["legend", "Legend"], ["north", "North arrow"],
      ["scale", "Scale bar", null, plan ? null : "Plan view only"], ["labels", "Map labels"], ["basemap", "Basemap"], ["sources", "Sources"]], st.show, (k) => { st.show[k] = !st.show[k]; update(); });
    $("d-title").placeholder = defaultTitle();
    $("d-subtitle").placeholder = defaultSubtitle();
    renderNums();
    for (const id of ["d-svg", "d-pdf"]) {
      $(id).disabled = !plan;
      $(id).title = plan ? "" : "Vectors are made from the Plan view: switch the camera to Plan";
    }
    $("d-hint").textContent = plan ? "SVG and PDF are vectors: every category is its own layer" : "Vectors (SVG, PDF) come from the Plan view · PNG works from any view";
  }

  function drawFrame() {
    const f = frameRect(), { W, H } = pageSize(), frame = $("d-frame");
    Object.assign(frame.style, { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w}px`, height: `${f.h}px` });
    $("d-tag").innerHTML = `<b>${PAGES[st.page].name}</b><span> · drag inside to move the camera, scroll to zoom</span>`;
    const mPerPx = (40075016.686 * Math.cos((ctx.map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** ctx.map.getZoom());
    const svg = $("d-overlay");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = pageOverlay(W, H, ctx.map.getBearing(), ctx.map.getPitch() < 1 ? mPerPx * (f.w / W) : 0);
  }

  // The wind simulation or the sun-hours picture finished a step: refresh the numbers and the page.
  let climateFrame = null;
  function climateChanged() {
    if (!open || climateFrame) return;
    climateFrame = requestAnimationFrame(() => { climateFrame = null; renderNums(); drawFrame(); });
  }

  function update() {
    if (!open) return;
    if (st.view === "plan") st.show.scale = st.show.scale; // kept, shown only in plan
    remember();
    render();
    paint();
    drawFrame();
  }

  // --- Open / close ------------------------------------------------------------------------------------------
  function show(title) {
    if (!ctx || open) return;
    open = true;
    const m = ctx.map;
    before = { center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() };
    ctx.clearFocus(); // an Ask answer's highlight would fight the theme's colours
    wasClimate = hasClimate() && ClimateUI.isOpen();
    if (wasClimate) ClimateUI.hide();
    st.title = title || "";
    $("d-title").value = st.title;
    $("d-subtitle").value = "";
    st.nums = [{}, {}, {}];
    document.body.classList.add("diagram");
    $("diagram-ui").hidden = false;
    update();
    fit();
  }
  function hide() {
    if (!open) return;
    open = false;
    document.body.classList.remove("diagram");
    $("diagram-ui").hidden = true;
    restore();
    if (before) ctx.map.easeTo({ ...before, duration: ctx.reduce ? 0 : 900 });
    if (wasClimate) ClimateUI.show();
  }

  function init(c) {
    ctx = c;
    $("d-title").addEventListener("input", (e) => { st.title = e.target.value; drawFrame(); });
    $("d-subtitle").addEventListener("input", (e) => { st.subtitle = e.target.value; drawFrame(); });
    $("d-nums-reset").addEventListener("click", () => { st.nums = [{}, {}, {}]; renderNums(); drawFrame(); });
    $("d-fit").addEventListener("click", () => fit());
    $("d-back").addEventListener("click", hide);
    $("d-png").addEventListener("click", exportPng);
    $("d-svg").addEventListener("click", exportSvg);
    $("d-pdf").addEventListener("click", exportPdf);
    ctx.map.on("move", () => { if (open) drawFrame(); });
    window.addEventListener("resize", () => { if (open) drawFrame(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && open && !/INPUT/.test(document.activeElement.tagName)) hide(); });
  }

  return { init, show, hide, isOpen: () => open, refresh: () => open && (paint(), drawFrame()), buildSvg, pageOverlay, state: st };
})();
