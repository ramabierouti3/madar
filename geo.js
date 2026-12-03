/*
 * geo.js: everything the explorer calculates. No page or map access, so Node can test it.
 *
 *   load(raw)            → decoded data with a fast spatial index
 *   catchment(d, c, r)   → what is inside a walking circle: people, buildings, floor area,
 *                          land-use mix, green share, amenities, heights
 *   ask(d, c, r, text)   → answers a plain-English question from the same numbers
 *   toDxf / toObj-free   → export of the selected area (local metres, circle centre = 0,0)
 *
 * Distances are straight-line ("as the crow flies"); walking time = distance ÷ 80 m/min.
 * Coordinates inside: metres on a flat local grid around the area (accurate to well under
 * 1% over a few km), converted from longitude/latitude.
 */
const Madar = (() => {
  const WALK = 80; // metres per minute
  const USE = {
    res: { label: "Residential", colour: "#F5D77E" },
    mix: { label: "Mixed use", colour: "#EE9585" },
    com: { label: "Commercial", colour: "#F5B27A" },
    civ: { label: "Community", colour: "#B3ACF2" },
    ind: { label: "Industrial", colour: "#AFC0CF" },
  };
  const GROUPS = {
    mosque: { label: "Mosques", one: "mosque", words: ["mosque", "masjid", "prayer"] },
    school: { label: "Schools", one: "school", words: ["school", "nursery", "kindergarten", "college", "university", "education"] },
    health: { label: "Clinics & hospitals", one: "clinic or hospital", words: ["clinic", "hospital", "health", "pharmac", "medical", "doctor"] },
    park: { label: "Parks & beaches", one: "park", words: ["park", "playground", "beach"] },
    food: { label: "Cafés & restaurants", one: "café or restaurant", words: ["restaurant", "cafe", "café", "coffee", "food", "eat"] },
    shop: { label: "Shops", one: "shop", words: ["shop", "store", "supermarket", "grocery", "mall", "retail"] },
    hotel: { label: "Hotels", one: "hotel", words: ["hotel", "lodging"] },
    office: { label: "Offices & services", one: "office", words: ["office", "bank", "service"] },
    civic: { label: "Civic & government", one: "civic building", words: ["government", "civic", "embassy", "library", "police", "museum"] },
    sport: { label: "Gyms & sport", one: "gym or sports place", words: ["gym", "sport", "fitness", "pool"] },
    transit: { label: "Bus stops", one: "bus stop", words: ["bus", "transit", "public transport", "metro"] },
    worship: { label: "Other worship", one: "place of worship", words: ["church", "temple", "worship"] },
  };
  const GREEN_LABEL = { grass: "Grass", park: "Park", garden: "Garden", pitch: "Sports pitch", playground: "Playground" };

  // --- Decoding -----------------------------------------------------------------------------
  function decodeRing(list) {
    const out = [];
    let x = 0, y = 0;
    for (let i = 0; i < list.length; i += 2) {
      x += list[i]; y += list[i + 1];
      out.push([x / 1e6, y / 1e6]);
    }
    return out;
  }

  /** Turns the packed file into usable data + a grid index (cells of 100 m) for fast lookups. */
  function load(raw) {
    const [W, S, E, N] = raw.bbox;
    const lat0 = (S + N) / 2, lon0 = (W + E) / 2;
    const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
    const toM = ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky];
    const toLL = ([x, y]) => [x / kx + lon0, y / ky + lat0];

    const buildings = raw.buildings.map(([u, h10, src, basis, name, ring], id) => {
      const ll = decodeRing(ring);
      const m = ll.map(toM);
      const area = polygonArea(m);
      const height = h10 / 10;
      return {
        id, use: raw.uses[u], height, floors: Math.max(1, Math.round(height / 3.5)),
        heightSource: ["recorded", "from floors", "estimated"][src],
        useBasis: ["recorded", "from land use", "inferred"][basis],
        name, ll, m, area, c: centroid(m),
      };
    });
    const places = raw.places.map(([g, lon, lat, name, described], id) => ({ id, group: g, name, described: !!described, ll: [lon / 1e6, lat / 1e6], m: toM([lon / 1e6, lat / 1e6]) }));
    const greens = raw.greens.map(([cls, ring], id) => {
      const ll = decodeRing(ring);
      const m = ll.map(toM);
      return { id, cls, ll, m, box: bbox(m) };
    });
    const pop = raw.pop.map(([lon, lat, v]) => ({ m: toM([lon / 1e6, lat / 1e6]), v }));
    const roads = raw.roads.map(([k, line]) => ({ k, ll: decodeRing(line) }));
    const districts = (raw.districts || []).map(([en, ar, lon, lat]) => ({ en, ar, ll: [lon / 1e6, lat / 1e6] }));

    const index = (items, at) => {
      const grid = new Map();
      items.forEach((it) => {
        const [x, y] = at(it);
        const k = `${Math.floor(x / 100)},${Math.floor(y / 100)}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(it);
      });
      return grid;
    };
    return {
      raw, toM, toLL, buildings, places, greens, pop, roads, districts, sources: raw.sources, area: raw.area,
      grid: { b: index(buildings, (b) => b.c), p: index(places, (p) => p.m), pop: index(pop, (p) => p.m) },
    };
  }

  /** Everything in a grid index within r metres of point c (by its anchor point). */
  function near(grid, at, c, r) {
    const out = [];
    const x0 = Math.floor((c[0] - r) / 100), x1 = Math.floor((c[0] + r) / 100);
    const y0 = Math.floor((c[1] - r) / 100), y1 = Math.floor((c[1] + r) / 100);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      for (const it of grid.get(`${i},${j}`) || []) {
        const p = at(it);
        if (Math.hypot(p[0] - c[0], p[1] - c[1]) <= r) out.push(it);
      }
    }
    return out;
  }

  // --- Geometry ----------------------------------------------------------------------------------
  function polygonArea(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      s += x1 * y2 - x2 * y1;
    }
    return Math.abs(s) / 2;
  }
  function centroid(pts) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      const f = x1 * y2 - x2 * y1;
      a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
    }
    if (Math.abs(a) < 1e-9) return pts[0];
    return [cx / (3 * a), cy / (3 * a)];
  }
  function bbox(pts) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [x, y] of pts) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
    return [a, b, c, d];
  }
  function contains(pts, [px, py]) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  /** A circle as a polygon (n corners), in longitude/latitude, for drawing on the map. */
  function circleLL(d, c, r, n = 96) {
    const ring = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      ring.push(d.toLL([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]));
    }
    return ring;
  }

  // --- The catchment ------------------------------------------------------------------------------
  /** Green share by sampling a 10 m grid inside the circle (handles overlapping green areas). */
  function greenShare(d, c, r) {
    const cand = d.greens.filter((g) => g.box[2] >= c[0] - r && g.box[0] <= c[0] + r && g.box[3] >= c[1] - r && g.box[1] <= c[1] + r);
    if (!cand.length) return { share: 0, area: 0 };
    const step = Math.max(5, r / 90);
    let all = 0, green = 0;
    for (let x = c[0] - r; x <= c[0] + r; x += step) {
      for (let y = c[1] - r; y <= c[1] + r; y += step) {
        if (Math.hypot(x - c[0], y - c[1]) > r) continue;
        all++;
        for (const g of cand) {
          if (x < g.box[0] || x > g.box[2] || y < g.box[1] || y > g.box[3]) continue;
          if (contains(g.m, [x, y])) { green++; break; }
        }
      }
    }
    return { share: all ? green / all : 0, area: all ? (green / all) * Math.PI * r * r : 0 };
  }

  function catchment(d, c, r, opts = {}) {
    const buildings = near(d.grid.b, (b) => b.c, c, r);
    const places = near(d.grid.p, (p) => p.m, c, r);
    const cells = near(d.grid.pop, (p) => p.m, c, r);
    const people = cells.reduce((s, p) => s + p.v, 0);
    const areaHa = (Math.PI * r * r) / 10000;

    const mix = Object.fromEntries(Object.keys(USE).map((k) => [k, 0]));
    let floorArea = 0, footprint = 0, inferred = 0, estimated = 0, tallest = null;
    const floorsHist = [0, 0, 0, 0, 0, 0]; // 1–2, 3–5, 6–10, 11–20, 21–40, 41+
    for (const b of buildings) {
      const fa = b.area * b.floors;
      floorArea += fa; footprint += b.area;
      mix[b.use] += fa;
      if (b.useBasis === "inferred") inferred += fa;
      if (b.heightSource === "estimated") estimated++;
      const f = b.floors;
      floorsHist[f <= 2 ? 0 : f <= 5 ? 1 : f <= 10 ? 2 : f <= 20 ? 3 : f <= 40 ? 4 : 5]++;
      if (!tallest || b.height > tallest.height) tallest = b;
    }
    const amenities = Object.fromEntries(Object.keys(GROUPS).map((k) => [k, 0]));
    for (const p of places) amenities[p.group] = (amenities[p.group] || 0) + 1;
    // Green share is the slowest part: skipped while dragging (opts.green === false).
    const green = opts.green === false ? { share: NaN, area: NaN } : greenShare(d, c, r);

    return {
      centre: c, radius: r, minutes: r / WALK, areaHa,
      people, density: areaHa ? people / areaHa : 0,
      buildings, places, count: buildings.length,
      floorArea, footprint, far: floorArea / (Math.PI * r * r), coverage: footprint / (Math.PI * r * r),
      mix: Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, floorArea ? v / floorArea : 0])),
      inferredShare: floorArea ? inferred / floorArea : 0,
      estimatedShare: buildings.length ? estimated / buildings.length : 0,
      floorsHist, tallest, amenities, green,
    };
  }

  /** Nearest place of a group to a point (whole area), with distance in metres. */
  function nearest(d, group, c) {
    let best = null;
    for (const p of d.places) {
      if (p.group !== group) continue;
      const dist = Math.hypot(p.m[0] - c[0], p.m[1] - c[1]);
      if (!best || dist < best.dist) best = { place: p, dist };
    }
    return best;
  }

  // --- Asking questions ---------------------------------------------------------------------------
  const fmt = (n, dp = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  // How numbers are shown (metric / imperial): units.js in the browser, metric defaults in tests.
  const U = () => (typeof Units !== "undefined" ? Units : require("./units.js"));

  /** Which amenity group a question is about (first match wins). */
  function groupIn(text) {
    const t = text.toLowerCase();
    // Words must start a word ("eat" must not match "weather").
    for (const [k, g] of Object.entries(GROUPS)) if (g.words.some((w) => new RegExp(`(^|[^a-z])${w}`).test(t))) return k;
    return null;
  }
  /** "15 min", "15-minute", "1.2 km", "500 m", "0.5 mi", "1000 ft" → metres, or null. */
  function distanceIn(text) {
    const t = text.toLowerCase();
    let m = t.match(/(\d+(?:\.\d+)?)\s*-?\s*min/);
    if (m) return Number(m[1]) * WALK;
    m = t.match(/(\d+(?:\.\d+)?)\s*km/);
    if (m) return Number(m[1]) * 1000;
    m = t.match(/(\d+(?:\.\d+)?)\s*(?:mi|miles?)\b/);
    if (m) return Number(m[1]) * 1609.344;
    m = t.match(/(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)\b/);
    if (m) return Number(m[1]) / 3.28084;
    m = t.match(/(\d+(?:\.\d+)?)\s*m(?:etres?|eters?)?\b/);
    if (m) return Number(m[1]);
    return null;
  }

  /**
   * Answers a question about the current circle (centre c, radius r).
   * Returns { title, nums: [{ value, label }], text, sources, show: { places, buildings, radius } } or a
   * "not understood" answer listing what can be asked. Every number comes from the data.
   */
  function ask(d, c, r, question) {
    const text = String(question || "").trim();
    const t = text.toLowerCase();
    const radius = distanceIn(t) || r;
    const minutes = Math.round(radius / WALK);
    const area = catchment(d, c, radius);
    const group = groupIn(t);
    const src = (...keys) => keys.map((k) => d.sources[k]).filter(Boolean);

    // Gap: homes too far from a group ("where is ... missing / far from ...").
    if (group && /(gap|missing|far from|beyond|lack|underserved|without)/.test(t)) {
      const g = GROUPS[group];
      const reach = distanceIn(t) || 10 * WALK;
      const homes = area.buildings.filter((b) => b.use === "res" || b.use === "mix");
      const targets = d.places.filter((p) => p.group === group);
      const far = homes.filter((b) => !targets.some((p) => Math.hypot(p.m[0] - b.c[0], p.m[1] - b.c[1]) <= reach));
      const farFloor = far.reduce((s, b) => s + b.area * b.floors, 0);
      const allFloor = homes.reduce((s, b) => s + b.area * b.floors, 0);
      const share = allFloor ? farFloor / allFloor : 0;
      return {
        title: `Homes more than ${Math.round(reach / WALK)} min from a ${g.one}`,
        nums: [{ value: fmt(far.length), label: "home buildings beyond" }, { value: `${fmt(share * 100)}%`, label: "of home floor area" },
          { value: fmt(targets.filter((p) => Math.hypot(p.m[0] - c[0], p.m[1] - c[1]) <= radius + reach).length), label: `${g.label.toLowerCase()} nearby` }],
        text: far.length
          ? `${fmt(far.length)} of ${fmt(homes.length)} residential and mixed-use buildings in this circle are more than ${Math.round(reach / WALK)} minutes' walk (straight line) from any ${g.one}. They are highlighted on the map.`
          : `Every residential and mixed-use building in this circle is within ${Math.round(reach / WALK)} minutes' walk (straight line) of a ${g.one}.`,
        sources: src("places", "buildings"),
        show: { buildings: far.map((b) => b.id), places: targets.map((p) => p.id), radius },
      };
    }

    // Nearest.
    if (group && /(nearest|closest)/.test(t)) {
      const n = nearest(d, group, c);
      if (!n) return { title: `No ${GROUPS[group].label.toLowerCase()} recorded`, nums: [], text: "The data has none of these in this area.", sources: src("places"), show: {} };
      return {
        title: `Nearest ${GROUPS[group].one}`,
        nums: [{ value: U().len(n.dist), label: "straight line" }, { value: `${fmt(Math.max(1, Math.round(n.dist / WALK)))} min`, label: "walk, approx." }],
        text: `${n.place.name || `An unnamed ${GROUPS[group].one}`} is the closest to the centre of the circle.`,
        sources: src("places"),
        show: { places: [n.place.id], flyTo: n.place.ll },
      };
    }

    // Count / where.
    if (group) {
      const g = GROUPS[group];
      const list = area.places.filter((p) => p.group === group)
        .map((p) => ({ p, dist: Math.hypot(p.m[0] - c[0], p.m[1] - c[1]) })).sort((a, b) => a.dist - b.dist);
      const avg = list.length ? list.reduce((s, x) => s + x.dist, 0) / list.length : 0;
      return {
        title: `${g.label} within ${minutes} min`,
        nums: [{ value: fmt(list.length), label: `${g.label.toLowerCase()} in reach` },
          ...(list.length ? [{ value: `${fmt(list[0].dist / WALK, 1)} min`, label: "closest, walk approx." }, { value: `${fmt(avg / WALK, 1)} min`, label: "average walk" }] : [])],
        text: list.length
          ? `Closest: ${list.slice(0, 3).map((x) => x.p.name || `unnamed ${g.one}`).join(", ")}.`
          : `None recorded within ${minutes} minutes. Try a bigger circle or ask for the nearest ${g.one}.`,
        sources: src("places"),
        show: { places: list.map((x) => x.p.id), radius },
      };
    }

    // Green.
    if (/(green|tree|shade|open space|landscape)/.test(t)) {
      const perPerson = area.people ? area.green.area / area.people : 0;
      return {
        title: `Green space within ${minutes} min`,
        nums: [{ value: `${fmt(area.green.share * 100, 1)}%`, label: "of the circle" }, { value: U().land(area.green.area, 1), label: "green area" },
          { value: `${fmt(U().areaValue(perPerson), 1)} ${U().areaUnit()}`, label: "per resident" }],
        text: "Counted from mapped grass, parks, gardens, pitches and playgrounds. Private gardens are often not mapped, so the real figure may be higher.",
        sources: src("landuse", "population"),
        show: { greens: true, radius },
      };
    }

    // Tallest.
    if (/(tall|highest|height|skyline|floors)/.test(t)) {
      const top = area.buildings.slice().sort((a, b) => b.height - a.height).slice(0, 5);
      const recorded = top.filter((b) => b.heightSource !== "estimated").length;
      return {
        title: `Tallest buildings within ${minutes} min`,
        nums: top.slice(0, 3).map((b) => ({ value: U().height(b.height), label: b.name || `${USE[b.use].label}, ${b.heightSource}` })),
        text: `${recorded} of the top ${top.length} have a recorded height or floor count; the rest are estimated from nearby buildings.`,
        sources: src("buildings"),
        show: { buildings: top.map((b) => b.id), radius },
      };
    }

    // People / density.
    if (/(people|population|resident|density|live|crowd)/.test(t)) {
      return {
        title: `People within ${minutes} min`,
        nums: [{ value: fmt(area.people), label: "residents" }, { value: fmt(U().perLand(area.density)), label: `per ${U().landWord()}` },
          { value: fmt(U().areaValue(area.floorArea / Math.max(1, area.people))), label: `${U().areaUnit()} floor area per person` }],
        text: "Residents from the WorldPop 2025 100 m population grid, counted where a grid cell's centre is inside the circle.",
        sources: src("population", "buildings"),
        show: { radius },
      };
    }

    // Land use.
    if (/(land use|land-use|use mix|mix|residential|commercial|zoning|uses)/.test(t)) {
      const order = Object.entries(area.mix).sort((a, b) => b[1] - a[1]);
      return {
        title: `Land-use mix within ${minutes} min`,
        nums: order.slice(0, 3).map(([k, v]) => ({ value: `${fmt(v * 100)}%`, label: USE[k].label })),
        text: `By estimated floor area. ${fmt(area.inferredShare * 100)}% is marked residential only because nothing else is recorded there.`,
        sources: src("buildings", "places", "landuse"),
        show: { radius },
      };
    }

    return {
      title: "Try asking about places, green, people, heights or land use",
      nums: [],
      text: "For example: “How many schools are within 10 minutes?”, “Where are homes far from a clinic?”, “Nearest mosque”, “How green is this area?”, “Tallest buildings”, “Land-use mix”.",
      sources: [],
      show: {},
      notUnderstood: true,
    };
  }

  // --- Export: DXF ---------------------------------------------------------------------------------
  const LAYER = { res: ["MADAR-RESIDENTIAL", 2], mix: ["MADAR-MIXED-USE", 30], com: ["MADAR-COMMERCIAL", 40], civ: ["MADAR-COMMUNITY", 200], ind: ["MADAR-INDUSTRIAL", 8] };
  const num = (n) => { const r = Math.round(n * 1000) / 1000; return String(Object.is(r, -0) ? 0 : r); };

  /**
   * R12 DXF of the area in the circle, metres, circle centre at 0,0, north up.
   * Buildings are closed polylines with THICKNESS = height, so AutoCAD and Rhino show them as
   * extruded walls; green areas, road centre lines and the circle are on their own layers.
   */
  function toDxf(d, area, opts = {}) {
    const [cx, cy] = area.centre;
    const out = [];
    const add = (...p) => out.push(...p);
    const layers = [...Object.values(LAYER), ["MADAR-GREEN", 3], ["MADAR-ROADS", 9], ["MADAR-FOOTPATHS", 254], ["MADAR-CATCHMENT", 1]];
    add("0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "9", "$INSUNITS", "70", "6", "0", "ENDSEC");
    add("0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", String(layers.length));
    for (const [name, colour] of layers) add("0", "LAYER", "2", name, "70", "0", "62", String(colour), "6", "CONTINUOUS");
    add("0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES");
    const poly = (pts, layer, closed, thickness) => {
      add("0", "POLYLINE", "8", layer, "66", "1", "70", closed ? "1" : "0", ...(thickness ? ["39", num(thickness)] : []), "10", "0", "20", "0", "30", "0");
      for (const [x, y] of pts) add("0", "VERTEX", "8", layer, "10", num(x - cx), "20", num(y - cy), "30", "0");
      add("0", "SEQEND", "8", layer);
    };
    for (const b of area.buildings) poly(b.m, LAYER[b.use][0], true, opts.flat ? 0 : b.height);
    const r = area.radius;
    for (const g of d.greens) {
      if (g.box[2] < cx - r || g.box[0] > cx + r || g.box[3] < cy - r || g.box[1] > cy + r) continue;
      if (g.m.some((p) => Math.hypot(p[0] - cx, p[1] - cy) <= r)) poly(g.m, "MADAR-GREEN", true);
    }
    for (const road of d.roads) {
      const m = road.ll.map(d.toM);
      if (m.some((p) => Math.hypot(p[0] - cx, p[1] - cy) <= r)) poly(m, road.k >= 5 ? "MADAR-FOOTPATHS" : "MADAR-ROADS", false);
    }
    const ring = [];
    for (let i = 0; i < 96; i++) ring.push([cx + r * Math.cos((i / 96) * 2 * Math.PI), cy + r * Math.sin((i / 96) * 2 * Math.PI)]);
    poly(ring, "MADAR-CATCHMENT", true);
    add("0", "ENDSEC", "0", "EOF");
    return out.join("\r\n") + "\r\n";
  }

  /** One row per building in the circle, for Excel. */
  function toCsv(d, area) {
    const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const rows = [["id", "use", "use basis", "height m", "height source", "floors", "footprint m2", "floor area m2 (est.)", "name", "longitude", "latitude", "distance from centre m"]];
    for (const b of area.buildings) {
      const ll = d.toLL(b.c);
      rows.push([b.id, USE[b.use].label, b.useBasis, Math.round(b.height * 10) / 10, b.heightSource, b.floors, Math.round(b.area),
        Math.round(b.area * b.floors), b.name, ll[0].toFixed(6), ll[1].toFixed(6), Math.round(Math.hypot(b.c[0] - area.centre[0], b.c[1] - area.centre[1]))]);
    }
    return "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
  }

  return { toCsv, WALK, USE, GROUPS, GREEN_LABEL, load, near, polygonArea, centroid, contains, circleLL, catchment, nearest, ask, distanceIn, groupIn, toDxf, LAYER };
})();

if (typeof module !== "undefined") module.exports = Madar;
