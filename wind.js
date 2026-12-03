/*
 * wind.js: a 2D wind simulation around the walking circle. No page access, so Node can test it.
 *
 *   grid(d, centre, r, dirFrom)   → a square grid of cells turned so the wind blows along it; cells
 *                                   inside building footprints are solid
 *   makeSolver(nx, ny, solid, U0) → a lattice Boltzmann solver (D2Q9 with a Smagorinsky LES term);
 *                                   step(n) runs n time steps, field() returns the velocities
 *   sample(g, ux, uy, x, y)       → wind at a point (local metres) as a share of the open wind, [east, north]
 *   streetStats(g, ux, uy, pts)   → how much of the open wind reaches the streets
 *   streamlines(...)              → traced flow lines for vector drawings (Diagram)
 *   colour(ratio)                 → calm (purple) → fast (yellow), viridis-like
 *
 * What it is: a flat slice at street level, buildings treated as tall walls, wind arriving from one
 * direction at a steady speed. Good for comparing streets and seeing sheltered or windy spots.
 * Air mixing down from above the roofs is approximated by a gentle pull towards the open wind.
 * Not a 3D study or a wind-tunnel test: compare places, don't quote the numbers.
 */
const Wind = (() => {
  /**
   * Grid around centre c (local metres), radius r, wind coming FROM dirFrom (degrees from north).
   * Cells are about 4–12 m; at most `maxN` cells along each side.
   */
  function grid(d, c, r, dirFrom, maxN = 240) {
    const rad = (dirFrom * Math.PI) / 180;
    const t = [-Math.sin(rad), -Math.cos(rad)]; // the direction the wind blows TO
    const n = [-t[1], t[0]]; // across the flow
    const S = 2 * r + 2 * (0.18 * r + 50);
    const N = Math.max(40, Math.min(maxN, Math.ceil(S / 4)));
    const cell = S / N;
    const origin = [c[0] - (t[0] + n[0]) * (S / 2), c[1] - (t[1] + n[1]) * (S / 2)];
    const solid = new Uint8Array(N * N);
    const toG = ([x, y]) => { const qx = x - origin[0], qy = y - origin[1]; return [(qx * t[0] + qy * t[1]) / cell, (qx * n[0] + qy * n[1]) / cell]; };
    const near = Madar_near(d, c, S * 0.72);
    for (const b of near) fillPolygon(b.m.map(toG), N, solid);
    return { N, cell, S, t, n, origin, solid, c, r, dir: dirFrom, toG };
  }
  function Madar_near(d, c, r) {
    const M = typeof Madar !== "undefined" ? Madar : require("./geo.js");
    return M.near(d.grid.b, (b) => b.c, c, r);
  }
  /** Scanline fill of a polygon (grid coordinates) into the solid mask. Index = i + j * N (i along the flow). */
  function fillPolygon(p, N, solid) {
    let lo = Infinity, hi = -Infinity;
    for (const q of p) { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; }
    const j0 = Math.max(0, Math.ceil(lo - 0.5)), j1 = Math.min(N - 1, Math.floor(hi - 0.5));
    const xs = [];
    for (let j = j0; j <= j1; j++) {
      const y = j + 0.5;
      xs.length = 0;
      for (let a = 0, b = p.length - 1; a < p.length; b = a++) {
        const ya = p[a][1], yb = p[b][1];
        if ((ya > y) !== (yb > y)) xs.push(p[a][0] + ((y - ya) * (p[b][0] - p[a][0])) / (yb - ya));
      }
      xs.sort((u, v) => u - v);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil(xs[k] - 0.5)), i1 = Math.min(N - 1, Math.floor(xs[k + 1] - 0.5));
        for (let i = i0; i <= i1; i++) solid[i + j * N] = 1;
      }
    }
  }

  /**
   * Lattice Boltzmann solver (D2Q9), wind entering on the left (i = 0) at speed U0, leaving on the right,
   * wrapping top to bottom; solid cells bounce the flow back. Self-contained so it can run in a Web Worker.
   */
  function makeSolver(nx, ny, solid, U0 = 0.1, nu = 0.005, mix = 0.004) {
    const N = nx * ny;
    const EX = [0, 1, 0, -1, 0, 1, -1, -1, 1], EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
    const WT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
    const OPP = [0, 3, 4, 1, 2, 7, 8, 5, 6];
    const tau0 = 3 * nu + 0.5, K = 18 * Math.SQRT2 * 0.17 * 0.17;
    let f = [], g = [];
    for (let k = 0; k < 9; k++) { f.push(new Float32Array(N)); g.push(new Float32Array(N)); }
    const ux = new Float32Array(N), uy = new Float32Array(N);
    const eq = (k, rho, u, v) => { const cu = 3 * (EX[k] * u + EY[k] * v); return WT[k] * rho * (1 + cu + 0.5 * cu * cu - 1.5 * (u * u + v * v)); };
    const inlet = []; for (let k = 0; k < 9; k++) inlet.push(eq(k, 1, U0, 0));
    // Where each direction goes from each cell: a neighbour index, -1 = bounce back (wall), -2 = off the grid.
    const T = [];
    for (let k = 0; k < 9; k++) {
      const a = new Int32Array(N);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + j * nx, ni = i + EX[k], nj = (j + EY[k] + ny) % ny, nc = ni + nj * nx;
        a[c] = ni < 0 || ni >= nx ? -2 : solid[nc] ? -1 : nc;
      }
      T.push(a);
    }
    for (let c = 0; c < N; c++) for (let k = 0; k < 9; k++) f[k][c] = solid[c] ? WT[k] : inlet[k];
    const fluid = []; for (let c = 0; c < N; c++) if (!solid[c]) fluid.push(c);
    const cells = Int32Array.from(fluid);
    const out = new Float64Array(9);
    let steps = 0;
    function step(count = 1) {
      for (let s = 0; s < count; s++) {
        const [f0, f1, f2, f3, f4, f5, f6, f7, f8] = f;
        for (let q = 0; q < cells.length; q++) {
          const c = cells[q];
          const a0 = f0[c], a1 = f1[c], a2 = f2[c], a3 = f3[c], a4 = f4[c], a5 = f5[c], a6 = f6[c], a7 = f7[c], a8 = f8[c];
          let rho = a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8;
          let u = (a1 - a3 + a5 - a6 - a7 + a8), v = (a2 - a4 + a5 + a6 - a7 - a8);
          if (!(rho > 0.3 && rho < 3)) { rho = 1; u = U0; v = 0; } else { u /= rho; v /= rho; }
          // Air mixing down from above the roofs: nudges the flow gently towards the open wind.
          u += mix * (U0 - u); v -= mix * v;
          const uu = 1.5 * (u * u + v * v);
          const e0 = (4 / 9) * rho * (1 - uu);
          const r1 = rho / 9, r5 = rho / 36;
          const e1 = r1 * (1 + 3 * u + 4.5 * u * u - uu), e3 = r1 * (1 - 3 * u + 4.5 * u * u - uu);
          const e2 = r1 * (1 + 3 * v + 4.5 * v * v - uu), e4 = r1 * (1 - 3 * v + 4.5 * v * v - uu);
          const p5 = u + v, p6 = -u + v;
          const e5 = r5 * (1 + 3 * p5 + 4.5 * p5 * p5 - uu), e7 = r5 * (1 - 3 * p5 + 4.5 * p5 * p5 - uu);
          const e6 = r5 * (1 + 3 * p6 + 4.5 * p6 * p6 - uu), e8 = r5 * (1 - 3 * p6 + 4.5 * p6 * p6 - uu);
          const n1 = a1 - e1, n2 = a2 - e2, n3 = a3 - e3, n4 = a4 - e4, n5 = a5 - e5, n6 = a6 - e6, n7 = a7 - e7, n8 = a8 - e8;
          const pxx = n1 + n3 + n5 + n6 + n7 + n8, pyy = n2 + n4 + n5 + n6 + n7 + n8, pxy = n5 - n6 + n7 - n8;
          const Q = Math.sqrt(pxx * pxx + pyy * pyy + 2 * pxy * pxy);
          const om = 2 / (tau0 + Math.sqrt(tau0 * tau0 + (K * Q) / rho)); // Smagorinsky: more damping where the flow shears
          out[0] = a0 - om * (a0 - e0); out[1] = a1 - om * n1; out[2] = a2 - om * n2; out[3] = a3 - om * n3; out[4] = a4 - om * n4;
          out[5] = a5 - om * n5; out[6] = a6 - om * n6; out[7] = a7 - om * n7; out[8] = a8 - om * n8;
          g[0][c] = out[0];
          for (let k = 1; k < 9; k++) {
            const t = T[k][c];
            if (t >= 0) g[k][t] = out[k];
            else if (t === -1) g[OPP[k]][c] = out[k];
          }
        }
        // Wind in on the left (fixed), out on the right (copied from its neighbour).
        for (let j = 0; j < ny; j++) {
          const a = j * nx, z = nx - 1 + j * nx;
          for (let k = 0; k < 9; k++) {
            if (!solid[a]) g[k][a] = inlet[k];
            if (!solid[z]) g[k][z] = g[k][z - 1];
          }
        }
        const tmp = f; f = g; g = tmp;
        steps++;
      }
    }
    function field() {
      for (let c = 0; c < N; c++) {
        let rho = 0, mx = 0, my = 0;
        if (!solid[c]) for (let k = 0; k < 9; k++) { const v = f[k][c]; rho += v; mx += EX[k] * v; my += EY[k] * v; }
        if (!(rho > 0)) { ux[c] = 0; uy[c] = 0; continue; }
        ux[c] = mx / rho / U0; uy[c] = my / rho / U0; // as a share of the open wind
      }
      return { ux, uy, steps };
    }
    return { step, field, steps: () => steps };
  }

  /** Wind at a local point as a share of the open wind, [east, north]; null outside the grid. */
  function sample(gr, ux, uy, x, y) {
    const [gi, gj] = gr.toG([x, y]);
    const N = gr.N;
    const fi = gi - 0.5, fj = gj - 0.5;
    const i = Math.floor(fi), j = Math.floor(fj);
    if (i < 0 || j < 0 || i >= N - 1 || j >= N - 1) return null;
    const a = fi - i, b = fj - j;
    const c = i + j * N;
    const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b;
    const u = ux[c] * w00 + ux[c + 1] * w10 + ux[c + N] * w01 + ux[c + N + 1] * w11;
    const v = uy[c] * w00 + uy[c + 1] * w10 + uy[c + N] * w01 + uy[c + N + 1] * w11;
    return [u * gr.t[0] + v * gr.n[0], u * gr.t[1] + v * gr.n[1]];
  }
  const solidAt = (gr, x, y) => {
    const [gi, gj] = gr.toG([x, y]);
    const i = Math.floor(gi), j = Math.floor(gj);
    return i < 0 || j < 0 || i >= gr.N || j >= gr.N || gr.solid[i + j * gr.N] === 1;
  };

  /** Street points (local metres) → mean share of the open wind, and the share of points breezy / still. */
  function streetStats(gr, ux, uy, pts) {
    let sum = 0, n = 0, breezy = 0, still = 0;
    for (const [x, y] of pts) {
      if (solidAt(gr, x, y)) continue;
      const w = sample(gr, ux, uy, x, y);
      if (!w) continue;
      const s = Math.hypot(w[0], w[1]);
      sum += s; n++;
      if (s >= 0.6) breezy++;
      else if (s < 0.25) still++;
    }
    return n ? { mean: sum / n, breezy: breezy / n, still: still / n, n } : { mean: 0, breezy: 0, still: 0, n: 0 };
  }

  /**
   * Evenly spaced flow lines over the circle (for drawings): each [[x, y, ratio]…]. A line stops when it
   * runs into another one (closer than about half the spacing), so lines don't pile up in the avenues.
   */
  function streamlines(gr, ux, uy, spacing = null, maxLen = null) {
    const { c, r } = gr;
    const sp = spacing || Math.max(5, r / 46);
    const len = maxLen || r * 0.7;
    const near = sp * 0.45, cellSize = near;
    const taken = new Map(); // occupancy grid: cell → line id
    const keyOf = (x, y) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;
    const blocked = (x, y, id) => {
      const gx = Math.floor(x / cellSize), gy = Math.floor(y / cellSize);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const o = taken.get(`${gx + i},${gy + j}`); if (o !== undefined && o !== id) return true; }
      return false;
    };
    const lines = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const seeds = [];
    for (let x = c[0] - r; x <= c[0] + r; x += sp) for (let y = c[1] - r; y <= c[1] + r; y += sp) seeds.push([x + (rnd() - 0.5) * sp, y + (rnd() - 0.5) * sp, rnd()]);
    seeds.sort((a, b) => a[2] - b[2]);
    const h = Math.min(gr.cell * 0.6, sp * 0.3);
    const trace = (p0, dirSign, id) => {
      const pts = [];
      let p = p0, travelled = 0;
      while (travelled < len / 2 && pts.length < 600) {
        const w = sample(gr, ux, uy, p[0], p[1]);
        if (!w) break;
        const s = Math.hypot(w[0], w[1]);
        if (s < 0.03) break;
        const q = [p[0] + (dirSign * w[0] / s) * h, p[1] + (dirSign * w[1] / s) * h];
        if (solidAt(gr, q[0], q[1]) || Math.hypot(q[0] - c[0], q[1] - c[1]) > r || blocked(q[0], q[1], id)) break;
        const w2 = sample(gr, ux, uy, q[0], q[1]);
        pts.push([q[0], q[1], w2 ? Math.hypot(w2[0], w2[1]) : s]);
        p = q; travelled += h;
      }
      return pts;
    };
    for (const [px, py] of seeds) {
      if (Math.hypot(px - c[0], py - c[1]) > r || solidAt(gr, px, py) || blocked(px, py, -1)) continue;
      const w = sample(gr, ux, uy, px, py);
      if (!w) continue;
      const id = lines.length;
      const back = trace([px, py], -1, id).reverse();
      const fwd = trace([px, py], 1, id);
      const line = [...back, [px, py, Math.hypot(w[0], w[1])], ...fwd];
      if (line.length < 6) continue;
      for (const [x, y] of line) taken.set(keyOf(x, y), id);
      lines.push(line);
    }
    return lines;
  }

  // Calm → fast (viridis-like). Input: share of the open wind.
  const STOPS = [[0, [68, 1, 84]], [0.25, [59, 82, 139]], [0.5, [33, 145, 140]], [0.75, [94, 201, 98]], [1, [253, 231, 37]]];
  function colour(s) {
    const x = Math.max(0, Math.min(1, s));
    for (let i = 1; i < STOPS.length; i++) if (x <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], k = (x - a) / (b - a);
      return `rgb(${ca.map((v, j) => Math.round(v + (cb[j] - v) * k)).join(",")})`;
    }
    return "rgb(253,231,37)";
  }
  const GRADIENT = "linear-gradient(90deg,#440154,#3B528B,#21918C,#5EC962,#FDE725)";

  /** Wind direction name (16 points). */
  const name16 = (deg) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(deg / 22.5) % 16];

  return { grid, makeSolver, sample, solidAt, streetStats, streamlines, colour, GRADIENT, name16, fillPolygon };
})();

if (typeof module !== "undefined") module.exports = Wind;
