"""Give every unnamed mosque, school, clinic, park and bus stop a readable name.

OpenStreetMap has no name for many of them (about 8 in 10 mosques on the island). We first look for a
fresh OSM name nearby (same kind of place, within 30 m); otherwise we describe the place by its nearest named
street ("Mosque on Al Khubeirah Street"), or by its district. Described names get a flag (5th value = 1)
so the app can say "name not recorded".

Inputs (Overpass API, bbox 24.38,54.30,24.54,54.48), saved as JSON:
  pois.json    : nwr amenity~place_of_worship|school|kindergarten|college|hospital|clinic|doctors|dentist|bus_station,
                 leisure~park|playground|dog_park, node highway=bus_stop;  "out tags center;"
  streets.json : way["highway"]["name"];  "out tags geom;"
Usage: python3 tools/name_places.py pois.json streets.json      (rewrites data/abudhabi.js in place)
"""
import json, math, re, sys

DATA = "data/abudhabi.js"
pois_path, streets_path = sys.argv[1], sys.argv[2]
src = open(DATA, encoding="utf-8").read()
head, body = src.split("window.MADAR_DATA = ", 1)
body = body.rstrip().rstrip(";")
D = json.loads(body)

LAT0 = 24.46
KX, KY = 111320 * math.cos(math.radians(LAT0)), 110574
m = lambda lon, lat: (lon * KX, lat * KY)
ONE = {"mosque": "Mosque", "school": "School", "health": "Clinic", "park": "Park", "transit": "Bus stop"}

def kind(t):
    a, l = t.get("amenity"), t.get("leisure")
    if a == "place_of_worship": return "mosque" if t.get("religion", "muslim") == "muslim" else None
    if a in ("school", "kindergarten", "college"): return "school"
    if a in ("hospital", "clinic", "doctors", "dentist"): return "health"
    if l in ("park", "playground", "dog_park"): return "park"
    if a == "bus_station" or t.get("highway") == "bus_stop": return "transit"

def en(t):
    return (t.get("name:en") or t.get("name") or t.get("name:ar") or "").strip()

named = {}
for e in json.load(open(pois_path))["elements"]:
    t = e.get("tags", {}); k = kind(t); n = en(t)
    if not k or not n: continue
    lon, lat = (e["lon"], e["lat"]) if "lon" in e else (e["center"]["lon"], e["center"]["lat"])
    named.setdefault(k, []).append((m(lon, lat), n))

def tidy(s):
    s = re.sub(r"\bSt\b\.?", "Street", s)
    return s

segs = []
for e in json.load(open(streets_path))["elements"]:
    t = e.get("tags", {})
    n = t.get("name:en") or t.get("name")
    if not n or t.get("highway") in ("motorway", "motorway_link", "trunk_link", "primary_link", "service", "footway", "steps"): continue
    pts = [m(g["lon"], g["lat"]) for g in e.get("geometry", [])]
    for a, b in zip(pts, pts[1:]): segs.append((a, b, tidy(n)))
grid = {}
for s in segs:
    for x in range(int(min(s[0][0], s[1][0]) // 200), int(max(s[0][0], s[1][0]) // 200) + 1):
        for y in range(int(min(s[0][1], s[1][1]) // 200), int(max(s[0][1], s[1][1]) // 200) + 1):
            grid.setdefault((x, y), []).append(s)

def seg_d(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = dx * dx + dy * dy
    k = 0 if L == 0 else max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
    return math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy)

def street(p, r=150):
    best, bd = None, r
    gx, gy = int(p[0] // 200), int(p[1] // 200)
    for x in (gx - 1, gx, gx + 1):
        for y in (gy - 1, gy, gy + 1):
            for a, b, n in grid.get((x, y), []):
                d = seg_d(p, a, b)
                if d < bd: best, bd = n, d
    return best

districts = [(m(lon / 1e6, lat / 1e6), en_) for en_, ar, lon, lat in D["districts"]]
stats = {"osm": 0, "street": 0, "district": 0}
out = []
for row in D["places"]:
    g, lon, lat, name = row[:4]
    flag = 0
    if not name and g in ONE:
        p = m(lon / 1e6, lat / 1e6)
        hit = min(((math.hypot(q[0] - p[0], q[1] - p[1]), n) for q, n in named.get(g, [])), default=(1e9, ""))
        if hit[0] < 30:
            name = hit[1][:60]; stats["osm"] += 1
        else:
            s = street(p); flag = 1
            if s: name = f"{ONE[g]} on {s}"[:60]; stats["street"] += 1
            else:
                d = min(districts, key=lambda q: math.hypot(q[0][0] - p[0], q[0][1] - p[1]))[1]
                name = f"{ONE[g]} in {d}"[:60]; stats["district"] += 1
    out.append([g, lon, lat, name, flag] if flag else [g, lon, lat, name])
D["places"] = out
open(DATA, "w", encoding="utf-8").write(head + "window.MADAR_DATA = " + json.dumps(D, ensure_ascii=False, separators=(",", ":")) + ";\n")
print(stats)
