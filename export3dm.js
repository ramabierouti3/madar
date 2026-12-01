/*
 * export3dm.js: the area in the circle as a Rhino .3dm file (Rhino 7, metres, Z up,
 * circle centre at 0,0,0). Uses rhino3dm.js (McNeel's official library), loaded from a
 * CDN the first time you export, so this needs an internet connection.
 *
 * Layers: one per land use with each building a closed solid named by use, floors and
 * whether its height is recorded or estimated; MADAR-GREEN and MADAR-ROADS curves; the circle.
 */
const Export3dm = (() => {
  const URL = "https://cdn.jsdelivr.net/npm/rhino3dm@8.35.0/rhino3dm.min.js";
  let ready = null;

  function library() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = URL;
      s.onload = () => rhino3dm().then(resolve, reject);
      s.onerror = () => { ready = null; reject(new Error("Couldn't load rhino3dm (needs internet).")); };
      document.head.append(s);
    });
    return ready;
  }

  const hexToRgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: 255 });
  const signedArea = (pts) => pts.reduce((s, [x1, y1], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return s + x1 * y2 - x2 * y1; }, 0) / 2;

  async function build(d, area) {
    const rhino = await library();
    const doc = new rhino.File3dm();
    doc.settings().modelUnitSystem = rhino.UnitSystem.Meters;
    const layer = (name, colour) => {
      const l = new rhino.Layer();
      l.name = name;
      l.color = hexToRgb(colour);
      return doc.layers().add(l);
    };
    const idx = {};
    for (const [k, u] of Object.entries(Madar.USE)) idx[k] = layer(Madar.LAYER[k][0], u.colour);
    const green = layer("MADAR-GREEN", "#8FD39A"), roads = layer("MADAR-ROADS", "#9A9EA6"), ring = layer("MADAR-CATCHMENT", "#16181B");
    const [cx, cy] = area.centre;
    const curve = (pts, closed) => {
      const all = closed ? [...pts, pts[0]] : pts;
      const pl = new rhino.Polyline(all.length);
      for (const [x, y] of all) pl.add(x - cx, y - cy, 0);
      return pl.toNurbsCurve();
    };
    const attrs = (layerIndex, name) => {
      const a = new rhino.ObjectAttributes();
      a.layerIndex = layerIndex;
      if (name) a.name = name;
      return a;
    };

    for (const b of area.buildings) {
      let pts = b.m;
      if (signedArea(pts) < 0) pts = pts.slice().reverse(); // anticlockwise, so the extrusion goes up
      const solid = rhino.Extrusion.create(curve(pts, true), b.height, true);
      if (!solid) continue;
      const name = `${Madar.USE[b.use].label} · ${b.floors} floors · ${Math.round(b.height)} m (${b.heightSource})${b.name ? " · " + b.name : ""}`;
      doc.objects().add(solid.toBrep(true), attrs(idx[b.use], name));
    }
    const r = area.radius;
    for (const g of d.greens) {
      if (g.box[2] < cx - r || g.box[0] > cx + r || g.box[3] < cy - r || g.box[1] > cy + r) continue;
      if (g.m.some((p) => Math.hypot(p[0] - cx, p[1] - cy) <= r)) doc.objects().add(curve(g.m, true), attrs(green, Madar.GREEN_LABEL[g.cls] || g.cls));
    }
    for (const road of d.roads) {
      if (road.k >= 5) continue;
      const m = road.ll.map(d.toM);
      if (m.some((p) => Math.hypot(p[0] - cx, p[1] - cy) <= r)) doc.objects().add(curve(m, false), attrs(roads));
    }
    const circle = new rhino.Circle(r);
    doc.objects().add(circle.toNurbsCurve(), attrs(ring, `${Math.round(area.minutes)}-minute walk, ${Math.round(r)} m`));

    const options = new rhino.File3dmWriteOptions();
    options.version = 7;
    return doc.toByteArrayOptions(options);
  }

  return { build, library };
})();
