"""
build_data.py: packs open data for one area into explorer/data/<area>.js.

Run once by a developer (not by users). Sources:
  - Overture Maps 2026-11-18 (buildings, places, land use, roads), CDLA-Permissive-2.0 / ODbL
    downloaded as GeoParquet with tools/fetch_overture.py
  - WorldPop 2025 constrained 100 m population (R2025A), CC BY 4.0

Output is a plain JavaScript file (window.MADAR_DATA = {...}) so the site works when
opened straight from a folder (file://), where browsers refuse to fetch() local JSON.

Coordinates are stored as integers in 1e-6 degrees (about 0.1 m), delta-encoded
per ring, to keep the file small. explorer/geo.js decodes them.

Building use and height:
  use    = what the data says (building type, places inside the footprint, land use),
           else "residential (inferred)" when nothing else is recorded
  height = recorded height, else recorded floors × 3.5 m, else ESTIMATED: the median
           height of recorded buildings of similar footprint within 300 m, else by size.
  Each building carries flags saying which of these applied.
"""
import json, math, sys, statistics, collections
import numpy as np
import pyarrow.parquet as pq
import rasterio
from rasterio.windows import from_bounds
from shapely import wkb
from shapely.geometry import Point, Polygon, MultiPolygon
from shapely.strtree import STRtree

DATA = sys.argv[1]           # folder with ad_*.parquet and pop2025.tif
OUT = sys.argv[2]            # explorer/data/abudhabi.js
W, S, E, N = 54.30, 24.38, 54.48, 24.54
LAT0 = (S + N) / 2
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110574

def m(lon, lat):
    return ((lon - W) * KX, (lat - S) * KY)

def enc_ring(coords):
    out, px, py = [], 0, 0
    for lon, lat in coords:
        x, y = round(lon * 1e6), round(lat * 1e6)
        out += [x - px, y - py]
        px, py = x, y
    return out

def outer(geom):
    if isinstance(geom, MultiPolygon):
        geom = max(geom.geoms, key=lambda g: g.area)
    return geom if isinstance(geom, Polygon) else None

# --- places → amenity groups --------------------------------------------------------------
GROUPS = {
    "mosque": {"muslim_place_of_worship"},
    "worship": {"christian_place_of_worship", "religious_organization", "place_of_worship", "hindu_place_of_worship", "sikh_place_of_worship"},
    "school": {"education", "place_of_learning", "preschool", "specialty_school", "college_university", "school", "elementary_school",
               "high_school", "middle_school", "kindergarten", "educational_service", "college", "university"},
    "health": {"hospital", "outpatient_care_facility", "health_care", "dental_clinic", "pharmacy_and_drug_store", "medical_center",
               "clinic", "doctor", "urgent_care"},
    "park": {"park", "beach", "playground", "garden"},
    "food": {"restaurant", "cafe", "casual_eatery", "coffee_shop", "fast_food_restaurant", "bar", "bakery", "dessert_shop"},
    "shop": {"fashion_and_apparel_store", "food_and_beverage_store", "shopping", "shopping_mall", "hardware_home_and_garden_store",
             "flowers_and_gifts_store", "electronics_store", "personal_care_and_beauty_store", "sporting_goods_store", "grocery_store",
             "supermarket", "convenience_store"},
    "hotel": {"hotel", "lodging"},
    "office": {"corporate_or_business_office", "professional_service", "real_estate_service", "financial_service", "bank_or_credit_union",
               "b2b_office_and_professional_service", "attorney_or_law_firm", "travel_service", "media_service"},
    "civic": {"government_office", "embassy", "social_or_community_service", "library", "post_office", "police_station",
              "fire_station", "community_center", "museum", "historic_site"},
    "sport": {"gym", "sport_or_fitness_facility", "sport_league", "stadium_arena", "swimming_pool"},
}
GROUP_OF = {c: g for g, cats in GROUPS.items() for c in cats}

# Places come from two sources:
#  - OpenStreetMap points (from OpenFreeMap vector tiles, tools/osm_poi.js) for mosques, schools, clinics,
#    parks and bus stops: mapped by people on the ground, so locations are reliable.
#  - Overture places for shops, food, hotels, offices, sport and civic buildings. Many of these come from
#    social-media check-ins: we drop low-confidence ones and names that belong to another city.
OSM_GROUP = {
    ("place_of_worship", "muslim"): "mosque", ("place_of_worship", "christian"): "worship", ("place_of_worship", "jewish"): "worship",
    ("place_of_worship", "hindu"): "worship", ("place_of_worship", "sikh"): "worship",
    ("school", "school"): "school", ("school", "kindergarten"): "school", ("college", "college"): "school", ("college", "university"): "school",
    ("hospital", "hospital"): "health", ("hospital", "clinic"): "health", ("doctors", "doctors"): "health", ("dentist", "dentist"): "health",
    ("park", "park"): "park", ("playground", "playground"): "park", ("dog_park", "dog_park"): "park",
    ("bus", "bus_stop"): "transit", ("bus", "bus_station"): "transit",
}
OSM_ONLY = {"mosque", "worship", "school", "health", "park", "transit"}
places = []
for p in json.load(open(f"{DATA}/osm_poi.json")):
    g = OSM_GROUP.get((p.get("cls"), p.get("sub")))
    if g and W <= p["lon"] <= E and S <= p["lat"] <= N:
        places.append({"g": g, "lon": p["lon"], "lat": p["lat"], "name": (p.get("name") or p.get("ar") or "")[:60], "src": "osm"})

ELSEWHERE = ("dubai", "sharjah", "ajman", "fujairah", "ras al khaimah", "umm al quwain", "palm jumeirah", "jumeira beach", "jumeirah beach")
for r in pq.read_table(f"{DATA}/ad_places.parquet").to_pylist():
    if (r.get("confidence") or 0) < 0.6:
        continue
    tax = r.get("taxonomy") or {}
    cat = r.get("basic_category") or tax.get("primary")
    g = GROUP_OF.get(cat)
    if not g:
        for h in tax.get("hierarchy") or []:
            if h in GROUP_OF:
                g = GROUP_OF[h]; break
    if not g or g in OSM_ONLY:
        continue
    name = ((r.get("names") or {}).get("primary") or "").strip()
    if any(w in name.lower() for w in ELSEWHERE):
        continue
    pt = wkb.loads(r["geometry"])
    places.append({"g": g, "lon": pt.x, "lat": pt.y, "name": name[:60], "src": "overture"})

# --- land use -------------------------------------------------------------------------------
GREEN = {"grass", "garden", "park", "pitch", "playground", "meadow", "green", "recreation_ground", "flowerbed", "golf_course",
         "cemetery", "orchard", "tee", "village_green", "nature_reserve"}
LU_USE = {"residential": "res", "commercial": "com", "retail": "com", "industrial": "ind", "school": "civ", "hospital": "civ",
          "college": "civ", "university": "civ", "religious": "civ", "military": "civ"}
greens, lu_polys, lu_use = [], [], []
for r in pq.read_table(f"{DATA}/ad_landuse.parquet").to_pylist():
    g = outer(wkb.loads(r["geometry"]))
    if g is None or g.is_empty:
        continue
    if r["class"] in GREEN:
        greens.append((r["class"], g))
    if r["class"] in LU_USE:
        lu_polys.append(g); lu_use.append(LU_USE[r["class"]])
lu_tree = STRtree(lu_polys) if lu_polys else None

# --- buildings ------------------------------------------------------------------------------
RES = {"house", "apartments", "residential", "detached", "dormitory", "semidetached_house", "terrace", "villa", "bungalow", "stilt_house"}
COM = {"commercial", "retail", "office", "hotel", "supermarket", "kiosk"}
IND = {"warehouse", "industrial", "factory", "storage_tank", "hangar"}
CIV = {"school", "university", "college", "hospital", "mosque", "church", "religious", "civic", "government", "public",
       "kindergarten", "train_station", "transportation", "sports_hall", "stadium", "fire_station", "police"}
SKIP = {"roof", "carport", "shelter", "garage", "garages", "shed", "hut", "construction", "ruins", "parking"}

raw = []
for r in pq.read_table(f"{DATA}/ad_buildings.parquet").to_pylist():
    if r.get("is_underground"):
        continue
    g = outer(wkb.loads(r["geometry"]))
    if g is None or g.is_empty:
        continue
    cls = r.get("class") or ""
    if cls in SKIP:
        continue
    xy = Polygon([m(*c) for c in g.exterior.coords])
    area = xy.area
    if area < 12:
        continue
    h = r.get("height")
    f = r.get("num_floors")
    if h and 2 <= h <= 600:
        height, src = h, "h"
    elif f and 1 <= f <= 160:
        height, src = f * 3.5, "f"
    else:
        height, src = None, "e"
    name = ((r.get("names") or {}).get("primary") or "") if r.get("names") else ""
    raw.append({"g": g, "xy": xy, "area": area, "cls": cls, "h": height, "src": src, "name": name[:60],
                "ds": (r.get("sources") or [{}])[0].get("dataset", "")})

# Height estimate from nearby recorded buildings of similar size.
known = [b for b in raw if b["h"]]
kc = np.array([[b["xy"].centroid.x, b["xy"].centroid.y] for b in known]) if known else np.zeros((0, 2))
ka = np.array([b["area"] for b in known])
kh = np.array([b["h"] for b in known])
for b in raw:
    if b["h"]:
        continue
    c = b["xy"].centroid
    near = []
    if len(kc):
        d = np.hypot(kc[:, 0] - c.x, kc[:, 1] - c.y)
        ok = (d < 300) & (ka > b["area"] * 0.5) & (ka < b["area"] * 2)
        near = kh[ok]
    if len(near) >= 3:
        b["h"] = float(np.median(near))
    else:
        # by size: villa scale, low-rise, mid-rise
        b["h"] = 7.0 if b["area"] < 350 else 14.0 if b["area"] < 900 else 24.0
    b["src"] = "e"

# Use from places inside the footprint (shapely tree of building outlines).
btree = STRtree([b["g"] for b in raw])
inside = collections.defaultdict(list)
for p in places:
    pt = Point(p["lon"], p["lat"])
    for i in btree.query(pt, predicate="intersects"):
        inside[int(i)].append(p["g"])

def classify(i, b):
    cls = b["cls"]
    gs = inside.get(i, [])
    if cls in CIV or any(g in ("mosque", "worship", "school", "health", "civic") for g in gs):
        return "civ", "t"
    if cls in IND:
        return "ind", "t"
    if cls in COM or any(g in ("hotel", "office") for g in gs) and b["h"] < 18:
        return "com", "t"
    shops = sum(1 for g in gs if g in ("shop", "food", "office", "hotel", "sport"))
    if cls in RES:
        return ("mix", "t") if shops else ("res", "t")
    if shops:
        return ("mix", "t") if b["h"] >= 10 else ("com", "t")
    if lu_tree is not None:
        for j in lu_tree.query(b["g"].centroid, predicate="intersects"):
            return lu_use[int(j)], "l"
    return "res", "i"   # nothing else recorded: residential, inferred

USES = ["res", "mix", "com", "civ", "ind"]
buildings = []
for i, b in enumerate(raw):
    use, basis = classify(i, b)
    ring = list(b["g"].exterior.coords)[:-1]
    buildings.append([USES.index(use), round(b["h"] * 10), "hfe".index(b["src"]), "tli".index(basis),
                      b["name"], enc_ring(ring)])

# --- population grid (WorldPop 2025, 100 m) -----------------------------------------------------
with rasterio.open(f"{DATA}/pop2025.tif") as r:
    win = from_bounds(W, S, E, N, r.transform).round_offsets().round_lengths()
    a = r.read(1, window=win).astype(float)
    a[a < 0] = 0
    t = r.window_transform(win)
pop_cells = []
for (row, col), v in np.ndenumerate(a):
    if v >= 0.5:
        lon, lat = t * (col + 0.5, row + 0.5)
        pop_cells.append([round(lon * 1e6), round(lat * 1e6), round(float(v), 1)])

# --- roads (centre lines, for export and later walking routes) -------------------------------------
ROADS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 1, "tertiary": 2, "residential": 3, "unclassified": 3,
         "living_street": 3, "service": 4, "footway": 5, "pedestrian": 5, "path": 5, "steps": 5, "cycleway": 5}
roads = []
for r in pq.read_table(f"{DATA}/ad_roads.parquet").to_pylist():
    k = ROADS.get(r.get("class"))
    if k is None:
        continue
    g = wkb.loads(r["geometry"])
    if g.geom_type != "LineString":
        continue
    roads.append([k, enc_ring(list(g.coords))])

# --- district names (Overture divisions: neighbourhoods), English and Arabic ---------------------------
districts, seen = [], set()
for r in pq.read_table(f"{DATA}/ad_div.parquet").to_pylist():
    if r.get("subtype") not in ("macrohood", "neighborhood", "microhood"):
        continue
    names = r.get("names") or {}
    ar = names.get("primary") or ""
    common = dict(names.get("common") or [])
    en = common.get("en") or (ar if ar.isascii() else "")
    pt = wkb.loads(r["geometry"]).representative_point()
    key = (en or ar)
    if key in seen:
        continue
    seen.add(key)
    districts.append([en, ar if not ar.isascii() else common.get("ar", ""), round(pt.x * 1e6), round(pt.y * 1e6)])

greens_out = [[cls, enc_ring(list(g.exterior.coords)[:-1])] for cls, g in greens]
places_out = [[p["g"], round(p["lon"] * 1e6), round(p["lat"] * 1e6), p["name"]] for p in places]

data = {
    "area": "Abu Dhabi Island",
    "bbox": [W, S, E, N],
    "uses": USES,
    "buildings": buildings,
    "greens": greens_out,
    "places": places_out,
    "pop": pop_cells,
    "roads": roads,
    "districts": districts,
    "sources": {
        "buildings": "Overture Maps 2026-11-18 (OpenStreetMap, Microsoft ML Buildings)",
        "places": "OpenStreetMap (mosques, schools, clinics, parks, bus stops) and Overture Maps 2026-11-18 places (shops, food, offices, hotels)",
        "landuse": "Overture Maps 2026-11-18 land use (OpenStreetMap)",
        "population": "WorldPop 2025, 100 m constrained (R2025A)",
        "roads": "Overture Maps 2026-11-18 transportation (OpenStreetMap)",
    },
}
with open(OUT, "w") as f:
    f.write("/* Generated by tools/build_data.py. Data © OpenStreetMap contributors (ODbL), Overture Maps Foundation (CDLA-Permissive-2.0), WorldPop (CC BY 4.0). */\n")
    f.write("window.MADAR_DATA = ")
    json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    f.write(";\n")

src = collections.Counter("hfe"[b[2]] for b in buildings)
use = collections.Counter(USES[b[0]] + "/" + "tli"[b[3]] for b in buildings)
print(f"buildings {len(buildings)} heights {dict(src)} uses {dict(use)}")
print("districts", len(districts), [d[0] or d[1] for d in districts][:40])
print(f"places {len(places_out)} greens {len(greens_out)} pop cells {len(pop_cells)} people {round(float(a.sum()))} roads {len(roads)}")
