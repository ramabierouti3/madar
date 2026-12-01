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
