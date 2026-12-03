/*
 * tests/madar.test.js: Madar's calculations (explorer/geo.js) on the bundled Abu Dhabi data.
 * Run with:  node --test tests/madar.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
global.window = {};
require("../data/abudhabi.js");
const Madar = require("../geo.js");
const D = Madar.load(window.MADAR_DATA);
const C = D.toM([54.372, 24.492]); // downtown Abu Dhabi

test("the data loads: buildings, places, green, population, districts", () => {
  assert.ok(D.buildings.length > 20000);
  assert.ok(D.places.some((p) => p.group === "mosque"));
  assert.ok(D.greens.length > 1000);
  assert.ok(D.districts.some((d) => d.en === "Al Khalidiyah" || d.en === "Al Khalidiya" || /Khalid/.test(d.en)));
  for (const b of D.buildings.slice(0, 500)) {
    assert.ok(b.height > 0 && b.floors >= 1);
    assert.ok(["recorded", "from floors", "estimated"].includes(b.heightSource));
  }
});

test("local metres round-trip to longitude/latitude", () => {
  const ll = D.toLL(C);
  assert.ok(Math.abs(ll[0] - 54.372) < 1e-9 && Math.abs(ll[1] - 24.492) < 1e-9);
});

test("a bigger circle never holds fewer buildings, people or places", () => {
  const a = Madar.catchment(D, C, 400), b = Madar.catchment(D, C, 800);
  assert.ok(b.count >= a.count && b.people >= a.people && b.places.length >= a.places.length);
  const shares = Object.values(b.mix).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(shares - 1) < 1e-9);
  assert.ok(b.green.share >= 0 && b.green.share <= 1);
});

test("everything counted is really inside the circle", () => {
  const a = Madar.catchment(D, C, 500);
  for (const b of a.buildings) assert.ok(Math.hypot(b.c[0] - C[0], b.c[1] - C[1]) <= 500);
  for (const p of a.places) assert.ok(Math.hypot(p.m[0] - C[0], p.m[1] - C[1]) <= 500);
});

test("asking: distances and topics are understood", () => {
  assert.equal(Madar.distanceIn("schools within 15 min"), 15 * 80);
  assert.equal(Madar.distanceIn("within 1.2 km"), 1200);
  assert.equal(Madar.groupIn("Where is the nearest masjid?"), "mosque");
  const a = Madar.ask(D, C, 800, "How many schools are within 15 minutes?");
  assert.match(a.title, /Schools within 15 min/);
  assert.equal(a.show.radius, 1200);
  assert.equal(Madar.ask(D, C, 800, "nearest clinic").title, "Nearest clinic or hospital");
  assert.ok(Madar.ask(D, C, 800, "where are homes far from a park?").show.buildings);
  assert.ok(Madar.ask(D, C, 800, "what's the weather").notUnderstood);
});

test("answers only quote numbers from the data", () => {
  const area = Madar.catchment(D, C, 800);
  const ans = Madar.ask(D, C, 800, "mosques within 10 min");
  assert.equal(ans.nums[0].value, String(area.amenities.mosque));
});

test("DXF: buildings extruded on layers by use, circle centre at 0,0", () => {
  const area = Madar.catchment(D, C, 300, { green: true });
  const dxf = Madar.toDxf(D, area);
  assert.ok(dxf.includes("MADAR-RESIDENTIAL") && dxf.includes("MADAR-CATCHMENT") && dxf.includes("$INSUNITS"));
  const polylines = (dxf.match(/\r\nPOLYLINE\r\n8\r\nMADAR-(RESIDENTIAL|MIXED-USE|COMMERCIAL|COMMUNITY|INDUSTRIAL)\r\n/g) || []).length;
  assert.equal(polylines, area.count);
  const xs = [...dxf.matchAll(/\r\n10\r\n(-?[\d.]+)\r\n/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...xs.map(Math.abs)) < 2000);
});

test("CSV: a header and one row per building", () => {
  const area = Madar.catchment(D, C, 300);
  const rows = Madar.toCsv(D, area).trim().split("\r\n");
  assert.equal(rows.length, area.count + 1);
});

// --- Climate (climate.js) ----------------------------------------------------------------------------------
global.Madar = Madar;
const Climate = require("../climate.js");

test("sun: almost overhead at noon in June, low and to the south in December, down at night", () => {
  const june = Climate.sun(6, 12.25), dec = Climate.sun(12, 12.25), night = Climate.sun(6, 23);
  assert.ok(june.altitude > 85);
  assert.ok(dec.altitude > 38 && dec.altitude < 45 && dec.azimuth > 160 && dec.azimuth < 200);
  assert.equal(night.up, false);
  const afternoon = Climate.sun(6, 15);
  assert.ok(afternoon.azimuth > 250 && afternoon.azimuth < 300, "3 pm sun is in the west");
});

test("shadows fall away from the sun, with length = height ÷ tan(altitude)", () => {
  const [dx, dy] = Climate.offset({ altitude: 45, azimuth: 270 }); // sun in the west, 45° up
  assert.ok(Math.abs(dx - 1) < 1e-9 && Math.abs(dy) < 1e-9); // 1 m east per metre of height
});

test("shade share is between 0 and 1, and more shade at 9 am than at noon in June", () => {
  const c = D.toM([54.372, 24.492]);
  const s = Climate.streets(D, c, 500);
  const share = (h) => Climate.shadeShare(s.points, Climate.shadows(D, c, 500, Climate.sun(6, h)).index);
  const noon = share(12.25), nine = share(9);
  assert.ok(noon >= 0 && noon <= 1 && nine >= 0 && nine <= 1);
  assert.ok(nine > noon);
});

test("coolest route is at least as shady as the shortest, and never much longer", () => {
  const c = D.toM([54.372, 24.492]);
  const s = Climate.streets(D, c, 800);
  const { index } = Climate.shadows(D, c, 800, Climate.sun(6, 15));
  const school = Madar.nearest(D, "school", c);
  const r = Climate.route(s.net, c, school.place.m, index);
  assert.ok(r.shortest && r.coolest);
  assert.ok(r.coolest.shade >= r.shortest.shade - 1e-9);
  assert.ok(r.coolest.length <= r.shortest.length * 1.5 + 1e-6);
  assert.ok(r.shortest.length >= Math.hypot(school.place.m[0] - c[0], school.place.m[1] - c[1]) - 60);
});

test("heat stress categories follow UTCI bands", () => {
  assert.equal(Climate.stress(47).label, "Extreme heat stress");
  assert.equal(Climate.stress(40).label, "Very strong heat stress");
  assert.equal(Climate.stress(20).label, "No thermal stress");
});

// --- Wind (wind.js) ----------------------------------------------------------------------------------------
const Wind = require("../wind.js");

test("wind: a single block slows the air behind it and speeds it up beside it", () => {
  const N = 90, solid = new Uint8Array(N * N);
  for (let j = 38; j < 52; j++) for (let i = 25; i < 35; i++) solid[i + j * N] = 1; // a block in the middle of the stream
  const s = Wind.makeSolver(N, N, solid, 0.1, 0.005, 0);
  s.step(900);
  const { ux, uy } = s.field();
  const at = (i, j) => Math.hypot(ux[i + j * N], uy[i + j * N]);
  for (let c = 0; c < N * N; c++) assert.ok(Number.isFinite(ux[c]) && Number.isFinite(uy[c]));
  assert.ok(at(36, 45) < 0.5, "sheltered right behind the block");
  assert.ok(at(30, 30) > 1.05, "faster past the side of the block");
  assert.ok(Math.abs(at(5, 10) - 1) < 0.2, "the open wind arrives at its own speed");
});

test("wind: the grid marks buildings as solid, and street wind is a share between 0 and 1-ish", () => {
  const c = D.toM([54.372, 24.492]);
  const g = Wind.grid(D, c, 400, 315, 100);
  let solid = 0; for (const v of g.solid) solid += v;
  assert.ok(solid / g.solid.length > 0.05 && solid / g.solid.length < 0.6);
  const b = Madar.catchment(D, c, 400).buildings.find((x) => x.area > 800);
  assert.ok(Wind.solidAt(g, b.c[0], b.c[1]), "a large building's centre is solid");
  const s = Wind.makeSolver(g.N, g.N, g.solid, 0.12);
  s.step(300);
  const f = s.field();
  const st = Wind.streetStats(g, f.ux, f.uy, Climate.streets(D, c, 400).points);
  assert.ok(st.n > 100 && st.mean > 0.05 && st.mean < 1.5);
  assert.ok(st.breezy + st.still <= 1 + 1e-9);
  const lines = Wind.streamlines(g, f.ux, f.uy);
  assert.ok(lines.length > 20);
  for (const line of lines.slice(0, 20)) for (const [x, y] of line) assert.ok(Math.hypot(x - c[0], y - c[1]) <= 400 + 1e-6);
});

test("weather file: wind direction and steadiness for every month and hour", () => {
  require("../data/climate.js");
  const W = window.MADAR_CLIMATE;
  assert.equal(W.dir.length, 12); assert.equal(W.dir[0].length, 24);
  assert.ok(W.dir.flat().every((d) => d >= 0 && d < 360));
  assert.ok(W.steady.flat().every((x) => x >= 0 && x <= 1));
  assert.equal(Wind.name16(W.dir[5][15]), "NW"); // the summer afternoon sea breeze
});

test("units: metric and imperial lengths, areas, °C/°F; asking in miles or feet", () => {
  const Units = require("../units.js");
  Units.set({ sys: "metric", temp: "C" });
  assert.equal(Units.len(800), "800 m");
  assert.equal(Units.speed(5), "5.0 m/s");
  assert.equal(Units.land(25000), "2.50 ha");
  assert.equal(Units.temp(40), "40°");
  Units.set({ sys: "imperial", temp: "F" });
  assert.equal(Units.len(100), "328 ft");
  assert.equal(Units.len(1609.344), "1.00 mi");
  assert.equal(Units.land(4046.8564), "1.00 ac");
  assert.equal(Units.temp(40), "104°");
  assert.ok(Math.abs(Units.nice(500).metres - 1000 / Units.FT) < 1);
  const a = Madar.ask(D, C, 800, "nearest school");
  assert.match(a.nums[0].value, /ft|mi/);
  Units.set({ sys: "metric", temp: "C" });
  const b = Madar.ask(D, C, 800, "schools within 0.5 mi");
  assert.ok(Math.abs(b.show.radius - 804.7) < 1);
});
