/*
 * units.js: how numbers are shown. Temperature in °C or °F; lengths, heights and areas in metric
 * (m, km, m², ha) or imperial (ft, mi, ft², acres). Everything inside Madar stays in metres and °C;
 * only the text on screen changes. The choice is kept in the browser. Exports (DXF, 3dm, CSV) stay metric.
 */
const Units = (() => {
  const FT = 3.28084, MI = 1609.344, ACRE = 4046.8564, SQFT = 0.09290304;
  const st = { temp: "C", sys: "metric" };
  try { if (typeof localStorage !== "undefined") Object.assign(st, JSON.parse(localStorage.getItem("madar-units") || "{}")); } catch (e) { /* ignore */ }
  const listeners = [];
  const fmt = (n, dp = 0) => (Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "–");
  const imp = () => st.sys === "imperial";

  /** A distance: 120 m / 1.25 km, or 390 ft / 0.75 mi. */
  function len(m, fine = false) {
    if (!imp()) return m < 100 && fine ? `${fmt(m, 1)} m` : m < 10000 ? `${fmt(m)} m` : `${fmt(m / 1000, 2)} km`;
    const ft = m * FT;
    return ft < 100 && fine ? `${fmt(ft, 1)} ft` : ft < 2640 ? `${fmt(ft)} ft` : `${fmt(m / MI, 2)} mi`;
  }
  /** A height (always m or ft). */
  const height = (m) => (imp() ? `${fmt(m * FT)} ft` : `${fmt(m)} m`);
  const heightUnit = () => (imp() ? "ft" : "m");
  /** A small area: m² or ft². */
  const area = (m2) => (imp() ? `${fmt(m2 / SQFT)} ft²` : `${fmt(m2)} m²`);
  const areaValue = (m2) => (imp() ? m2 / SQFT : m2);
  const areaUnit = () => (imp() ? "ft²" : "m²");
  /** A large area: ha or acres. */
  const land = (m2, dp = 2) => (imp() ? `${fmt(m2 / ACRE, dp)} ac` : `${fmt(m2 / 10000, dp)} ha`);
  const landValue = (m2) => (imp() ? m2 / ACRE : m2 / 10000);
  const landUnit = () => (imp() ? "ac" : "ha");
  const landWord = () => (imp() ? "acre" : "hectare");
  /** People per hectare → per hectare or per acre. */
  const perLand = (perHa) => (imp() ? perHa * (ACRE / 10000) : perHa);
  /** Temperature (°C in) → number in the chosen unit, and with its sign. */
  const tempValue = (c) => (st.temp === "F" ? c * 9 / 5 + 32 : c);
  const temp = (c, dp = 0) => `${fmt(tempValue(c), dp)}°`;
  const tempFull = (c, dp = 0) => `${fmt(tempValue(c), dp)}°${st.temp}`;
  /** A round length for a scale bar: { metres, label } close to (and not over) the given metres. */
  function nice(maxM) {
    const steps = [1, 2, 2.5, 5].flatMap((s) => [1, 10, 100, 1000, 10000].map((p) => s * p)).sort((a, b) => a - b);
    if (!imp()) { const n = steps.reduce((b, s) => (s <= maxM ? s : b), 1); return { metres: n, label: n >= 1000 ? `${fmt(n / 1000, n % 1000 ? 1 : 0)} km` : `${fmt(n)} m` }; }
    const ft = steps.reduce((b, s) => (s <= maxM * FT ? s : b), 1);
    if (ft >= 2640) { const mi = [0.5, 1, 2, 5, 10].reduce((b, s) => (s * MI <= maxM ? s : b), 0.5); return { metres: mi * MI, label: `${fmt(mi, mi < 1 ? 1 : 0)} mi` }; }
    return { metres: ft / FT, label: `${fmt(ft)} ft` };
  }

  /** Wind speed: m/s (metric) or mph (imperial). */
  const speed = (ms, dp = 1) => (imp() ? `${fmt(ms * 2.23694, dp)} mph` : `${fmt(ms, dp)} m/s`);

  function set(change) {
    Object.assign(st, change);
    try { localStorage.setItem("madar-units", JSON.stringify(st)); } catch (e) { /* fine */ }
    listeners.forEach((f) => f(st));
  }
  const onChange = (f) => listeners.push(f);

  return { st, set, onChange, len, height, heightUnit, area, areaValue, areaUnit, land, landValue, landUnit, landWord, perLand, temp, tempValue, tempFull, speed, nice, FT, MI, ACRE, SQFT };
})();
if (typeof module !== "undefined") module.exports = Units;
