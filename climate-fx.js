/*
 * climate-fx.js: the moving pictures of Climate mode, drawn on a transparent canvas over the map.
 *
 *   wind(opts)      → runs the wind simulation (wind.js) in a background worker and animates thousands
 *                     of streaks that drift with it, coloured calm (purple) → fast (yellow)
 *   sunPath(opts)   → a dome over the circle: today's path of the sun, the solstices, hour marks and a
 *                     glowing sun at the chosen time
 *   sunHours(opts)  → a picture of the ground coloured by hours of direct sun over the day (from the
 *                     building shadows every half hour), placed on the map under the buildings
 *
 * Points are projected with MapLibre's own camera matrix, so they sit right in 2D and in 3D.
 */
const ClimateFX = (() => {
  let ctx = null, canvas = null, g = null, raf = null, last = 0;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const phone = () => document.body.classList.contains("mobile");

  // --- Projection: local metres (x east, y north, z up) → screen pixels -----------------------------------
  let P = null;
  function updateProjection() {
    const { map, D } = ctx, t = map.transform, c = ctx.area().centre;
    const world = (p) => { const mc = maplibregl.MercatorCoordinate.fromLngLat(D.toLL(p)); return [mc.x * t.worldSize, mc.y * t.worldSize]; };
    const o = world(c), e = world([c[0] + 1000, c[1]]), n = world([c[0], c[1] + 1000]);
    const ax = (e[0] - o[0]) / 1000, ay = (e[1] - o[1]) / 1000, bx = (n[0] - o[0]) / 1000, by = (n[1] - o[1]) / 1000;
    const m = t.pixelMatrix; // column-major 4×4, z in metres
    P = [];
    for (let i = 0; i < 4; i++) {
      const r0 = m[i], r1 = m[4 + i], r2 = m[8 + i], r3 = m[12 + i];
      P.push([r0 * ax + r1 * ay, r0 * bx + r1 * by, r2, r0 * o[0] + r1 * o[1] + r3]);
    }
    P.cx = c[0]; P.cy = c[1];
  }
  const out = [0, 0];
  function proj(x, y, z = 0) {
    const dx = x - P.cx, dy = y - P.cy;
    const w = P[3][0] * dx + P[3][1] * dy + P[3][2] * z + P[3][3];
    out[0] = (P[0][0] * dx + P[0][1] * dy + P[0][2] * z + P[0][3]) / w;
    out[1] = (P[1][0] * dx + P[1][1] * dy + P[1][2] * z + P[1][3]) / w;
    return w > 0;
  }

  // --- Canvas -------------------------------------------------------------------------------------------
  function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement("canvas");
    canvas.className = "cl-fx";
    ctx.map.getCanvasContainer().appendChild(canvas);
    g = canvas.getContext("2d");
    resize();
    ctx.map.on("resize", resize);
  }
  function resize() {
    if (!canvas) return;
    const el = ctx.map.getCanvas(), dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(el.clientWidth * dpr); canvas.height = Math.round(el.clientHeight * dpr);
    canvas.style.width = el.clientWidth + "px"; canvas.style.height = el.clientHeight + "px";
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function loop(t) {
    raf = null;
    const dt = Math.min(0.05, last ? (t - last) / 1000 : 0.016);
    last = t;
    if (!active()) { if (g) g.clearRect(0, 0, canvas.width, canvas.height); last = 0; return; }
    updateProjection();
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (W.on && W.shown) { if (W.style === "lines") drawLines(); else { if (!reduce) moveParticles(dt); drawWind(); } }
    if (S.on) drawSunPath();
    raf = requestAnimationFrame(loop);
  }
  const active = () => (W.on && W.shown) || S.on;
  function kick() { ensureCanvas(); if (!raf) raf = requestAnimationFrame(loop); }

  // --- Wind --------------------------------------------------------------------------------------------------
  const READY = 450, TOTAL = 2400;
  const W = { style: "particles", on: false, key: "", shown: null, pending: null, cache: new Map(), speed: 5, job: 0, worker: null, onUpdate: null, lines: null };

  function makeWorker() {
    try {
      const src = `const makeSolver = ${Wind.makeSolver.toString()};
        let job = 0;
        onmessage = (e) => {
          const d = e.data; job = d.id;
          const s = makeSolver(d.N, d.N, d.solid, 0.12);
          let n = 0;
          const run = () => {
            if (job !== d.id) return;
            s.step(20); n += 20;
            if (n % 60 === 0 || n >= d.total) { const f = s.field(); postMessage({ id: d.id, steps: n, ux: f.ux.slice(), uy: f.uy.slice() }); }
            if (n < d.total) setTimeout(run, 0);
          };
          run();
        };`;
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      w.onmessage = (e) => receive(e.data);
      w.onerror = () => { W.worker = false; };
      return w;
    } catch (e) { return false; }
  }
  // Main-thread fallback (no Worker): a few steps per frame.
  function runHere(id, grid) {
    const s = Wind.makeSolver(grid.N, grid.N, grid.solid, 0.12);
    let n = 0;
    const run = () => {
      if (W.job !== id) return;
      s.step(4); n += 4;
      if (n % 60 === 0 || n >= TOTAL) { const f = s.field(); receive({ id, steps: n, ux: f.ux.slice(), uy: f.uy.slice() }); }
      if (n < TOTAL) setTimeout(run, 0);
    };
    run();
  }
  function receive(m) {
    if (m.id !== W.job || !W.pending) return;
    const p = W.pending;
    p.ux = m.ux; p.uy = m.uy; p.steps = m.steps;
    // The first run shows the flow as it develops; later runs swap in once the new flow has settled a little.
    if (!W.shown || W.shown === p || m.steps >= READY) {
      const fresh = W.shown !== p;
      W.shown = p; W.lines = null;
      if (fresh) respawnAll();
    }
    if (W.shown === p && (m.steps % 240 === 0 || m.steps >= TOTAL)) W.lines = null; // flow lines follow the settling flow
    if (m.steps >= TOTAL) { W.cache.set(p.key, p); if (W.cache.size > 10) W.cache.delete(W.cache.keys().next().value); }
    if (W.shown === p && W.onUpdate && (m.steps === 60 || m.steps % 300 === 0 || m.steps >= TOTAL || m.steps === READY - (READY % 60) + 60)) W.onUpdate(status());
    kick();
  }
  function status() {
    const s = W.shown;
    return { grid: s && s.grid, ux: s && s.ux, uy: s && s.uy, progress: s ? Math.min(1, s.steps / READY) : 0, done: !!(s && s.steps >= TOTAL), key: s && s.key };
  }

  /** opts: { on, key, build() → Wind.grid(...), speed (m/s), onUpdate(status) } */
  function wind(opts) {
    W.on = !!opts.on;
    if (opts.speed != null) W.speed = opts.speed;
    if (opts.onUpdate) W.onUpdate = opts.onUpdate;
    if (W.on && opts.key && opts.key !== W.key) {
      W.key = opts.key;
      const hit = W.cache.get(opts.key);
      W.job++;
      if (hit) { W.pending = hit; W.shown = hit; W.lines = null; respawnAll(); if (W.onUpdate) W.onUpdate(status()); }
      else {
        const grid = opts.build();
        W.pending = { key: opts.key, grid, ux: null, uy: null, steps: 0 };
        if (W.worker == null) W.worker = makeWorker();
        if (W.worker) W.worker.postMessage({ id: W.job, N: grid.N, solid: grid.solid, total: TOTAL });
        else runHere(W.job, grid);
        if (W.onUpdate) W.onUpdate({ ...status(), progress: W.shown ? status().progress : 0, busy: true });
      }
    }
    kick();
    return status();
  }
  const windStatus = () => status();
  function windStyle(s) { W.style = s; W.lines = null; kick(); }

  // Particles live in local metres; each keeps a short trail.
  const K = 8;
  let N = 0, px, py, life, spd, trail, head = 0;
  function respawnAll() {
    N = phone() ? 900 : 2600;
    px = new Float32Array(N); py = new Float32Array(N); life = new Float32Array(N); spd = new Float32Array(N);
    trail = new Float32Array(N * K * 2);
    for (let i = 0; i < N; i++) spawn(i, true);
  }
  function spawn(i, any) {
    const s = W.shown;
    if (!s) return;
    const { c, r } = s.grid;
    for (let tries = 0; tries < 6; tries++) {
      const a = Math.random() * Math.PI * 2, d = r * Math.sqrt(Math.random()) * 0.98;
      const x = c[0] + d * Math.cos(a), y = c[1] + d * Math.sin(a);
      if (Wind.solidAt(s.grid, x, y)) continue;
      px[i] = x; py[i] = y; break;
    }
    life[i] = (any ? Math.random() * 3 : 0) + 1.2 + Math.random() * 2.2;
    for (let k = 0; k < K; k++) { trail[(i * K + k) * 2] = px[i]; trail[(i * K + k) * 2 + 1] = py[i]; }
    spd[i] = 0;
  }
  function moveParticles(dt) {
    const s = W.shown;
    if (!s || !s.ux) return;
    const { c, r } = s.grid;
    const vis = (r / 2.6) * Math.max(0.35, Math.min(1.6, W.speed / 5)); // metres per second on screen at the open-wind speed
    head = (head + 1) % K;
    for (let i = 0; i < N; i++) {
      const w = Wind.sample(s.grid, s.ux, s.uy, px[i], py[i]);
      life[i] -= dt;
      if (!w || life[i] <= 0) { spawn(i); continue; }
      const sp = Math.hypot(w[0], w[1]);
      spd[i] = spd[i] * 0.8 + sp * 0.2;
      const x = px[i] + w[0] * vis * dt, y = py[i] + w[1] * vis * dt;
      if (Math.hypot(x - c[0], y - c[1]) > r || Wind.solidAt(s.grid, x, y)) { spawn(i); continue; }
      px[i] = x; py[i] = y;
      trail[(i * K + head) * 2] = x; trail[(i * K + head) * 2 + 1] = y;
    }
  }
  const BUCKETS = 9, bucketColour = [...Array(BUCKETS)].map((_, b) => Wind.colour(b / (BUCKETS - 1) * 1.1));
  function drawWind() {
    const s = W.shown;
    if (!s || !s.ux) return;
    if (reduce) return drawLines();
    const lw = phone() ? 1.5 : 1.9;
    g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = lw;
    const paths = [...Array(BUCKETS)].map(() => [new Path2D(), new Path2D()]);
    const buf = new Float32Array(K * 2);
    for (let i = 0; i < N; i++) {
      const b = Math.min(BUCKETS - 1, Math.round((spd[i] / 1.1) * (BUCKETS - 1)));
      let n = 0;
      for (let k = 1; k <= K; k++) {
        const idx = (head + k) % K; // oldest → newest
        if (!proj(trail[(i * K + idx) * 2], trail[(i * K + idx) * 2 + 1])) continue;
        buf[n * 2] = out[0]; buf[n * 2 + 1] = out[1]; n++;
      }
      if (n < 2) continue;
      const mid = n >> 1, [older, newer] = paths[b];
      older.moveTo(buf[0], buf[1]);
      for (let q = 1; q <= mid; q++) older.lineTo(buf[q * 2], buf[q * 2 + 1]);
      newer.moveTo(buf[mid * 2], buf[mid * 2 + 1]);
      for (let q = mid + 1; q < n; q++) newer.lineTo(buf[q * 2], buf[q * 2 + 1]);
    }
    for (let b = 0; b < BUCKETS; b++) {
      g.strokeStyle = bucketColour[b];
      const k = b === 0 ? 0.3 : b === 1 ? 0.65 : 1; // nearly still air: faint, so the moving air reads first
      g.globalAlpha = 0.3 * k; g.stroke(paths[b][0]);
      g.globalAlpha = 0.95 * k; g.stroke(paths[b][1]);
    }
    g.globalAlpha = 1;
  }
  // Still flow lines (reduced motion, and Diagram's Wind theme). Drawn on `gg` with screen pixels × `scale` − offset.
  function drawLines(gg = g, scale = 1, ox = 0, oy = 0) {
    const s = W.shown;
    if (!s || !s.ux) return;
    if (!W.lines) W.lines = Wind.streamlines(s.grid, s.ux, s.uy);
    gg.save();
    gg.lineWidth = 1.25 * scale; gg.lineCap = "round"; gg.lineJoin = "round";
    const paths = [...Array(BUCKETS)].map(() => new Path2D());
    for (const line of W.lines) {
      let prev = null;
      for (let k = 0; k < line.length; k++) {
        if (!proj(line[k][0], line[k][1])) { prev = null; continue; }
        const x = out[0] * scale - ox, y = out[1] * scale - oy;
        if (prev) {
          const b = Math.min(BUCKETS - 1, Math.round((line[k][2] / 1.1) * (BUCKETS - 1)));
          paths[b].moveTo(prev[0], prev[1]); paths[b].lineTo(x, y);
        }
        prev = [x, y];
      }
    }
    for (let b = 0; b < BUCKETS; b++) { gg.strokeStyle = bucketColour[b]; gg.globalAlpha = b === 0 ? 0.5 : 0.9; gg.stroke(paths[b]); }
    gg.restore();
  }
  /** Diagram PNG: draw the flow lines onto the export canvas (screen px → canvas px). */
  function drawLinesOn(gg, scale, ox, oy) { if (!W.shown) return; updateProjection(); drawLines(gg, scale, ox, oy); }
  /** Diagram SVG/PDF: the flow lines in local metres with their speeds. */
  function lines() { const s = W.shown; if (!s || !s.ux) return []; if (!W.lines) W.lines = Wind.streamlines(s.grid, s.ux, s.uy); return W.lines; }

  // --- Sun path dome ---------------------------------------------------------------------------------------
  const S = { on: false, month: 6, hour: 15 };
  function sunPath(opts) { Object.assign(S, opts); kick(); }
  function domePoint(month, hour, R) {
    const s = Climate.sun(month, hour), a = (s.altitude * Math.PI) / 180, z = (s.azimuth * Math.PI) / 180;
    const c = ctx.area().centre;
    return { x: c[0] + R * Math.cos(a) * Math.sin(z), y: c[1] + R * Math.cos(a) * Math.cos(z), z: R * 0.6 * Math.sin(a), s };
  }
  const clock = (h) => (h === 12 ? "noon" : `${((h + 11) % 12) + 1} ${h >= 12 ? "pm" : "am"}`);
  function curve(month, R) {
    const { rise, set } = Climate.daylight(month);
    const pts = [];
    for (let t = rise - 0.25; t <= set + 0.25; t += 0.1) {
      const p = domePoint(month, t, R);
      if (p.s.altitude < -1) continue;
      if (proj(p.x, p.y, Math.max(0, p.z))) pts.push([out[0], out[1]]);
    }
    return pts;
  }
  function stroke(pts) { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
  function drawSunPath() {
    const R = ctx.radius() * 0.92, c = ctx.area().centre;
    g.save();
    g.font = "500 11px Inter, system-ui, sans-serif";
    // Solstices: the outer limits of the sun's path through the year.
    g.strokeStyle = "rgba(214,140,40,0.35)"; g.lineWidth = 1; g.setLineDash([]);
    for (const m of [6, 12]) if (m !== S.month) {
      const pts = curve(m, R);
      if (pts.length) { stroke(pts); const mid = domePoint(m, 12.3, R); if (proj(mid.x, mid.y, mid.z)) { g.fillStyle = "rgba(160,100,20,0.75)"; g.fillText(m === 6 ? "21 Jun" : "21 Dec", out[0] + 6, out[1] - 4); } }
    }
    // Today's path.
    g.strokeStyle = "#E39B2D"; g.lineWidth = 2; g.setLineDash([2, 5]); g.lineCap = "round";
    stroke(curve(S.month, R));
    g.setLineDash([]);
    // Hour marks.
    const { rise, set } = Climate.daylight(S.month);
    for (let h = Math.ceil(rise); h <= Math.floor(set); h++) {
      const p = domePoint(S.month, h, R);
      if (!proj(p.x, p.y, p.z)) continue;
      g.fillStyle = "#E39B2D"; g.beginPath(); g.arc(out[0], out[1], 2.4, 0, 7); g.fill();
      if (h % 3 === 0) { g.fillStyle = "rgba(120,80,20,0.85)"; g.fillText(clock(h), out[0] + 6, out[1] + 3); }
    }
    // The sun now, its light falling on the centre, and the point below it.
    const now = domePoint(S.month, S.hour, R);
    if (now.s.up && proj(now.x, now.y, now.z)) {
      const sx = out[0], sy = out[1];
      if (proj(c[0], c[1], 0)) {
        const grd = g.createLinearGradient(sx, sy, out[0], out[1]);
        grd.addColorStop(0, "rgba(242,184,75,0.85)"); grd.addColorStop(1, "rgba(242,184,75,0)");
        g.strokeStyle = grd; g.lineWidth = 2; g.beginPath(); g.moveTo(sx, sy); g.lineTo(out[0], out[1]); g.stroke();
      }
      if (proj(now.x, now.y, 0)) { g.strokeStyle = "rgba(200,140,40,0.45)"; g.lineWidth = 1; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(sx, sy); g.lineTo(out[0], out[1]); g.stroke(); g.setLineDash([]); }
      const glow = g.createRadialGradient(sx, sy, 0, sx, sy, 34);
      glow.addColorStop(0, "rgba(255,214,120,0.95)"); glow.addColorStop(0.35, "rgba(255,190,80,0.45)"); glow.addColorStop(1, "rgba(255,190,80,0)");
      g.fillStyle = glow; g.beginPath(); g.arc(sx, sy, 34, 0, 7); g.fill();
      g.fillStyle = "#F5B640"; g.strokeStyle = "#fff"; g.lineWidth = 2; g.beginPath(); g.arc(sx, sy, 9, 0, 7); g.fill(); g.stroke();
      g.font = "600 12px Inter, system-ui, sans-serif";
      const label = `${Math.round(now.s.altitude)}° high`;
      const w = g.measureText(label).width + 16;
      g.fillStyle = "rgba(22,24,27,0.88)"; g.beginPath(); g.roundRect(sx + 16, sy - 11, w, 22, 11); g.fill();
      g.fillStyle = "#fff"; g.fillText(label, sx + 24, sy + 4);
    }
    g.restore();
  }

  // --- Sun hours on the ground --------------------------------------------------------------------------------
  const HOURS = [[0, [37, 46, 59]], [2, [74, 92, 119]], [4, [142, 158, 181]], [6, [217, 210, 184]], [8, [243, 203, 110]], [10, [239, 164, 58]], [13, [221, 122, 22]]];
  function hourColour(h) {
    for (let i = 1; i < HOURS.length; i++) if (h <= HOURS[i][0]) {
      const [a, ca] = HOURS[i - 1], [b, cb] = HOURS[i], k = (h - a) / (b - a);
      return ca.map((v, j) => Math.round(v + (cb[j] - v) * k));
    }
    return HOURS[HOURS.length - 1][1];
  }
  const HOURS_GRADIENT = `linear-gradient(90deg, ${HOURS.map(([h, c]) => `rgb(${c.join(",")}) ${Math.round((h / 13) * 100)}%`).join(", ")})`;
  let sunJob = 0;
  const sunCache = new Map();
  /**
   * Hours of direct sun on the ground for 21st of `month` (half-hour steps), inside the circle.
   * opts: { c, r, month, points (street samples), done(result) }. result: { url, coordinates, hours(x, y), street, open, daylight }
   */
  function sunHours(opts) {
    const { D } = ctx, { c, r, month } = opts;
    const key = `${c.map((v) => v.toFixed(0))}|${r.toFixed(0)}|${month}`;
    const id = ++sunJob;
    if (sunCache.has(key)) { opts.done(stats(sunCache.get(key), opts.points)); return; }
    const size = Math.round(Math.min(768, Math.max(384, (2 * r) / 2.5)));
    const k = size / (2 * r);
    const toPx = (q) => [(q[0] - (c[0] - r)) * k, (c[1] + r - q[1]) * k];
    const cv = document.createElement("canvas"); cv.width = cv.height = size;
    const x = cv.getContext("2d", { willReadFrequently: true });
    const dl = Climate.daylight(month);
    const times = [];
    for (let t = dl.rise + 0.25; t < dl.set; t += 0.5) times.push(t);
    const acc = new Uint8Array(size * size);
    const fill = (poly) => { x.beginPath(); poly.forEach((q, j) => { const [u, v] = toPx(q); j ? x.lineTo(u, v) : x.moveTo(u, v); }); x.closePath(); x.fill(); };
    let i = 0;
    const one = () => {
      if (id !== sunJob) return;
      const t0 = performance.now();
      while (i < times.length && performance.now() - t0 < 40) {
        const sh = Climate.shadows(D, c, r, Climate.sun(month, times[i]));
        x.clearRect(0, 0, size, size); x.fillStyle = "#000";
        for (const p of sh.pieces) fill(p);
        const px = x.getImageData(0, 0, size, size).data;
        for (let j = 0; j < acc.length; j++) if (px[j * 4 + 3] < 128) acc[j]++;
        i++;
      }
      if (opts.progress) opts.progress(i / times.length);
      if (i < times.length) { setTimeout(one, 0); return; }
      // Buildings themselves (roofs) are left clear; so is everything outside the circle.
      x.clearRect(0, 0, size, size); x.fillStyle = "#000";
      for (const b of Madar.near(D.grid.b, (bb) => bb.c, c, r * 1.42)) fill(b.m);
      const roof = x.getImageData(0, 0, size, size).data;
      const img = x.createImageData(size, size);
      const hours = new Float32Array(size * size).fill(-1);
      for (let py = 0; py < size; py++) for (let pxx = 0; pxx < size; pxx++) {
        const j = pxx + py * size;
        const mx = (pxx + 0.5) / k - r, my = r - (py + 0.5) / k;
        if (mx * mx + my * my > r * r || roof[j * 4 + 3] >= 128) continue;
        const h = acc[j] * 0.5;
        hours[j] = h;
        const col = hourColour(h);
        img.data[j * 4] = col[0]; img.data[j * 4 + 1] = col[1]; img.data[j * 4 + 2] = col[2]; img.data[j * 4 + 3] = 235;
      }
      x.putImageData(img, 0, 0);
      const res = {
        url: cv.toDataURL("image/png"), canvas: cv, size, k, c, r, month, hours, daylight: dl.set - dl.rise,
        coordinates: [D.toLL([c[0] - r, c[1] + r]), D.toLL([c[0] + r, c[1] + r]), D.toLL([c[0] + r, c[1] - r]), D.toLL([c[0] - r, c[1] - r])],
      };
      sunCache.set(key, res);
      if (sunCache.size > 6) sunCache.delete(sunCache.keys().next().value);
      opts.done(stats(res, opts.points));
    };
    setTimeout(one, 0);
  }
  function stats(res, points) {
    const at = (q) => {
      const u = Math.floor((q[0] - (res.c[0] - res.r)) * res.k), v = Math.floor((res.c[1] + res.r - q[1]) * res.k);
      if (u < 0 || v < 0 || u >= res.size || v >= res.size) return -1;
      return res.hours[u + v * res.size];
    };
    let s = 0, n = 0;
    for (const q of points || []) { const h = at(q); if (h >= 0) { s += h; n++; } }
    let o = 0, m = 0;
    for (const h of res.hours) if (h >= 0) { o += h; m++; }
    return { ...res, street: n ? s / n : 0, open: m ? o / m : 0, at };
  }
  const cancelSunHours = () => { sunJob++; };

  function init(c) { ctx = c; }
  /** Show or hide everything (leaving Climate mode). */
  function stop() { W.on = false; S.on = false; kick(); }

  return { init, wind, windStatus, windStyle, drawLinesOn, lines, sunPath, sunHours, cancelSunHours, hourColour, HOURS_GRADIENT, stop, project: () => { updateProjection(); return proj; } };
})();
