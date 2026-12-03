/*
 * climate.js: sun, shadows, shade on streets and the coolest walking route. No page access, so Node can test it.
 *
 *   sun(month, hour, day)       → where the sun is in Abu Dhabi (altitude, azimuth from north, degrees)
 *   shadows(d, centre, r, sun)  → shadow pieces cast on the ground by the buildings near the circle
 *   streets(d, centre, r)       → points every 5 m along streets and paths in the circle (+ a walking network)
 *   shadeShare(points, index)   → share of those points in shadow
 *   route(net, from, to, shade) → shortest and coolest walking routes along the streets
 *
 * Shadows: each building is pushed away from the sun by height ÷ tan(altitude). Its shadow is the
 * footprint, the pushed copy, and one four-sided piece per wall in between (exactly like sweeping
 * the footprint). Buildings only: trees, awnings and terrain are not modelled. Times are local
 * clock time in the UAE (UTC+4, no daylight saving).
 */
const Climate = (() => {
  const LAT = 24.47, LON = 54.37, TZ = 4;
  const rad = Math.PI / 180;
  const DAYS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

  /** Sun position for the given month (1–12), clock hour (decimal) and day of month (default 21st). */
  function sun(month, hour, day = 21, lat = LAT, lon = LON, tz = TZ) {
    const n = DAYS[month - 1] + day;
    const dec = 23.44 * Math.sin((2 * Math.PI * (284 + n)) / 365) * rad;
    const b = (2 * Math.PI * (n - 81)) / 364;
    const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // minutes
    const solar = hour + (4 * (lon - 15 * tz) + eot) / 60;
    const h = 15 * (solar - 12) * rad;
    const L = lat * rad;
    const alt = Math.asin(Math.sin(L) * Math.sin(dec) + Math.cos(L) * Math.cos(dec) * Math.cos(h));
    let az = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(L) - Math.tan(dec) * Math.cos(L)) + Math.PI;
    az = ((az % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    return { altitude: alt / rad, azimuth: az / rad, up: alt > 0.5 * rad };
  }

  /** Sunrise and sunset clock hours for a month (to 1/4 h). */
  function daylight(month, day = 21) {
    let rise = null, set = null;
    for (let t = 4; t <= 21; t += 0.25) {
      const up = sun(month, t, day).up;
      if (up && rise === null) rise = t;
      if (up) set = t;
    }
    return { rise, set };
  }

  const compass = (az) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(az / 45) % 8];

  /** Shadow vector per metre of height (in local metres, x east, y north). */
  function offset(s) {
    const k = 1 / Math.tan(Math.max(1, s.altitude) * rad);
    return [-Math.sin(s.azimuth * rad) * k, -Math.cos(s.azimuth * rad) * k];
  }

  /**
   * Shadow pieces for buildings that can shade the circle (centre c, radius r, in local metres).
   * Returns { pieces: [[x,y]…][], index } — index is a 25 m grid for quick "is this point shaded?".
   */
  function shadows(d, c, r, s) {
    const pieces = [];
    if (!s.up) return { pieces, index: new Map(), night: true };
    const [ox, oy] = offset(s);
    const reach = r + Math.min(600, 200 * Math.hypot(ox, oy));
    for (const b of Madar_near(d, c, reach)) {
      const dx = ox * b.height, dy = oy * b.height;
      const moved = b.m.map(([x, y]) => [x + dx, y + dy]);
      pieces.push(b.m, moved);
      for (let i = 0; i < b.m.length; i++) {
        const j = (i + 1) % b.m.length;
        pieces.push([b.m[i], b.m[j], moved[j], moved[i]]);
      }
    }
    return { pieces, index: indexPieces(pieces) };
  }
  // geo.js's spatial search (Madar.near) in the browser and in Node.
  function Madar_near(d, c, r) {
    const M = typeof Madar !== "undefined" ? Madar : require("./geo.js");
    return M.near(d.grid.b, (b) => b.c, c, r);
  }

  function indexPieces(pieces) {
    const index = new Map();
    pieces.forEach((p) => {
      let a = Infinity, b = Infinity, cc = -Infinity, e = -Infinity;
      for (const [x, y] of p) { if (x < a) a = x; if (y < b) b = y; if (x > cc) cc = x; if (y > e) e = y; }
      p.box = [a, b, cc, e];
      for (let gx = Math.floor(a / 25); gx <= Math.floor(cc / 25); gx++) for (let gy = Math.floor(b / 25); gy <= Math.floor(e / 25); gy++) {
        const k = `${gx},${gy}`;
        if (!index.has(k)) index.set(k, []);
        index.get(k).push(p);
      }
    });
    return index;
  }

  function inside(pts, px, py) {
    let ins = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  }
  /** Is the point [x, y] (local metres) in shadow? */
  function shaded(index, x, y) {
    const list = index.get(`${Math.floor(x / 25)},${Math.floor(y / 25)}`);
    if (!list) return false;
    for (const p of list) {
      if (x < p.box[0] || x > p.box[2] || y < p.box[1] || y > p.box[3]) continue;
      if (inside(p, x, y)) return true;
    }
    return false;
  }

  /**
   * Streets and paths in and around the circle: sample points every `step` m (inside the circle, for the
   * shade share) and a walking network (nodes at line ends and corners, edges along the lines) that
   * reaches `extra` m beyond the circle so routes can leave it. Motorways are left out of walking.
   */
  function streets(d, c, r, step = 5, extra = 400) {
    const points = [];
    const nodes = new Map(); // "x,y" → id
    const xy = [];
    const adj = [];
    const key = ([x, y]) => `${Math.round(x * 2)},${Math.round(y * 2)}`; // 0.5 m snapping
    const node = (p) => {
      const k = key(p);
      if (!nodes.has(k)) { nodes.set(k, xy.length); xy.push(p); adj.push([]); }
      return nodes.get(k);
    };
    const edges = [];
    for (const road of d.roads) {
      if (road.k === 0) continue; // motorways and trunk roads: not for walking
      const m = road.ll.map(d.toM);
      if (!m.some((p) => Math.hypot(p[0] - c[0], p[1] - c[1]) <= r + extra)) continue;
      for (let i = 1; i < m.length; i++) {
        const a = m[i - 1], b = m[i];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.01) continue;
        const ia = node(a), ib = node(b);
        const samples = [];
        for (let t = step / 2; t < len; t += step) samples.push([a[0] + ((b[0] - a[0]) * t) / len, a[1] + ((b[1] - a[1]) * t) / len]);
        const e = { a: ia, b: ib, len, samples, kind: road.k };
        edges.push(e);
        adj[ia].push(e); adj[ib].push(e);
        if (road.k >= 3) for (const p of samples) if (Math.hypot(p[0] - c[0], p[1] - c[1]) <= r) points.push(p);
      }
    }
    return { points, net: { xy, adj, edges } };
  }

  function shadeShare(points, index) {
    if (!points.length) return 0;
    let n = 0;
    for (const [x, y] of points) if (shaded(index, x, y)) n++;
    return n / points.length;
  }

  /** Share of each edge's samples in shadow (cached on the edges for the current sun). */
  function edgeSun(net, index) {
    for (const e of net.edges) {
      if (!e.samples.length) { e.sun = 0; continue; }
      let s = 0;
      for (const [x, y] of e.samples) if (!shaded(index, x, y)) s++;
      e.sun = s / e.samples.length;
    }
  }

  function nearestNode(net, p) {
    let best = -1, bd = Infinity;
    net.xy.forEach((q, i) => {
      if (!net.adj[i].length) return;
      const dd = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (dd < bd) { bd = dd; best = i; }
    });
    return best;
  }

  /** Dijkstra with a binary heap. cost(e) = edge cost. Returns { nodes: [ids], edges: [e] } or null. */
  function dijkstra(net, from, to, cost) {
    const n = net.xy.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Array(n).fill(null);
    const heap = [[0, from]];
    dist[from] = 0;
    const push = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    while (heap.length) {
      const [du, u] = pop();
      if (du > dist[u]) continue;
      if (u === to) break;
      for (const e of net.adj[u]) {
        const v = e.a === u ? e.b : e.a;
        const nd = du + cost(e);
        if (nd < dist[v]) { dist[v] = nd; prev[v] = e; push([nd, v]); }
      }
    }
    if (!Number.isFinite(dist[to])) return null;
    const edges = [];
    const nodes = [to];
    for (let v = to; v !== from;) {
      const e = prev[v];
      edges.push(e);
      v = e.a === v ? e.b : e.a;
      nodes.push(v);
    }
    return { nodes: nodes.reverse(), edges: edges.reverse() };
  }

  /**
   * Shortest and coolest routes from point `from` to point `to` (local metres).
   * Coolest: every sunny metre counts as `penalty` metres, so it takes detours through shade,
   * but never more than about 1.5× the shortest length.
   */
  function route(net, from, to, index, penalty = 3) {
    edgeSun(net, index);
    const a = nearestNode(net, from), b = nearestNode(net, to);
    if (a < 0 || b < 0) return null;
    const summary = (r) => {
      if (!r) return null;
      let len = 0, sunLen = 0;
      for (const e of r.edges) { len += e.len; sunLen += e.len * e.sun; }
      return { line: r.nodes.map((i) => net.xy[i]), length: len, shade: len ? 1 - sunLen / len : 1, minutes: len / 80 };
    };
    const shortest = summary(dijkstra(net, a, b, (e) => e.len));
    let coolest = summary(dijkstra(net, a, b, (e) => e.len * (1 + penalty * e.sun)));
    if (coolest && shortest && coolest.length > shortest.length * 1.5) coolest = summary(dijkstra(net, a, b, (e) => e.len * (1 + 1 * e.sun)));
    return { shortest, coolest };
  }

  /** Whole-day shade on each street sample: share of daylight hours in shadow (hourly). */
  function dayShade(d, c, r, month, points) {
    const { rise, set } = daylight(month);
    const hours = [];
    for (let t = Math.ceil(rise + 0.5); t <= Math.floor(set - 0.5); t++) hours.push(t);
    const counts = new Array(points.length).fill(0);
    for (const t of hours) {
      const { index } = shadows(d, c, r, sun(month, t));
      points.forEach(([x, y], i) => { if (shaded(index, x, y)) counts[i]++; });
    }
    return { hours, share: counts.map((n) => n / Math.max(1, hours.length)) };
  }

  /** UTCI category name and colour. */
  function stress(u) {
    if (u > 46) return { label: "Extreme heat stress", colour: "#9F2A12" };
    if (u > 38) return { label: "Very strong heat stress", colour: "#D9542B" };
    if (u > 32) return { label: "Strong heat stress", colour: "#F2994A" };
    if (u > 26) return { label: "Moderate heat stress", colour: "#F7C873" };
    if (u > 9) return { label: "No thermal stress", colour: "#9BD3A6" };
    return { label: "Cool", colour: "#9CC7E0" };
  }

  return { LAT, LON, TZ, sun, daylight, compass, offset, shadows, shaded, streets, shadeShare, route, dayShade, stress, dijkstra, indexPieces };
})();

if (typeof module !== "undefined") module.exports = Climate;
