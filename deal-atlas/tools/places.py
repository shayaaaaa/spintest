"""Names for the places menu and search. Usage: python places.py OVERTURE_DIR WORK_DIR"""
import sys, json, collections
from geo import *
OV, WORK = sys.argv[1:3]
TOP = [('Downtown Vancouver', 49.2827, -123.1187), ('Mount Pleasant', 49.2652, -123.1010), ('False Creek Flats', 49.2716, -123.0880), ('Metrotown, Burnaby', 49.2276, -123.0030), ('Brentwood, Burnaby', 49.2664, -123.0016),
       ('Richmond Centre', 49.1690, -123.1366), ('New Westminster', 49.2030, -122.9110), ('Surrey City Centre', 49.1896, -122.8480), ('Newton, Surrey', 49.1333, -122.8430), ('Campbell Heights, Surrey', 49.0640, -122.6975), ('White Rock', 49.0240, -122.8030),
       ('Annacis Island, Delta', 49.1660, -122.9420), ('Ladner, Delta', 49.0890, -123.0820), ('Coquitlam Centre', 49.2748, -122.8006), ('Port Coquitlam', 49.2618, -122.7806), ('Port Moody', 49.2778, -122.8450), ('North Vancouver', 49.3150, -123.0730), ('West Vancouver', 49.3275, -123.1560),
       ('Langley City', 49.1040, -122.6600), ('Willowbrook, Langley', 49.1130, -122.6680), ('Pitt Meadows', 49.2260, -122.6890), ('Maple Ridge', 49.2190, -122.5980), ('Mission', 49.1333, -122.3090), ('Abbotsford', 49.0500, -122.3060), ('Chilliwack', 49.1680, -121.9530), ('Agassiz, Kent', 49.2390, -121.7640), ('Harrison Hot Springs', 49.3010, -121.7830), ('Hope', 49.3800, -121.4410)]
t = pq.read_table(f'{OV}/division.parquet'); n = primary(t['names'].to_pylist()); s = t['subtype'].to_pylist()
xy = shapely.get_coordinates(shapely.centroid(project(shapely.from_wkb(t['geometry'].to_numpy(zero_copy_only=False)))))
out = []
for name, la, lo in TOP:
    x, y = TF.transform(lo, la); out.append([name, round(x - E0), round(y - N0), 1])
seen = {o[0].split(',')[0] for o in out}
for a, b, (x, y) in zip(n, s, xy):
    if a and b in ('macrohood', 'neighborhood') and a not in seen and 0 < x < 153500 and 0 < y < 53300 and not a.startswith('Area ') and a not in ('Downtown', 'City Centre', 'Town Centre', 'The Village', 'Smith', 'Hamilton', 'Thompson'): seen.add(a); out.append([a, round(x), round(y), 0])
json.dump(out, open(f'{WORK}/places.json', 'w'), ensure_ascii=False); print(len(out), out[-3:], [o for o in out if o[0] == 'Hope'])
