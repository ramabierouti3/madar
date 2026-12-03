/*
 * mobile.js: the phone layout. On narrow screens (≤ 700 px) the map fills the screen and the panels
 * move into a sheet at the bottom with three tabs: Area (the left panel), Layers (the right panel)
 * and Ask (the ask bar). Drag the handle (or tap it) to raise or lower the sheet.
 * The same elements are moved, not copied, so everything keeps working; on a wide screen they go back.
 * Tells app.js the sheet's height ("madar:sheet" event) so the map keeps the circle visible above it.
 */
(() => {
  const mq = window.matchMedia("(max-width: 700px)");
  const sheet = document.getElementById("sheet");
  const panes = Object.fromEntries([...sheet.querySelectorAll(".spane")].map((p) => [p.dataset.pane, p]));
  const parts = { area: document.querySelector(".left"), layers: document.getElementById("right"), ask: document.getElementById("ask"), climate: document.getElementById("climate-panel"), timeline: document.getElementById("timeline") };
  const home = Object.fromEntries(Object.entries(parts).map(([k, el]) => [k, { parent: el.parentNode, next: el.nextSibling }]));
  const STATES = { min: 0.16, peek: 0.42, full: 0.82 }; // share of the screen height
  let state = "peek";

  const vh = () => window.innerHeight;
  function setHeight(px, animate = true) {
    sheet.classList.toggle("dragging", !animate);
    const h = Math.round(Math.max(96, Math.min(vh() * 0.9, px)));
    document.documentElement.style.setProperty("--sheet-h", `${h}px`);
    window.dispatchEvent(new CustomEvent("madar:sheet", { detail: { height: h, final: animate } }));
  }
  function setState(s) {
    state = s;
    setHeight(vh() * STATES[s]);
  }
  function showPane(name) {
    for (const [k, p] of Object.entries(panes)) p.hidden = k !== name;
    sheet.querySelectorAll(".stabs button").forEach((b) => {
      b.classList.toggle("on", b.dataset.pane === name);
      b.setAttribute("aria-selected", String(b.dataset.pane === name));
    });
    if (state === "min") setState("peek");
  }

  function apply() {
    if (mq.matches) {
      panes.climate.append(parts.timeline, parts.climate);
      for (const k of ["area", "layers", "ask"]) panes[k].append(parts[k]);
      document.body.classList.add("mobile");
      document.getElementById("search").placeholder = "Search Abu Dhabi";
      // Start with the map credits folded into the (i) button, so they don't cover the map.
      setTimeout(() => document.querySelectorAll(".maplibregl-ctrl-attrib").forEach((a) => a.classList.remove("maplibregl-compact-show")), 1500);
      sheet.hidden = false;
      setState(state);
    } else {
      for (const [k, el] of Object.entries(parts)) {
        const { parent, next } = home[k];
        if (next && next.parentNode === parent) parent.insertBefore(el, next); else parent.append(el);
      }
      document.body.classList.remove("mobile");
      document.getElementById("search").placeholder = "Search a district or place";
      sheet.hidden = true;
      window.dispatchEvent(new CustomEvent("madar:sheet", { detail: { height: 0, final: true } }));
    }
  }

  sheet.querySelectorAll(".stabs button").forEach((b) => b.addEventListener("click", () => {
    showPane(b.dataset.pane);
    if (b.dataset.pane === "ask") setState("full");
    // The Climate tab switches the map into Climate mode; any other tab switches it back.
    if (typeof ClimateUI !== "undefined") { if (b.dataset.pane === "climate") ClimateUI.show(); else ClimateUI.hide(); }
  }));

  // After asking, lower the sheet so the answer's pins on the map are visible.
  document.getElementById("ask-form").addEventListener("submit", () => {
    if (!mq.matches) return;
    document.getElementById("ask-input").blur();
    setTimeout(() => setState("peek"), 350);
  });
  document.getElementById("chips").addEventListener("click", () => { if (mq.matches) setTimeout(() => setState("peek"), 350); });

  // Drag the handle or the tabs to resize; a tap on the handle cycles min → peek → full.
  const handle = document.getElementById("sheet-head");
  let start = null;
  handle.addEventListener("touchstart", (e) => {
    start = { y: e.touches[0].clientY, h: sheet.getBoundingClientRect().height, t: performance.now(), moved: false };
  }, { passive: true });
  handle.addEventListener("touchmove", (e) => {
    if (!start) return;
    const dy = start.y - e.touches[0].clientY;
    if (Math.abs(dy) > 6) start.moved = true;
    if (start.moved) { setHeight(start.h + dy, false); e.preventDefault(); }
  }, { passive: false });
  handle.addEventListener("touchend", (e) => {
    if (!start) return;
    const h = sheet.getBoundingClientRect().height;
    const quick = performance.now() - start.t < 250;
    if (!start.moved) {
      if (e.target.closest(".grab")) setState(state === "min" ? "peek" : state === "peek" ? "full" : "min");
    } else {
      // Snap to the nearest height; a quick flick goes one step in its direction.
      const order = ["min", "peek", "full"];
      let next = order.reduce((best, s) => (Math.abs(vh() * STATES[s] - h) < Math.abs(vh() * STATES[best] - h) ? s : best), "peek");
      if (quick) next = h > start.h ? order[Math.min(2, order.indexOf(state) + 1)] : order[Math.max(0, order.indexOf(state) - 1)];
      setState(next);
    }
    start = null;
  });
  document.getElementById("sheet-grab").addEventListener("click", () => {
    // Mouse/keyboard: cycle the heights (touch is handled above).
    if (matchMedia("(hover: hover)").matches) setState(state === "min" ? "peek" : state === "peek" ? "full" : "min");
  });

  window.addEventListener("resize", () => { if (mq.matches) setState(state); });
  mq.addEventListener("change", apply);
  apply();
})();
