"""Bake streaming map tiles.

Usage: python bake.py OVERTURE_DIR WORK_DIR OUT_DIR
WORK_DIR holds lots.parquet and bld.parquet, both written by score.py.

OUT_DIR/t/<x>_<y>.bin   1 km detail tiles (lots, buildings, roads, ground, trees)
OUT_DIR/o/<x>_<y>.bin   4 km overview tiles (large buildings, main roads, ground)
OUT_DIR/region.bin      every flagged lot in the region, for counts and the filter
"""
import sys, os, json, math, shutil, collections, multiprocessing as mp
import numpy as np, pyarrow.parquet as pq, shapely
from shapely import STRtree
from geo import *

OV, WORK, OUT = sys.argv[1:4]
CLIP = tuple(map(float, os.environ['CLIP'].split(','))) if os.environ.get('CLIP') else None
WORLD = shapely.box(0, -300, 153500, 53300)

GROUND = {'water': 1, 'grass': 2, 'forest': 3, 'farm': 4, 'pitch': 5, 'parking': 6, 'sand': 7, 'golf': 8,
          'plaza': 9, 'site': 10, 'yard': 11, 'wetland': 12, 'runway': 13}
ROAD = {'motorway': 1, 'trunk': 2, 'primary': 3, 'secondary': 4, 'tertiary': 5, 'residential': 6, 'unclassified': 6,
        'living_street': 6, 'unknown': 7, 'service': 7, 'pedestrian': 8, 'footway': 9, 'cycleway': 9, 'path': 9, 'rail': 10, 'metro': 11}


def log(*a): print(*a, flush=True)


def ground():
    G, K, SRC = [], [], []
    def add(g, k):
        ok = np.isin(shapely.get_type_id(g), (3, 6)) & (shapely.area(g) > 60)
        g = shapely.make_valid(shapely.simplify(g[ok], 0.7))
        G.append(g); K.append(np.full(len(g), k, np.uint8))
    lu, a = load(f'{OV}/land_use.parquet', ['subtype', 'class'])
    s, c = np.array(a['subtype'], object), np.array(a['class'], object)
    add(lu[np.isin(s, ('agriculture', 'horticulture')) & np.isin(c, ('farmland', 'orchard', 'plant_nursery', 'meadow', 'animal_keeping', 'vineyard'))], 4)
    add(lu[np.isin(s, ('golf',)) & np.isin(c, ('golf_course', 'rough'))], 2)
    add(lu[np.isin(s, ('park',)) | np.isin(c, ('cemetery', 'recreation_ground', 'nature_reserve', 'schoolyard', 'allotments', 'playground', 'garden'))], 2)
    l, b = load(f'{OV}/land.parquet', ['subtype', 'class'])
    ls, lc = np.array(b['subtype'], object), np.array(b['class'], object)
    add(l[np.isin(ls, ('forest',))], 3)
    add(l[np.isin(ls, ('grass', 'shrub'))], 2)
    add(l[np.isin(ls, ('sand',))], 7)
    add(l[np.isin(ls, ('wetland',))], 12)
    add(lu[np.isin(c, ('grass', 'fairway', 'green', 'tee', 'flowerbed'))], 8)
    add(lu[np.isin(c, ('pitch', 'track'))], 5)
    add(lu[np.isin(c, ('construction', 'brownfield', 'quarry', 'greenfield'))], 10)
    add(lu[np.isin(c, ('plaza', 'pedestrian'))], 9)
    i, d = load(f'{OV}/infra.parquet', ['subtype', 'class'])
    ic = np.array(d['class'], object)
    add(i[np.isin(ic, ('parking',))], 6)
    add(i[np.isin(ic, ('pier',))], 9)
    w, e = load(f'{OV}/water.parquet', ['subtype', 'class'])
    ws = np.array(e['subtype'], object)
    # bays, straits and "physical" shapes are label areas that overlap land; only real water surfaces count
    add(w[~np.isin(ws, ('physical', 'wastewater', 'spring'))], 1)
    sand = l[np.isin(ls, ('sand',))]
    runway = i[np.isin(ic, ('runway', 'taxiway', 'apron'))]
    add(runway, 13)
    cross = i[np.isin(ic, ('crossing',)) & (shapely.get_type_id(i) == 0)]
    trees = l[(ls == 'tree') & (shapely.get_type_id(l) == 0)]
    return np.concatenate(G), np.concatenate(K), shapely.get_coordinates(cross), shapely.get_coordinates(trees)


def roads():
    g, a = load(f'{OV}/segment.parquet', ['subtype', 'class', 'names', 'level_rules'])
    k = np.zeros(len(g), np.uint8); lev = np.zeros(len(g), np.int8)
    for i, (s, c, lr) in enumerate(zip(a['subtype'], a['class'], a['level_rules'])):
        if s == 'road': k[i] = ROAD.get(c, 0)
        elif s == 'rail': k[i] = 11 if c == 'subway' else 10
        if lr:
            v = [r['value'] or 0 for r in lr]
            full = all(not r['between'] for r in lr)
            lev[i] = (max(v) if max(v) > 0 else min(v)) if full else 0
    keep = (k > 0) & (shapely.get_type_id(g) == 1) & ~((lev < 0))
    return shapely.simplify(g[keep], 0.4), k[keep], lev[keep], [n for n, q in zip(primary(a['names']), keep) if q]


def rings(polys, box):
    """Clip polygons to a box and list (ring coordinate arrays, holes flag) per part."""
    out = []
    inside = shapely.contains_properly(box, polys)
    cut = polys.copy()
    cut[~inside] = shapely.intersection(polys[~inside], box)
    for j, c in enumerate(cut):
        for p in shapely.get_parts(c) if not c.is_empty else ():
            if p.geom_type != 'Polygon' or p.area < 12: continue
            out.append((j, [shapely.get_coordinates(r)[:-1] for r in (p.exterior, *p.interiors) if len(r.coords) > 3]))
    return out


def run_detail(n): return detail(n)
def run_over(n): return over(n)


def main():
    G, GK, CROSS, TREE = ground(); log('ground', len(G))
    R, RK, RL, RN = roads(); log('roads', len(R))
    lots = pq.read_table(f'{WORK}/lots.parquet'); bld = pq.read_table(f'{WORK}/bld.parquet')
    LG = shapely.from_wkb(lots['geometry'].to_numpy(zero_copy_only=False))
    BG = shapely.from_wkb(bld['geometry'].to_numpy(zero_copy_only=False))
    L = {c: lots[c].to_numpy(zero_copy_only=False) for c in lots.column_names if c != 'geometry'}
    B = {c: bld[c].to_numpy(zero_copy_only=False) for c in bld.column_names if c != 'geometry'}
    lp = shapely.get_coordinates(shapely.point_on_surface(LG))
    bp = shapely.get_coordinates(shapely.point_on_surface(BG))
    has = B['lot'] >= 0
    bp[has] = lp[B['lot'][has]]
    shutil.rmtree(f'{OUT}/t', True); shutil.rmtree(f'{OUT}/o', True)
    os.makedirs(f'{OUT}/t'); os.makedirs(f'{OUT}/o')

    gt, rt = STRtree(G), STRtree(R)
    def group(p, size):
        m = collections.defaultdict(list)
        for i, (x, y) in enumerate(np.floor(p / size).astype(int).tolist()): m[(x, y)].append(i)
        return m
    lt, bt, ct, tt = group(lp, TILE), group(bp, TILE), group(CROSS, TILE), group(TREE, TILE)
    lot_tile = np.zeros(len(LG), np.int32); lot_idx = np.zeros(len(LG), np.int32)
    tiles = sorted(set(lt) | set(bt))
    if CLIP: tiles = [t for t in tiles if CLIP[0] <= t[0]*TILE <= CLIP[2] and CLIP[1] <= t[1]*TILE <= CLIP[3]]
    tid = {t: i for i, t in enumerate(tiles)}
    pad = lambda n: n

    def geom_cols(size, q, x, y, kinds, simp, road_ok):
        ox, oy = x * size, y * size
        box = shapely.box(ox, oy, ox + size, oy + size)
        qz = lambda c: np.clip(np.round((c - (ox, oy)) * q), -32767, 32767).astype(np.int32)
        idx = np.sort(gt.query(box, 'intersects'))
        idx = idx[np.isin(GK[idx], kinds)]
        gs = G[idx]
        if simp: gs = shapely.make_valid(shapely.simplify(gs, simp))
        ak, arn, avn, axy = [], [], [], []
        for j, rr in rings(gs, box):
            if simp and shapely.Polygon(rr[0]).area < simp * 150: continue
            ak.append(GK[idx[j]]); arn.append(len(rr))
            for r in rr: avn.append(len(r)); axy.append(qz(r))
        idx = rt.query(box, 'intersects'); idx = idx[np.isin(RK[idx], road_ok)]
        rk, rn, rl, rxy, rs = [], [], [], [], []
        names = {}
        for i in idx:
            g = shapely.intersection(R[i], box)
            if simp: g = shapely.simplify(g, simp)
            for p in shapely.get_parts(g):
                if p.geom_type != 'LineString' or p.length < 2: continue
                c = qz(shapely.get_coordinates(p))
                for s in range(0, len(c) - 1, 254):
                    d = c[s:s + 255]
                    rk.append(RK[i]); rn.append(len(d)); rl.append(max(0, RL[i])); rxy.append(d)
                    rs.append(names.setdefault(RN[i], len(names)) if RN[i] else 65535)
        cat = lambda a: np.concatenate(a).ravel() if a else []
        return dict(ak=('u1', ak), ar=('u1', np.minimum(arn, 255)), an=('u2', avn), axy=('i2', cat(axy)),
                    rk=('u1', rk), rn=('u1', rn), rl=('u1', rl), rs=('u2', rs), rxy=('i2', cat(rxy))), list(names), qz

    for n, t in enumerate(tiles): li = lt.get(t, []); lot_tile[li] = n; lot_idx[li] = np.arange(len(li))
    global detail, over                     # forked workers see everything loaded above without copying it
    def detail(n):
        x, y = tiles[n]
        cols, names, qz = geom_cols(TILE, Q, x, y, range(1, 14), 0, (1, 2, 3, 4, 5, 6, 7, 8, 10, 11))
        li, bi = np.array(lt.get((x, y), []), int), np.array(bt.get((x, y), []), int)
        local = {int(j): k for k, j in enumerate(li)}
        def polys(gs):
            cn, cx = [], []
            for g in gs:
                c = shapely.get_coordinates(g.exterior)[:-1]
                if len(c) > 254: c = shapely.get_coordinates(shapely.simplify(g.exterior, 2.0))[:-1][:254]
                c = np.clip(qz(c), -32767, 32767)
                cn.append(len(c)); cx.append(c)
            return cn, (np.concatenate(cx).ravel() if cx else [])
        pn, pxy = polys(LG[li]); bn, bxy = polys(BG[bi])
        st = {}
        street = [st.setdefault(s, len(st)) for s in L['street'][li]]
        zs = {}
        zone = [zs.setdefault(z or '', len(zs)) for z in L['zone'][li]]
        cols.update(pn=('u1', pn), pxy=('i2', pxy), pid=('u4', L['pid'][li]), num=('u4', L['num'][li]), st=('u2', street),
                    zn=('u2', zone), muni=('u1', L['muni'][li]), own=('u1', L['own'][li]), use=('u1', L['use'][li]),
                    yr=('u2', L['year'][li]), land=('u4', L['land'][li]), impr=('u4', L['impr'][li]), pchg=('i1', L['chg'][li]),
                    lo=('u4', L['lo'][li]), hi=('u4', L['hi'][li]), vs=('u1', L['vsrc'][li]), sig=('u4', L['sig'][li]),
                    lens=('u1', L['lens'][li]), sc=('u1', L['score'][li]), un=('u2', np.minimum(L['units'][li], 65535)),
                    gfa=('u4', L['gfa'][li]), fp=('u4', L['fp'][li]), ar2=('u4', L['area'][li]), fsr=('u1', np.minimum(L['fsr'][li] * 10 + .5, 255)),
                    sto=('u1', L['sto'][li]), toa=('u1', L['toa'][li]),
                    bn=('u1', bn), bxy=('i2', bxy), bh=('u2', np.round(B['h'][bi] * 10)), bk=('u1', B['kind'][bi]),
                    bl=('u2', [local.get(int(j), 65535) for j in B['lot'][bi]]), bf=('u1', B['floors'][bi]),
                    txy=('i2', qz(TREE[tt.get((x, y), [])].reshape(-1, 2)).ravel()), cxy=('i2', qz(CROSS[ct.get((x, y), [])].reshape(-1, 2)).ravel()))
        d = pack(cols, {'x': x, 'y': y, 'id': n, 'streets': list(st), 'zones': list(zs), 'roads': names})
        open(f'{OUT}/t/{x}_{y}.bin', 'wb').write(d); return len(d)
    with mp.get_context('fork').Pool(4) as pool: sizes = pool.map(run_detail, range(len(tiles)), chunksize=12)
    log('detail tiles', len(tiles), f'{sum(sizes)/1e6:.1f} MB', 'largest', max(sizes))

    big = np.flatnonzero((B['h'] >= 13) | (shapely.area(BG) >= 900))
    bo = group(bp[big], TILE1)
    x0, y0, x1, y1 = (0, 0, 37, 12) if not CLIP else (int(CLIP[0]//TILE1)-3, int(CLIP[1]//TILE1)-3, int(CLIP[2]//TILE1)+3, int(CLIP[3]//TILE1)+3)
    cells = [(x, y) for x in range(x0, x1 + 1) for y in range(max(-1, y0), y1 + 1)]
    def over(n):
        x, y = cells[n]
        cols, names, qz = geom_cols(TILE1, Q1, x, y, (1, 2, 3, 4, 8, 7), 4.0, (1, 2, 3, 4, 5, 10, 11))
        bi = big[bo.get((x, y), [])] if (x, y) in bo else np.array([], int)
        bn, bx = [], []
        for g in shapely.simplify(BG[bi], 1.5):
            c = np.clip(qz(shapely.get_coordinates(g.exterior)[:-1]), -32767, 32767)[:254]
            bn.append(len(c)); bx.append(c)
        cols.update(bn=('u1', bn), bxy=('i2', np.concatenate(bx).ravel() if bx else []), bh=('u2', np.round(B['h'][bi] * 10)),
                    bk=('u1', B['kind'][bi]), blens=('u1', np.where(B['lot'][bi] >= 0, L['lens'][np.maximum(B['lot'][bi], 0)], 0)),
                    bhi=('u4', np.where(B['lot'][bi] >= 0, L['hi'][np.maximum(B['lot'][bi], 0)], 0)))
        d = pack(cols, {'x': x, 'y': y})
        open(f'{OUT}/o/{x}_{y}.bin', 'wb').write(d); return len(d)
    with mp.get_context('fork').Pool(4) as pool: tot1 = sum(pool.map(run_over, range(len(cells)), chunksize=4))
    ov = [f'{x}_{y}' for x, y in cells]
    log('overview tiles', len(ov), f'{tot1/1e6:.1f} MB')

    f = np.flatnonzero((L['lens'] > 0) & np.isin(np.arange(len(LG)), np.concatenate([lt[t] for t in tiles if t in lt])))
    f = f[np.argsort(-L['score'][f].astype(int), kind='stable')]
    reg = dict(pid=('u4', L['pid'][f]), x=('u2', np.clip(lp[f, 0] / 2.5, 0, 65535)), y=('u2', np.clip(lp[f, 1] / 2.5, 0, 65535)), lens=('u1', L['lens'][f]),
               sig=('u4', L['sig'][f]), sc=('u1', L['score'][f]), lo=('u4', L['lo'][f]), hi=('u4', L['hi'][f]), tile=('u2', lot_tile[f]), idx=('u2', lot_idx[f]),
               muni=('u1', L['muni'][f]), use=('u1', L['use'][f]), vs=('u1', L['vsrc'][f]), area=('u4', L['area'][f]))
    meta = json.load(open(f'{WORK}/meta.json'))
    meta.update(tiles=[f'{a}_{b}' for a, b in tiles], overview=ov, lots=int(len(LG)), buildings=int(len(BG)))

    # owner index for publicly owned lots, PID index, street search
    shutil.rmtree(f'{OUT}/s', True); os.makedirs(f'{OUT}/s')
    inb = np.flatnonzero(np.isin(np.arange(len(LG)), np.concatenate([lt[t] for t in tiles if t in lt])))
    pid = L['pid'][inb]; o = np.argsort(pid); inb = inb[o]; pid = pid[o]
    for b in np.unique(pid // 1000000):
        s = inb[pid // 1000000 == b]
        open(f'{OUT}/s/p{b}.bin', 'wb').write(pack(dict(pid=('u4', L['pid'][s]), tile=('u2', lot_tile[s]), idx=('u2', lot_idx[s])), {}))
    shards = collections.defaultdict(lambda: collections.defaultdict(list))
    for i in inb:
        s = L['street'][i]
        if s and L['num'][i]: shards[''.join(ch for ch in s.lower() if ch.isalnum())[:2]][(s, int(L['muni'][i]))].append(i)
    for k, v in shards.items():
        keys = sorted(v); sizes = [len(v[q]) for q in keys]
        ii = np.concatenate([np.array(sorted(v[q], key=lambda j: L['num'][j])) for q in keys])
        open(f'{OUT}/s/a{k}.bin', 'wb').write(pack(dict(n=('u4', sizes), num=('u4', L['num'][ii]), tile=('u2', lot_tile[ii]), idx=('u2', lot_idx[ii])), {'streets': [list(q) for q in keys]}))
    pub = inb[np.isin(L['own'][inb], meta['publicOwners'])]
    open(f'{OUT}/public.bin', 'wb').write(pack(dict(own=('u1', L['own'][pub]), muni=('u1', L['muni'][pub]), x=('u2', np.clip(lp[pub, 0] / 2.5, 0, 65535)),
         y=('u2', np.clip(lp[pub, 1] / 2.5, 0, 65535)), tile=('u2', lot_tile[pub]), idx=('u2', lot_idx[pub]), area=('u4', L['area'][pub])), {}))
    log('search shards', len(shards), 'public lots', len(pub))
    meta['shards'] = [f[:-4] for f in sorted(os.listdir(f'{OUT}/s'))]
    d = pack(reg, meta); open(f'{OUT}/region.bin', 'wb').write(d)
    log('region', len(f), f'{len(d)/1e6:.2f} MB')


main()
