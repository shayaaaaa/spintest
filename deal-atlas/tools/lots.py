"""Build one record per real site: join lot lines, buildings, addresses, zoning, land use and transit areas.

Usage: python lots.py OVERTURE_DIR RAW_DIR WORK_DIR
Writes WORK_DIR/lots0.parquet and WORK_DIR/bld.parquet.
"""
import sys, re, json, collections
import numpy as np, pandas as pd, pyarrow as pa, pyarrow.parquet as pq, shapely
from shapely import STRtree
from geo import *
import buildings as bb

OV, RAW, WORK = sys.argv[1:4]
def log(*a): print(*a, flush=True)

MUNI = {'Vancouver, City of': 'Vancouver', 'Surrey, City of': 'Surrey', 'Burnaby, City of': 'Burnaby', 'Richmond, City of': 'Richmond', 'Coquitlam, City of': 'Coquitlam',
        'Langley, The Corporation of the Township of': 'Langley Township', 'Abbotsford, City of': 'Abbotsford', 'Chilliwack, City of': 'Chilliwack', 'Delta, City of': 'Delta',
        'North Vancouver, The Corporation of the District of': 'North Vancouver District', 'Maple Ridge, City of': 'Maple Ridge', 'New Westminster, The Corporation of the City of': 'New Westminster',
        'North Vancouver, The Corporation of the City of': 'North Vancouver City', 'Port Coquitlam, The Corporation of the City of': 'Port Coquitlam', 'Rural': 'Rural area',
        'West Vancouver, The Corporation of the District of': 'West Vancouver', 'Mission, City of': 'Mission', 'Port Moody, City of': 'Port Moody', 'Langley, City of': 'Langley City',
        'White Rock, The Corporation of the City of': 'White Rock', 'Pitt Meadows, City of': 'Pitt Meadows', 'Hope, District of': 'Hope', 'Kent, The Corporation of the District of': 'Kent',
        'Harrison Hot Springs, Village of': 'Harrison Hot Springs', 'Anmore, Village of': 'Anmore', 'Lions Bay, Village of': 'Lions Bay', 'Belcarra, Village of': 'Belcarra', 'Bowen Island, Municipality': 'Bowen Island'}
NAMES = ['Other'] + list(MUNI.values())
OWN = {'Local Government': 1, 'Crown Provincial': 2, 'Untitled Provincial': 2, 'Federal': 3, 'Crown Agency': 4, 'First Nations': 5, 'Mixed Ownership': 6}
# use codes: 1 house lot, 2 commercial, 3 industrial, 4 civic, 5 farm, 6 park, utility or water, 7 apartments, townhouses and mixed use


def esri(name):
    """Esri JSON rings -> shapely polygons in scene metres."""
    G, A = [], []
    for f in json.load(open(f'{RAW}/{name}.json')):
        r = (f.get('geometry') or {}).get('rings')
        if not r: continue
        r = [np.asarray(q, float)[:, :2] - (E0, N0) for q in r if len(q) > 3]
        if not r: continue
        p = shapely.make_valid(shapely.polygons([shapely.linearrings(q) for q in r]))
        g = p[0]
        if len(p) > 1:            # Esri rings: clockwise is an outline, counter-clockwise is a hole
            hole = np.array([((q[:-1, 0] * q[1:, 1]) - (q[1:, 0] * q[:-1, 1])).sum() > 0 for q in r])
            g = shapely.union_all(p[~hole]) if (~hole).any() else shapely.union_all(p)
            if hole.any() and (~hole).any(): g = shapely.difference(g, shapely.union_all(p[hole]))
        G.append(g if shapely.is_valid(g) else shapely.make_valid(g)); A.append(f['attributes'])
    return np.array(G, object), pd.DataFrame(A)


def locate(polys, pts, pick='small'):
    """Index of the polygon holding each point (-1 if none); the smallest wins where they overlap."""
    q, p = STRtree(polys).query(pts, 'within')
    a = shapely.area(polys)[p]; o = np.argsort(-a if pick == 'small' else a, kind='stable')
    out = np.full(len(pts), -1, int); out[q[o]] = p[o]
    return out


def strata_year(plan):
    """Registration year implied by the plan series. Checked against year built on the Vancouver roll."""
    m = re.match(r'(NWS|VAS|LMS|BCS|EPS)(\d+)', plan or '')
    if not m: return 0
    s, n = m[1], int(m[2])
    xy = {'VAS': ([0, 300, 700, 1000, 1400, 1700, 2100, 2850], [1970, 1977, 1980, 1981, 1983, 1986, 1988, 1990]),
          'NWS': ([0, 300, 900, 1400, 1800, 2200, 2600, 3450], [1968, 1975, 1979, 1981, 1983, 1986, 1988, 1990]),
          'LMS': ([0, 600, 1200, 2400, 3600, 4700], [1990, 1993, 1994.5, 1997, 1999.5, 2002]),
          'BCS': ([0, 600, 1500, 2700, 4400], [2002, 2004, 2006, 2008.5, 2011.5]),
          'EPS': ([0, 2200, 4500, 7500, 9000, 11500], [2010.5, 2014.5, 2018, 2021.5, 2023, 2026])}[s]
    return int(round(np.interp(n, *xy)))


def parcels():
    t = pq.read_table(f'{WORK}/pmbc.parquet').to_pandas()
    t = t[~t.parcel_class.isin(['Road', 'Interest', 'Common Ownership', 'Air Space', 'Return To Crown', 'Park'])]
    bs = t.parcel_class == 'Building Strata'
    units = t[bs].groupby('plan_number').size()
    first = t[bs].sort_values('pid_number').drop_duplicates('plan_number')
    plans = t[bs & t.pid_number.notna()].groupby('plan_number').pid_number.apply(lambda s: s.astype('int64').to_numpy())
    t = pd.concat([t[~bs], first], ignore_index=True)
    t['units'] = np.where(t.parcel_class == 'Building Strata', t.plan_number.map(units).fillna(0), 0).astype(int)
    g = shapely.from_wkb(t.geometry.values)
    multi = shapely.get_type_id(g) == 6
    g[multi] = [max(x.geoms, key=lambda p: p.area) for x in g[multi]]
    a = shapely.area(g); b = shapely.bounds(g); c = shapely.get_coordinates(shapely.centroid(g))
    ok = (a > 60) & (a < 3e6) & (np.maximum(b[:, 2]-b[:, 0], b[:, 3]-b[:, 1]) < 2400) & (c[:, 0] > 0) & (c[:, 0] < 153000) & (c[:, 1] > -300) & (c[:, 1] < 53300) & (shapely.get_type_id(g) == 3)
    ok &= ~((t.parcel_class == 'Primary') & (a > 2e5)).to_numpy()
    t, g, a = t[ok].reset_index(drop=True), g[ok], a[ok]
    # stacked titles (air space over air space): keep the record with the most homes, then the largest
    pt = shapely.point_on_surface(g); q, p = STRtree(g).query(pt, 'within'); d = q != p; q, p = q[d], p[d]
    share = shapely.area(shapely.intersection(g[q], g[p])) / np.minimum(a[q], a[p])
    s = share > .6; q, p = q[s], p[s]
    u = t.units.to_numpy().copy(); rank = np.lexsort((-np.arange(len(t)), a, u)); pos = np.empty(len(t), int); pos[rank] = np.arange(len(t))
    lose = np.where(pos[q] < pos[p], q, p); win = np.where(pos[q] < pos[p], p, q)
    pairs = {(int(x), int(y)) for x, y in zip(lose, win)}
    drop = np.zeros(len(t), bool)
    for x, y in sorted(pairs, key=lambda e: -pos[e[1]]):
        if drop[x]: continue
        drop[x] = True
        if not drop[y] and a[x] > .5 * a[y]: u[y] += u[x]
    t['units'] = u; t = t[~drop].reset_index(drop=True); g = g[~drop]
    log('sites', len(t), 'stacked titles folded in', int(drop.sum()))
    return t, shapely.simplify(g, 0.12), plans


def main():
    t, LG, plans = parcels(); n = len(t); LA = shapely.area(LG)
    PT = shapely.point_on_surface(LG); tree = STRtree(LG)
    pid = t.pid_number.fillna(0).astype('int64').to_numpy()
    muni = t.municipality.map(MUNI).map({m: i for i, m in enumerate(NAMES)}).fillna(0).astype(int).to_numpy()
    own = t.owner_type.map(OWN).fillna(0).astype(int).to_numpy()
    D = dict(pid=pid, muni=muni, own=own, units=t.units.to_numpy(), plan=t.plan_number.fillna('').to_numpy(object), pclass=t.parcel_class.to_numpy(object),
             syear=np.array([strata_year(p) if c == 'Building Strata' else 0 for p, c in zip(t.plan_number, t.parcel_class)]), pyear=t.parcel_start_date.astype('datetime64[s]').dt.year.fillna(0).astype(int).to_numpy())

    # addresses
    A = pq.read_table(f'{OV}/address.parquet', columns=['geometry', 'number', 'street', 'unit'])
    ap = project(shapely.from_wkb(A['geometry'].to_numpy(zero_copy_only=False)))
    ad = pd.DataFrame(dict(num=A['number'].to_pandas(), street=A['street'].to_pandas(), unit=A['unit'].to_pandas()))
    ad['num'] = pd.to_numeric(ad.num.str.extract(r'(\d+)')[0], errors='coerce').fillna(0).astype(int)
    num, street, asrc, ad['lot'] = match_addresses(tree, ap, ad, n); ad = ad[ad.lot >= 0]
    au = ad[ad.unit.notna() & (ad.unit != '')].groupby('lot').unit.nunique(); aun = np.zeros(n, int); aun[au.index] = au.values
    D['aunits'] = aun; log('with address', int((num > 0).sum()))

    # Vancouver tax roll
    v = pd.read_csv(f'{RAW}/van_tax.csv', dtype=str); nm = lambda c: pd.to_numeric(v[c], errors='coerce').fillna(0)
    v['p'] = pd.to_numeric(v.pid.str.replace('-', ''), errors='coerce').fillna(0).astype('int64')
    for c in ('current_land_value', 'current_improvement_value', 'previous_land_value', 'previous_improvement_value', 'year_built', 'big_improvement_year'): v[c] = nm(c)
    v = v[v.p > 0]
    lot_of = {int(p): i for i, p in enumerate(pid) if p}
    at = {pl: i for i, (pl, c) in enumerate(zip(D['plan'], D['pclass'])) if c == 'Building Strata'}
    for pl, ps in plans.items():
        if pl in at:
            for p in ps: lot_of[int(p)] = at[pl]
    v['lot'] = v.p.map(lot_of); v = v[v.lot.notna()]; v['lot'] = v.lot.astype(int)
    s = v.groupby('lot').agg(land=('current_land_value', 'sum'), impr=('current_improvement_value', 'sum'), pl=('previous_land_value', 'sum'), pi=('previous_improvement_value', 'sum'),
                            yb=('year_built', 'median'), big=('big_improvement_year', 'median'), zone=('zoning_district', 'first'), zc=('zoning_classification', 'first'),
                            num=('to_civic_number', 'first'), street=('street_name', 'first'), c=('p', 'size'))
    for c, src in (('land', 'land'), ('impr', 'impr'), ('pland', 'pl'), ('pimpr', 'pi'), ('yb', 'yb'), ('big', 'big'), ('rolln', 'c')):
        x = np.zeros(n); x[s.index] = s[src].fillna(0); D[c] = x
    zone = np.full(n, '', object); zone[s.index] = s.zone.fillna(''); zc = np.full(n, '', object); zc[s.index] = s.zc.fillna('')
    rn = pd.to_numeric(s.num, errors='coerce').fillna(0).astype(int); k = s.index[(rn > 0) & s.street.notna()]; num[k] = rn[k]; street[k] = s.street[k]; asrc[k] = 1      # the roll is the better source
    log('Vancouver roll matched', len(s), 'sites,', len(v), 'records')

    # point lookups: zoning, plans, land use, farmland reserve, First Nations reserves
    MEMO = {}
    def look(name, col):
        if name not in MEMO: g, a = esri(name); MEMO[name] = (locate(g, PT), a)
        i, a = MEMO[name]; x = np.full(n, '', object); ok = i >= 0; x[ok] = a[col].fillna('').astype(str).to_numpy(object)[i[ok]]; log(name, int(ok.sum())); return x
    sz = look('surrey_zoning', 'ZONING_TEXT'); bz = look('burnaby_zoning', 'ZONECODE'); M = {m: i for i, m in enumerate(NAMES)}
    zone = np.where(muni == M['Surrey'], sz, np.where(muni == M['Burnaby'], bz, zone)); zone = np.array([z.strip() for z in zone], object)
    so = look('surrey_ocp', 'LAND_USE'); bo = look('burnaby_ocp', 'LUDESC1'); D['ocp'] = np.where(muni == M['Surrey'], so, np.where(muni == M['Burnaby'], bo, ''))
    D['lu'] = look('mv_landuse', 'LU_Code'); D['ili'] = look('mv_industrial', 'Developed_Status'); D['ilc'] = look('mv_industrial', 'Land_Use_Classification')
    D['reserve'] = look('mv_reserves', 'ENGLISH_NAME')
    al = [shapely.make_valid(shapely.geometry.shape(f['geometry'])) for f in json.load(open(f'{RAW}/alr.json'))['features'] if f['geometry']]
    al = shapely.transform(np.array(al, object), lambda c: c[:, :2] - (E0, N0)); D['alr'] = locate(al, PT) >= 0; log('ALR', int(D['alr'].sum()))
    lu, la = load(f'{OV}/land_use.parquet', ['subtype', 'class']); ok = np.isin(shapely.get_type_id(lu), (3, 6)); lu = lu[ok]; lc = np.array([f'{a}/{b}' for a, b in zip(la['subtype'], la['class'])], object)[ok]
    i = locate(shapely.make_valid(lu), PT); D['osm'] = np.where(i >= 0, lc[i], '')
    w, wa = load(f'{OV}/water.parquet', ['subtype']); ok = np.isin(shapely.get_type_id(w), (3, 6)) & ~np.isin(np.array(wa['subtype'], object), ('physical', 'wastewater', 'spring')); D['wet'] = locate(shapely.make_valid(w[ok]), PT) >= 0
    f, fa = load(f'{OV}/infra.parquet', ['class']); pk = shapely.make_valid(f[(np.array(fa['class'], object) == 'parking') & np.isin(shapely.get_type_id(f), (3, 6))])
    q, p = tree.query(pk, 'intersects'); x = np.zeros(n); np.add.at(x, p, shapely.area(shapely.intersection(pk[q], LG[p]))); D['park'] = np.minimum(x / LA, 1)

    # buildings: every outline belongs to the lot it covers most; lot coverage uses the true overlap
    g, h, nf, kind, area, meas = bb.prepare(OV); log('buildings', len(g))
    bt, lt = tree.query(g, 'intersects'); ov = shapely.area(shapely.intersection(g[bt], LG[lt]))
    o = np.argsort(ov, kind='stable'); lot = np.full(len(g), -1, int); lot[bt[o]] = lt[o]
    fl = bb.floors(h, nf, kind)
    solid = kind != bb.CANOPY
    fp = np.zeros(n); np.add.at(fp, lt, ov * solid[bt]); gfa = np.zeros(n); np.add.at(gfa, lt, ov * (solid & (kind != bb.SHED))[bt] * fl[bt])
    sh = ov > 25; main_ = np.zeros(n); np.maximum.at(main_, lt[sh], ov[sh]); top = np.zeros(n); np.maximum.at(top, lt[sh], h[bt[sh]])
    D.update(fp=np.minimum(fp, LA), gfa=gfa, main=main_, top=top)
    w = np.zeros((n, 10)); np.add.at(w, (lt, kind[bt]), ov * (kind != bb.SHED)[bt]); w[:, 0] *= .2; dom = np.where(w.sum(1) > 0, w.argmax(1), 0)

    # settle the use of each lot
    use = np.full(n, 0)
    lu2 = D['lu']; osm = D['osm']
    st = np.array([s.split('/')[0] for s in osm], object); oc = np.array([(s.split('/') + [''])[1] for s in osm], object)
    strata = D['pclass'] == 'Building Strata'
    def put(mask, v): m = mask & (use == 0); use[m] = v
    put(D['wet'] & (D['fp'] < 30), 6)
    put(np.isin(st, ['park', 'recreation', 'golf', 'protected', 'cemetery', 'pedestrian']) | np.isin(lu2, ['R100', 'R200', 'S420', 'W400', 'S500']), 6)
    put(strata & np.isin(dom, [bb.INDUSTRIAL]), 3)
    put(strata & np.isin(dom, [bb.OFFICE, bb.RETAIL]) & np.isin(lu2, ['S200', 'S202', 'S300', '']) & (D['units'] < 40), 2)
    put(strata, 7)
    put(np.isin(st, ['education', 'religious', 'medical', 'military']) | np.isin(oc, ['cemetery', 'school', 'college', 'university', 'hospital']) | np.isin(lu2, ['S400', 'S450', 'S460', 'T400', 'T200', 'T100']), 4)
    van, z0 = muni == M['Vancouver'], np.array([re.match(r'[A-Z]*', z)[0] for z in zone], object)
    put(van & (zc == 'Industrial'), 3); put(van & (zc == 'Commercial'), 2); put(van & np.isin(z0, ['RM', 'FM']) & (gfa > 450), 7)
    sur = muni == M['Surrey']
    put(sur & np.array([bool(re.match(r'(IL|IH|IB|IA|I4|IP)', z)) for z in zone]), 3); put(sur & np.array([bool(re.match(r'(C\d|CHI|CG|CTA|CPR|CPM)', z)) for z in zone]), 2)
    put(sur & np.array([bool(re.match(r'(MR|RM\d|RMS)', z)) for z in zone]), 7); put(sur & np.array([bool(re.match(r'A\d', z)) for z in zone]), 5)
    bur = muni == M['Burnaby']; put(bur & np.array([bool(re.match(r'(I1|E1|M\d)', z)) for z in zone]), 3); put(bur & np.array([bool(re.match(r'C\d', z)) for z in zone]), 2); put(bur & (zone == 'A1'), 5)
    put((D['ili'] != '') & np.isin(lu2, ['S300', 'S600', 'M300', 'T300', 'U100', '']), 3)
    put(np.isin(lu2, ['A500']) | (D['alr'] & (LA > 6000)), 5); put(np.isin(lu2, ['S300', 'S600', 'M300']), 3); put(np.isin(lu2, ['S200', 'S202', 'S204', 'T300']), 2)
    put(np.isin(lu2, ['S130', 'S131', 'S135', 'S230', 'S235', 'S410']) & (gfa > 450), 7); put(np.isin(lu2, ['S110', 'S120', 'S100']), 1)
    put(np.isin(st, ['industrial', 'resource_extraction', 'landfill', 'works']) | (oc == 'industrial'), 3); put(np.isin(oc, ['commercial', 'retail']), 2)
    put(np.isin(dom, [bb.APT]), 7); put(dom == bb.INDUSTRIAL, 3); put(np.isin(dom, [bb.OFFICE, bb.RETAIL]), 2); put(dom == bb.CIVIC, 4); put(dom == bb.FARM, 5)
    put((aun >= 4) & (gfa > 450), 7); put((D['fp'] > 900) & (LA > 1800), 2); put(D['lu'] == 'U100', 8); put(D['alr'], 5); put(np.ones(n, bool), 1)
    use[(use == 8)] = 1; use[(use == 1) & (D['pclass'] == 'Bare Land Strata') & (gfa > 600)] = 7
    use[own == 5] = np.where(use[own == 5] == 6, 1, use[own == 5])

    # name the kind of building where the map did not; lot use is the best clue
    u = np.where(lot >= 0, use[np.maximum(lot, 0)], 0); un = kind == 0
    kind = np.where(un & (u == 7) & (area > 120), bb.APT, kind); un = kind == 0
    kind = np.select([~un, u == 3, u == 4, (u == 5) & (area > 260), (u == 2) & (h > 9), u == 2, (area < 420) | (u == 1)], [kind, bb.INDUSTRIAL, bb.CIVIC, bb.FARM, bb.OFFICE, bb.RETAIL, bb.HOUSE], np.where(h > 11, bb.APT, bb.OFFICE)).astype(np.uint8)
    fl = bb.floors(h, nf, kind)
    gfa = np.zeros(n); np.add.at(gfa, lt, ov * (np.isin(kind, (bb.SHED, bb.CANOPY), invert=True))[bt] * fl[bt]); D['gfa'] = gfa
    mx = np.zeros(n, int); np.maximum.at(mx, lt[sh], fl[bt[sh]]); D['fl'] = mx

    # transit-oriented areas: distance from the gazetted station point to the nearest part of the lot
    S = json.load(open(f'{WORK}/stations.json')); far = np.zeros(n, int); stn = np.full(n, -1)
    RAIL = {'Burnaby', 'Coquitlam', 'Langley City', 'Langley Township', 'New Westminster', 'Port Moody', 'Richmond', 'Surrey', 'Vancouver'}
    BUS = {'Delta', 'Langley City', 'Maple Ridge', 'North Vancouver City', 'North Vancouver District', 'Pitt Meadows', 'Port Coquitlam', 'Surrey', 'Vancouver'}
    BUS2 = {'Abbotsford', 'Chilliwack', 'Mission'}; rank = [0, 7, 5.5, 3, 5, 2.9, 4, 2]
    for j, s in enumerate(S['stations']):
        rail = s['rail']; i = tree.query(shapely.Point(s['x'], s['y']), 'dwithin', 800 if rail else 400)
        i = i[(muni[i] == M['Vancouver']) == s['van']] if s['van'] else i[muni[i] != M['Vancouver']]
        d = shapely.distance(LG[i], shapely.Point(s['x'], s['y'])); nm2 = np.array(NAMES, object)[muni[i]]
        code = np.where(d <= 200, 1, np.where(d <= 400, 2, 3)) if rail else np.where(np.isin(nm2, list(BUS2)), np.where(d <= 200, 6, 7), np.where(d <= 200, 4, 5))
        code = np.where(np.isin(nm2, list(RAIL if rail else BUS | BUS2)), code, 0)
        better = np.array([rank[a] > rank[b] for a, b in zip(code, far[i])], bool); far[i[better]] = code[better]; stn[i[better]] = j
    far[np.isin(pid, S['exempt'])] = 0
    D['toa'] = far; D['stn'] = stn; log('in transit-oriented areas', int((far > 0).sum()))

    # nearest named road for lots with no civic number
    sg, sa = load(f'{OV}/segment.parquet', ['subtype', 'names']); nmn = np.array(primary(sa['names']), object); ok = np.array([bool(x) for x in nmn]) & (np.array(sa['subtype'], object) == 'road')
    need = np.flatnonzero(num == 0); i, j = STRtree(sg[ok]).query_nearest(LG[need], max_distance=80, all_matches=False); street[need[i]] = nmn[ok][j]
    D.update(asrc=asrc, num=num, street=np.array([tidy(s) for s in street], object), zone=zone, use=use, area=LA, perim=shapely.length(LG))
    bl = np.where(lot >= 0, lot, -1)
    pq.write_table(pa.table(dict(geometry=shapely.to_wkb(LG), **{k: pa.array(list(v) if v.dtype == object else v) for k, v in D.items()})), f'{WORK}/lots0.parquet')
    pq.write_table(pa.table(dict(geometry=shapely.to_wkb(g), h=h, kind=kind, floors=fl, lot=bl.astype(np.int32), measured=meas)), f'{WORK}/bld.parquet')
    json.dump(NAMES, open(f'{WORK}/munis.json', 'w')); log('use', dict(collections.Counter(use.tolist())), 'addressed', int((num > 0).sum()))


def match_addresses(tree, pts, ad, n):
    """Pair each civic address with its lot. Published points often sit on the street in front of the
    lot, so pairs are settled nearest first and every address and lot is used once."""
    key = ad.groupby(['street', 'num'], dropna=False).ngroup().to_numpy(); xy = shapely.get_coordinates(pts)
    c = np.bincount(key).astype(float); cx, cy = np.bincount(key, xy[:, 0]) / c, np.bincount(key, xy[:, 1]) / c
    near = np.hypot(xy[:, 0] - cx[key], xy[:, 1] - cy[key]); rep = np.full(len(c), -1); o = np.argsort(-near, kind='stable'); rep[key[o]] = o      # most central point of each address
    good = (ad.num.to_numpy()[rep] > 0); rep = rep[good]; weight = c[good]
    q, l = tree.query(pts[rep], 'dwithin', 18); d = shapely.distance(tree.geometries[l], pts[rep][q])
    num, street, own = np.zeros(n, int), np.full(n, '', object), np.full(len(rep), -1); taken = np.zeros(n, bool)
    o = np.lexsort((-weight[q], np.round(d)))
    nn, ss = ad.num.to_numpy()[rep], ad.street.fillna('').to_numpy(object)[rep]
    for i in o:
        a, b = q[i], l[i]
        if own[a] >= 0 or taken[b]: continue
        own[a] = b; taken[b] = True; num[b] = nn[a]; street[b] = ss[a]
    src = np.zeros(n, int); src[own[own >= 0]] = 3; z = shapely.distance(tree.geometries[np.maximum(own, 0)], pts[rep]); src[own[(own >= 0) & (z == 0)]] = 2
    # a number that disagrees with every neighbour on its street (odd among evens) is a misplaced point: leave it blank
    i, j = tree.query(tree.geometries, 'dwithin', .3); k = (i != j) & (num[i] > 0) & (num[j] > 0) & (street[i] == street[j]); i, j = i[k], j[k]
    nb = np.bincount(i, minlength=n); odd = np.bincount(i, (num[i] % 2 != num[j] % 2), minlength=n); bad = (src == 3) & (nb >= 2) & (odd == nb); num[bad] = 0; src[bad] = 0
    lot = np.full(len(c), -1); k = np.flatnonzero(good); lot[k] = own
    inside = np.full(len(pts), -1); i, j = tree.query(pts, 'within'); inside[i] = j
    log('addresses matched', int((num > 0).sum()), 'dropped as misplaced', int(bad.sum())); return num, street, src, np.where(inside >= 0, inside, lot[key])


SHORT = {'STREET': 'St', 'ST': 'St', 'AVENUE': 'Ave', 'AV': 'Ave', 'AVE': 'Ave', 'ROAD': 'Rd', 'RD': 'Rd', 'DRIVE': 'Dr', 'DR': 'Dr', 'CRESCENT': 'Cres', 'CRES': 'Cres', 'CR': 'Cres', 'PLACE': 'Pl', 'PL': 'Pl', 'COURT': 'Crt', 'CRT': 'Crt', 'CT': 'Crt',
         'BOULEVARD': 'Blvd', 'BLVD': 'Blvd', 'HIGHWAY': 'Hwy', 'HWY': 'Hwy', 'LANE': 'Lane', 'WAY': 'Way', 'PARKWAY': 'Pkwy', 'PKWY': 'Pkwy', 'TERRACE': 'Terr', 'TERR': 'Terr', 'EAST': 'E', 'WEST': 'W', 'NORTH': 'N', 'SOUTH': 'S'}
def tidy(s):
    if not s: return ''
    w = s.split(); out = []
    for i, x in enumerate(w):
        u = x.upper().rstrip('.')
        last = i >= len(w) - 2 and i > 0
        if u in SHORT and (last or u in ('EAST', 'WEST')) and not (i == 0): out.append(SHORT[u])
        elif u in ('E', 'W', 'N', 'S', 'SE', 'SW', 'NE', 'NW'): out.append(u)
        elif re.match(r'^\d+(ST|ND|RD|TH)?[A-Z]?$', u): out.append(u.lower() if not u[-1:].isalpha() or u[-2:] in ('ST', 'ND', 'RD', 'TH') else u)
        else: out.append(x if (x != x.upper() and x != x.lower()) else '-'.join(p[:1].upper() + p[1:].lower() for p in x.split('-')))
    return ' '.join(out)


if __name__ == '__main__': main()
