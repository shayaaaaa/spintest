"""Clean building outlines and settle a height, floor count and kind for each."""
import numpy as np, shapely
from geo import load

HOUSE, APT, RETAIL, OFFICE, INDUSTRIAL, CIVIC, SHED, FARM, CANOPY = range(1, 10)
KIND = {}
for k, cs in {
    HOUSE: 'house detached semidetached_house terrace residential cabin bungalow static_caravan houseboat duplex farm',
    APT: 'apartments dormitory hotel',
    RETAIL: 'retail supermarket kiosk', OFFICE: 'office commercial',
    INDUSTRIAL: 'industrial warehouse manufacture hangar storage_tank service works',
    CIVIC: 'school church university civic hospital public college train_station fire_station stadium cathedral chapel temple mosque synagogue library kindergarten government transportation sports_centre sports_hall',
    SHED: 'garage garages shed carport outbuilding boathouse hut shelter toilets',
    FARM: 'barn farm_auxiliary greenhouse stable silo cowshed sty glasshouse',
    CANOPY: 'roof canopy parking'}.items():
    for c in cs.split(): KIND[c] = k
SUB = {'residential': HOUSE, 'commercial': OFFICE, 'industrial': INDUSTRIAL, 'agricultural': FARM, 'education': CIVIC, 'civic': CIVIC,
       'religious': CIVIC, 'medical': CIVIC, 'outbuilding': SHED, 'service': INDUSTRIAL, 'transportation': CIVIC, 'entertainment': CIVIC, 'military': CIVIC}


def prepare(ov, clip=None):
    g, a = load(f'{ov}/building.parquet', ['height', 'num_floors', 'class', 'subtype'])
    h = np.array([v if v else np.nan for v in a['height']], float)
    nf = np.array([v if v else 0 for v in a['num_floors']], int)
    kind = np.array([KIND.get(c) or SUB.get(s) or 0 for c, s in zip(a['class'], a['subtype'])], np.uint8)
    multi = shapely.get_type_id(g) == 6
    g[multi] = [max(x.geoms, key=lambda p: p.area) for x in g[multi]]
    area = shapely.area(g)
    c = shapely.get_coordinates(shapely.centroid(g))
    keep = (area > 14) & (c[:, 1] > -60) & (c[:, 0] > 0)
    if clip: keep &= (c[:, 0] > clip[0]) & (c[:, 0] < clip[2]) & (c[:, 1] > clip[1]) & (c[:, 1] < clip[3])
    g, h, nf, kind, area = g[keep], h[keep], nf[keep], kind[keep], area[keep]
    g = shapely.simplify(g, 0.35)
    measured = np.isfinite(h)
    # unlabelled outlines: small ones are garages, mid-sized ones houses; large ones are settled by lot use later
    kind = np.where((kind == 0) & (area < 55), SHED, kind)
    guess = np.select([nf > 0, kind == SHED, kind == HOUSE, kind == APT, kind == OFFICE, kind == RETAIL, kind == INDUSTRIAL, kind == CIVIC, kind == FARM, kind == CANOPY, area < 420],
                      [nf * 3.2 + 1, 3.0, 6.6, 12.5, 9.0, 6.0, 8.5, 9.0, 5.5, 4.5, 6.2], 7.0)
    h = np.where(measured, h, guess)
    # machine-read heights under-read houses; never draw a house flatter than a bungalow
    h = np.clip(h, np.where(np.isin(kind, (SHED, CANOPY)), 2.4, 4.2), 215)
    return g, h.astype(np.float32), nf, kind, area, measured


def floors(h, nf, kind):
    per = np.select([kind == INDUSTRIAL, kind == RETAIL, np.isin(kind, (OFFICE, CIVIC))], [9.0, 5.0, 3.9], 3.0)
    f = np.maximum(1, np.round((h - 0.6) / per))
    return np.where(nf > 0, nf, f).astype(np.uint8)
