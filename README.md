# Madar

A map explorer for Abu Dhabi Island, for masterplanning research. Open `index.html`
in a browser (needs internet for the map).

- Drag the walking circle (2–20 min) to see residents, land use, building heights,
  green space and amenities within reach.
- Ask questions in plain English ("Schools within 15 min", "Where are homes far from a clinic?").
- Measure distances and areas; search districts and places.
- Climate mode: shadows for any month and hour, streets in shade, feels-like in sun vs shade, the coolest walk to the nearest mosque/school/clinic/park, heat calendar and wind rose.
- Export the area as DXF, 3dm (Rhino), CSV, or diagrams as PNG, SVG and PDF (a Save window lets you choose the folder in Chrome/Edge).

## Files

| File | Role |
|------|------|
| `index.html`, `explorer.css` | The page and its look |
| `app.js` | Map, panels, ask bar, measuring, exports |
| `geo.js` | All calculations (tested) |
| `export3dm.js` | Rhino 3dm export (rhino3dm.js from a CDN) |
| `data/abudhabi.js` | Bundled data for Abu Dhabi Island |
| `tools/` | Scripts that rebuild the data |
| `tests/madar.test.js` | Automated tests: `node --test tests/*.test.js` |

## Data

Overture Maps Foundation (buildings, land use, roads, shops and services),
© OpenStreetMap contributors (mosques, schools, clinics, parks, bus stops),
WorldPop 2025 (population, CC BY 4.0), Open-Meteo / ERA5 (weather, CC BY 4.0). Basemap: OpenFreeMap.
Many building heights and some building uses are estimated; the app says which.
