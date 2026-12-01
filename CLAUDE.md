# About me
- I'm strong in Grasshopper/Rhino and new to software engineering.

# Why I'm doing this
- Long-term goal: build software that saves planners, architects and landscape architects days of tedious work, good enough that businesses would pay for it.
- Lesson so far: tools that solve one problem in isolation get pushback. Good tools plug into existing workflows (import/export CAD, DXF, Excel).

# How to work with me
- Just do the task. Pick sensible defaults and go. Don't quiz me or ask "logic questions".
- Ask only if truly blocked, and then one short question at most.
- Keep replies short: 2–3 lines on what changed and which file to open. No explanations unless I ask.
- Don't ask me to write code, and never give me terminal commands.
- I test either with GitHub Desktop (personal laptop: Pull origin on main) or by downloading the ZIP of main (work laptop: Code → Download ZIP). Either way: before saying something is ready, commit, merge into main, push, and confirm it's done.

- New ideas or directions: talk them through and agree a plan before building (mock-up images are welcome).

# Current project
- Madar: open index.html. A Morphocode-style explorer of Abu Dhabi Island (agreed after mood board + mock-ups): MapLibre 4.7.1 map (cdnjs) on an OpenFreeMap light basemap, white "clay" 3D buildings, a draggable walking circle (2–20 min, 80 m/min, straight line) whose buildings colour by land use (or height). Left panel: residents (WorldPop 2025), density, buildings, FAR, land-use mix by floor area, mosques/schools/clinics within reach, all places. Right panel (collapsible): layers (land use, height, green, places, population heatmap), heights histogram, nearest mosque/school/clinic/park. Ask bar: plain-English questions answered from the data (geo.js ask(): counts within N min, nearest X, homes far from X, green, tallest, people, land-use mix); pins drop, Copy for report, Make diagram. Measure tool (lengths, areas): drawn by the map (sharp labels in white pills), live segment follows the mouse, snaps to building corners (Shift = free), click the first point to close an area. Search districts and places. Exports: DXF (R12, buildings as polylines with thickness = height, layers MADAR-<USE>, green, roads, circle; centre 0,0), 3dm (rhino3dm, closed extrusions by use, Rhino 7), CSV per building. Diagram mode (diagram.js): a page frame on the map (A3 landscape, A4 portrait, 16:9, square); themes Land use / Heights / Figure-ground / Green network / Walk to places / Population; camera Plan or 3D from NE/NW/SW/SE (low/medium/high angle, fit to circle, or drag); style Light / Ink (soft charcoal #4A5058, not black) / Night; per-category on/off switches (uses, place groups, outside buildings, green, circle); page items on/off (title, key numbers, legend, north arrow, scale bar in plan, map labels, basemap, sources); editable title. Exports: PNG (any view, ~3× screen), SVG and PDF vectors (Plan view only; every category a named group; PDF via jsPDF 2.5.1 + svg2pdf.js 2.2.3 from CDNs). Motion: intro fly-in with buildings rising, panels arrive, number count-ups, circle grows, pins drop; all off with reduced motion. Data (bundled, data/abudhabi.js, ~6 MB, built by tools/build_data.py): Overture 2026-11-18 buildings/land use/roads/places; OpenStreetMap points (via OpenFreeMap tiles, tools/osm_poi.js) for mosques, schools, clinics, parks, bus stops; WorldPop 2025 100 m population. Heights recorded for ~13% island-wide (more downtown); others estimated from nearby recorded buildings and flagged. Building use: recorded, from land use, or "inferred residential" (flagged). Files: geo.js (all maths, tested), app.js, export3dm.js, explorer.css, index.html (+ tests/madar.test.js). Later: climate layer (sun, shade, wind), real AI model for the Ask bar (needs an API key), walking routes on streets, more of the UAE.
- Moved out of the plot-feasibility repository into this one on 2026-12-01.

# Session log
At the end of each session, add 3-5 lines here: what we built, the new concepts I learned, and what I'm still unsure about. Keep it short so I can paste it to my other assistant.

## 2026-12-01 (Madar explorer)
- Agreed, then built: Madar (index.html), a Morphocode-style map of Abu Dhabi Island: walking circle, land use, heights, green, population, amenities, ask bar, measuring, search; exports DXF, 3dm, CSV and diagram PNG. Style from your mood board (grey canvas, white clay city, black controls, colour only for data). 8 new tests (82 pass).
- Concepts: open map data (Overture Maps, OpenStreetMap, WorldPop) and why sources need checking (social-media place pins were in the wrong spots, so civic places come from OpenStreetMap); vector map tiles; bundling data as a .js file so it works from a folder; feature-state (colouring only the buildings inside the circle); estimated vs recorded data, shown openly.
- Still open: WorldPop residents look low for downtown (about 35 per ha); most heights are estimated; the circle is straight-line, not along streets; Ask answers come from built-in rules, a real AI model needs an API key (cost per question).
- Later: measuring made instant and sharp: labels drawn by the map instead of HTML boxes (which blurred), a live segment and total while moving the mouse, snapping to building corners.
- Later: the circle follows every click: a new click cancels the previous glide (it used to drift back to an older spot), the glide is quicker (220 ms) and panels refresh less often while moving; a click with a small hand movement still counts as a click.
- Later: Diagram mode: framed page, themes, camera presets, category switches, Light/Ink/Night, and SVG/PDF vector export (Plan view) with named layers for Illustrator. Concepts: vector vs raster; one SVG overlay used for screen, PNG and PDF so they always match; projecting map coordinates onto a page in millimetres.
