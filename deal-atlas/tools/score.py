"""Turn the joined records into signals, value ranges and a ranking.

Usage: python score.py RAW_DIR WORK_DIR OUT_DIR
Every signal is a published or measured fact about the property. None of them says an owner wants to sell.
"""
import sys, re, json, collections, datetime
import numpy as np, pandas as pd, pyarrow as pa, pyarrow.parquet as pq, shapely
from shapely import STRtree
from geo import *

RAW, WORK, OUT = sys.argv[1:4]
NAMES = json.load(open(f'{WORK}/munis.json')); M = {m: i for i, m in enumerate(NAMES)}
def log(*a): print(*a, flush=True)

# BC Assessment, 2026 roll (market value at 1 July 2025): typical detached house and typical strata home, $
HOUSE = {'Vancouver': 2092000, 'Burnaby': 1959000, 'Richmond': 1745000, 'Surrey': 1464000, 'Delta': 1353000, 'Langley Township': 1406000, 'Langley City': 1207000, 'Coquitlam': 1649000,
         'Port Coquitlam': 1358000, 'Port Moody': 1778000, 'New Westminster': 1560000, 'North Vancouver City': 1937000, 'West Vancouver': 2910000, 'Maple Ridge': 1183000, 'Mission': 993000,
         'Abbotsford': 1082000, 'Chilliwack': 902000, 'Hope': 628000, 'Kent': 778000, 'Harrison Hot Springs': 882000}
STRATA = {'Langley Township': 737000, 'Langley City': 521000, 'Maple Ridge': 635000, 'Abbotsford': 470000, 'North Vancouver City': 820000, 'West Vancouver': 1354000, 'North Vancouver District': 928000}
NEAR = {'North Vancouver District': 'North Vancouver City', 'White Rock': 'Surrey', 'Pitt Meadows': 'Maple Ridge', 'Anmore': 'Port Moody', 'Belcarra': 'Port Moody', 'Lions Bay': 'North Vancouver City', 'Bowen Island': 'North Vancouver City', 'Rural area': 'Kent', 'Other': 'Kent'}
# average industrial land sale, 2024, $ per acre (FVRD Regional Commercial Real Estate Market Overview, Sept 2025)
IND = {'Burnaby': 9.0e6, 'Abbotsford': 3.38e6, 'Chilliwack': 3.38e6, 'Mission': 3.38e6, 'Hope': 3.38e6, 'Kent': 3.38e6}

BIT = {k: 1 << i for i, k in enumerate('tired oldstrata drop demo app nextdoor idle oldoffice vacant lowcover parking oversized indvacant toa peer row alr reserve listed strata nearaddr project nonmarket'.split())}
TIMING, LAND, CAPACITY = [sum(BIT[k] for k in s.split()) for s in ('tired oldstrata drop demo app nextdoor idle oldoffice', 'vacant lowcover parking oversized indvacant', 'toa peer row')]
FAR = {1: (5, 20), 2: (4, 12), 3: (3, 8), 4: (4, 12), 5: (3, 8), 6: (3.5, 10), 7: (2.5, 6)}


def values(d):
    """Assessed value where a roll is published; otherwise a modelled range checked against the Vancouver roll."""
    A, use, van = d.area.to_numpy(), d.use.to_numpy(), (d.muni == M['Vancouver']).to_numpy()
    roll = van & (d.land > 0).to_numpy(); tot = (d.land + d.impr).to_numpy()
    h = roll & (use == 1) & (A < 1200) & (A > 200) & (d.fp > 40) & (d.rolln == 1)
    x, y = np.log(A[h]), np.log(d.land.to_numpy()[h]); e = float(np.polyfit(x - x.mean(), y - y.mean(), 1)[0]); e = min(.85, max(.4, e))
    gfa = np.maximum(d.gfa.to_numpy(), 1); cost = {}
    for u in (1, 2, 3, 7):
        q = roll & (use == u) & (gfa > 80) & (d.impr > 20000); cost[u] = float(np.median(d.impr.to_numpy()[q] / gfa[q]))
    lr = lambda u, lim=1e9: float(np.median(d.land.to_numpy()[roll & (use == u) & (A < lim)] / A[roll & (use == u) & (A < lim)]))
    base = float(np.median(d.land.to_numpy()[h] / A[h])); ratio = {2: lr(2) / base, 7: lr(7) / base, 3: lr(3) / base}
    log('model: house land exponent', round(e, 2), 'building $/m2', {k: round(v) for k, v in cost.items()}, 'land $/m2', round(base), 'class ratios', {k: round(v, 2) for k, v in ratio.items()})
    val = np.zeros(len(d))
    for m, name in enumerate(NAMES):
        k = (d.muni == m).to_numpy()
        if not k.any(): continue
        def one(k, name):
            n2 = name if name in HOUSE else NEAR.get(name, 'Kent'); t = HOUSE[n2]
            s = k & (use == 1) & (A > 250) & (A < 1500) & (d.fp > 50).to_numpy()
            am = np.median(A[s]) if s.sum() > 50 else 650; im = np.median(gfa[s]) * cost[1] if s.sum() > 50 else 250 * cost[1]; im = min(im, .45 * t); r = (t - im) / am
            st = STRATA.get(name, .48 * t); ind = IND.get(name, 0) / 4046.86 or (.93 * r if name != 'Vancouver' else ratio[3] * r)
            com = r * (ratio[2] if name == 'Vancouver' else min(1.3, ratio[2])); apt = r * (ratio[7] if name == 'Vancouver' else 1.25)
            big = np.minimum(1, (4000 / np.maximum(A, 1)) ** .12)
            land = np.select([use == 1, use == 2, use == 3, use == 7], [(t - im) * np.where(A < 2500, (A / am) ** e, (2500 / am) ** e * (A / 2500) ** .35), com * A * big, ind * A * big, apt * A * big], 0)
            b = np.select([use == 1, use == 2, use == 3, use == 7], [np.minimum(gfa * cost[1], 1.2e6), gfa * cost[2], gfa * cost[3], gfa * cost[7]], 0) * (gfa > 30)
            v = land + b; u = d.units.to_numpy(); v = np.where((use == 7) & (u > 1), u * st, v); return v
        if name == 'Rural area':
            west = k & (d.x < 20000).to_numpy(); v = one(k, 'Kent'); val[k] = v[k]; val[west] = one(west, 'Vancouver')[west]
        else: val[k] = one(k, name)[k]
    # how far off is the model when it is blind to the roll? Vancouver is the only place that can answer
    spread = {}
    for u in (1, 2, 3, 7):
        q = roll & (use == u) & (val > 0) & (tot > 1e5); r = tot[q] / val[q]; spread[u] = np.percentile(r, [20, 50, 80]); log('blind test, use', u, 'n', int(q.sum()), 'assessed/model p20 p50 p80', spread[u].round(2), 'median error', round(float(np.median(np.abs(r / spread[u][1] - 1))), 2))
    lo, hi, src = np.zeros(len(d)), np.zeros(len(d)), np.zeros(len(d), int)
    for u in (1, 2, 3, 7):
        q = (use == u) & (val > 0); a, m, b = spread[u]; f1, f2 = max(.6, a / m), min(1.6, b / m); lo[q], hi[q] = val[q] * f1, val[q] * f2 * np.where(d.toa.to_numpy()[q] > 0, 1.15, 1); src[q] = 2
    lo[roll], hi[roll], src[roll] = tot[roll] * .92, tot[roll] * 1.12, 1
    nice = lambda v: np.where(v < 1e6, np.round(v / 1e4) * 10, np.where(v < 1e7, np.round(v / 1e5) * 100, np.round(v / 5e5) * 500)).astype(np.int64)
    return nice(lo), nice(hi), src, {str(u): [round(float(z), 2) for z in spread[u]] for u in spread}


def main():
    d = pq.read_table(f'{WORK}/lots0.parquet').to_pandas(); G = shapely.from_wkb(d.geometry.values); T = STRtree(G); n = len(d)
    c = shapely.get_coordinates(shapely.point_on_surface(G)); d['x'], d['y'] = c[:, 0], c[:, 1]
    lo, hi, src, spread = values(d)
    use, A, own = d.use.to_numpy(), d.area.to_numpy(), d.own.to_numpy().copy(); sig = np.zeros(n, np.int64); ev = collections.defaultdict(list)
    def on(mask, k): sig[np.asarray(mask, bool)] |= BIT[k]
    now = datetime.date.fromisoformat(json.load(open(f'{RAW}/fetched.json'))['fetched']); yr = now.year
    strata = (d.pclass == 'Building Strata').to_numpy(); cover = (d.fp / A).to_numpy(); fsr = (d.gfa / A).to_numpy(); tot = (d.land + d.impr).to_numpy(); van = (d.muni == M['Vancouver']).to_numpy()
    year = np.where(d.yb > 1850, d.yb, d.syear).astype(int); big = np.where(d.big > 1900, d.big, 0)
    chg = np.where((d.pland > 0) & (d.rolln > 0), (tot / np.maximum(d.pland + d.pimpr, 1) - 1) * 100, 0); chg = np.where(np.abs(chg) < 90, chg, 0)
    compact = 4 * np.pi * A / d.perim.to_numpy() ** 2; width = A / np.maximum(d.perim.to_numpy() / 2, 1)
    usable = (compact > .28) & (width > 7.5) & ~d.wet.to_numpy()

    # city records: permits, applications, listings
    def nearest(pts, lim): i, j = T.query_nearest(pts, max_distance=lim, all_matches=False); return i, j
    p = pd.read_csv(f'{RAW}/van_permits.csv', dtype=str); p = p[p.geom.notna()].reset_index(drop=True); q = shapely.points([json.loads(s)['coordinates'] for s in p.geom]); i, j = nearest(project(q), 12); pl = np.full(len(p), -1); pl[i] = j
    demo, newb, newval = np.zeros(n, bool), np.zeros(n, bool), np.zeros(n)
    for k, r in enumerate(p.itertuples()):
        a = pl[k]
        if a < 0: continue
        v = float(r.projectvalue or 0)
        if 'Demolition' in r.typeofwork or 'Salvage' in r.typeofwork: demo[a] = True
        elif r.typeofwork == 'New Building': newb[a] = True; newval[a] = max(newval[a], v)
        else: continue
        ev[a].append(dict(k='permit', d=r.issuedate, t=r.typeofwork, n=r.permitnumber, v=int(v)))
    on(demo & ~newb, 'demo'); on(newb, 'project')
    hot = np.flatnonzero(newb & (newval > 2.5e6)); i, j = T.query(G[hot], 'dwithin', 28); nx = np.zeros(n, bool); nx[j] = True; on(nx & ~newb, 'nextdoor')
    ap = json.load(open(f'{RAW}/surrey_apps.json')); cnt = collections.Counter(); stale = np.zeros(n, bool)
    for f in ap:
        r = (f.get('geometry') or {}).get('rings'); a = f['attributes']
        st = (a['STATUS'] or '').strip()
        if not r or st.lower() in ('concluded', 'closed', 'cancelled', 'withdrawn', 'denied'): continue
        g = shapely.make_valid(shapely.Polygon(np.asarray(max(r, key=len), float)[:, :2] - (E0, N0)))
        if g.area > 4e5 or g.area < 50: continue
        k = T.query(g, 'intersects'); k = k[shapely.contains(g, shapely.points(c[k]))]
        if len(k) > 30: continue
        y = 2000 + int(a['PROJECT_NO'][:2]); cnt[st] += 1; t = re.sub(r'\s+', ' ', a['DESCRIPTION'] or '').strip(); t = t if len(t) < 190 else t[:187].rsplit(' ', 1)[0] + '…'
        for z in k: ev[z].append(dict(k='app', d=str(y), t=t, n=a['PROJECT_NO'], s=st, u=a['WEBLINK'])); stale[z] |= y <= yr - 3
    on([any(e['k'] == 'app' for e in ev[z]) if z in ev else False for z in range(n)], 'app'); log('Surrey applications', dict(cnt.most_common(12)))
    sp = json.load(open(f'{RAW}/surrey_spaces.json')); cut = f'{yr-1}-01-01'; sp = [s for s in sp if s['attributes']['tx_type'] == 'For Sale' and (s['attributes']['list_date'] or '') >= cut and (s.get('geometry') or {}).get('x')]
    i, j = nearest(shapely.points([(s['geometry']['x'] - E0, s['geometry']['y'] - N0) for s in sp]), 15); listed = np.zeros(n, bool)
    for a, b in zip(i, j): s = sp[a]['attributes']; listed[b] = True; ev[b].append(dict(k='listing', d=s['list_date'], t='Listed for sale: ' + (s['location_street_address'] or ''), u=s['listing_url']))
    on(listed, 'listed'); log('marketed sites', int(listed.sum()))
    nm = pd.read_csv(f'{RAW}/van_nmh.csv', dtype=str); gc = [c for c in nm.columns if c == 'geom'][0]; nm = nm[nm[gc].notna()]; i, j = nearest(project(shapely.points([json.loads(s)['coordinates'][:2] for s in nm[gc]])), 10); z = np.zeros(n, bool); z[j] = True; on(z, 'nonmarket')
    city = pd.read_csv(f'{RAW}/van_city.csv', dtype=str); city = city[city.geom.notna()]; i, j = T.query(project(shapely.points([json.loads(s)['coordinates'] for s in city.geom])), 'within'); own[j] = np.where(own[j] == 0, 1, own[j])
    off = json.load(open(f'{RAW}/mv_office.json')); i, j = T.query(shapely.points([(f['geometry']['x'] - E0, f['geometry']['y'] - N0) for f in off if f.get('geometry')]), 'within'); oy = np.array([f['attributes']['YearBuilt'] or 0 for f in off if f.get('geometry')]); year[j] = np.where(year[j] == 0, oy[i], year[j])
    oo = np.zeros(n, bool); oo[j] = oy[i] > 0; oo &= (year > 1900) & (year <= yr - 45); on(oo & (big < 1995), 'oldoffice')

    # timing
    share = np.where(tot > 0, d.impr / np.maximum(tot, 1), 1)
    on(van & (tot > 0) & (d.rolln == 1) & (year > 1850) & (big < 1985) & (((use != 1) & (year <= 1975) & (share < .05)) | ((use == 1) & (year <= 1955) & (share < .012) & (A > 480))), 'tired')
    on(strata & (year > 0) & (year <= yr - 42) & (d.units >= 4), 'oldstrata'); on((chg <= -18) & (d.rolln == 1), 'drop')
    # land
    main_ = d.main.to_numpy(); built = (d.fp > 28).to_numpy(); i, j = T.query(shapely.points(c), 'dwithin', 130); hb = np.bincount(i, built[j], minlength=n); vb = np.bincount(i, ~built[j], minlength=n)
    alr, res = d.alr.to_numpy(), (d.reserve != '').to_numpy() | (own == 5)
    notdev = np.isin(d.lu, ['R100', 'R200', 'S420', 'W400', 'T400', 'T200', 'T100', 'S500', 'S400', 'S450', 'S460']) | np.isin([o.split('/')[0] for o in d.osm], ['park', 'golf', 'recreation', 'cemetery', 'education', 'protected', 'religious', 'medical', 'military'])
    plot = usable & ~built & ~notdev & np.isin(use, (1, 2, 3, 7)) & ~strata & ~alr
    newsub = (use == 1) & (A < 900) & ((vb > 7) | ((d.pyear >= yr - 5).to_numpy() & (vb > 3)))                       # a whole street of empty small lots is a subdivision being built
    on(plot & (((use == 1) & (A > 330) & (A < 12000) & (hb >= 8) & ~newsub) | ((use != 1) & (A > 450) & (hb >= 2))), 'vacant')
    on(~strata & usable & ~notdev & ~alr & built & np.isin(use, (2, 3)) & (A > 1800) & (cover < .16), 'lowcover')
    on(~strata & usable & ~notdev & np.isin(use, (2, 3, 7)) & (d.park > .45) & (cover < .2) & (A > 900), 'parking')
    med = d[(d.use == 1) & (d.area < 4000)].groupby('muni').area.median(); md = d.muni.map(med).to_numpy()
    on(~strata & usable & ~notdev & ~alr & built & (use == 1) & (A > np.maximum(1700, 3.2 * md)) & (A < 20000) & (cover < .115) & (hb >= 12) & np.isin(d.lu, ['S110', 'S120', '']), 'oversized')
    on(np.isin(d.ilc, ['Vacant Land']) & ~built & usable, 'indvacant'); on((d.lu == 'U100') & (sig & (BIT['vacant'] | BIT['indvacant']) > 0), 'idle')
    # capacity: the transit-area minimum, or what newer neighbours in the same zone were built to
    f, s = np.zeros(n), np.zeros(n, int); toa = d.toa.to_numpy().copy(); toa[(use == 3) | (use == 5) | (use == 6) | (use == 4) | alr | res] = 0
    for k, (a, b) in FAR.items(): f[toa == k], s[toa == k] = a, b
    fl = d.fl.to_numpy(); key = np.array([f'{m}|{z}' if z and z not in ('CD', 'DD') and not z.startswith('CD') else f'{m}||{u}' for m, z, u in zip(d.muni, d.zone, use)], object)
    newer = (year >= 1995) | ~van; df = pd.DataFrame(dict(k=key, f=fsr, l=fl))[built & newer & np.isin(use, (2, 3, 7)) & (fsr > .1)]; g = df.groupby('k').agg(c=('f', 'size'), f=('f', lambda x: x.quantile(.85)), l=('l', lambda x: x.quantile(.85))); g = g[g.c >= 20]
    pf = pd.Series(key).map(g.f).fillna(0).to_numpy(); ps = pd.Series(key).map(g.l).fillna(0).to_numpy()
    k = (f == 0) & np.isin(use, (2, 3, 7)) & (pf > 0); f[k], s[k] = np.minimum(pf[k], 8), np.clip(ps[k], 2, 30); k = (f == 0) & (use == 1) & ~alr; f[k], s[k] = 1.0, 3; k = f == 0; f[k], s[k] = np.maximum(fsr[k], .5), np.maximum(fl[k], 2)
    gap = f - fsr; t13 = (toa > 0) & (fsr < .3 * f) & usable & ~notdev; hs = use == 1; inner = np.isin(toa, (1, 4, 6)); mid = np.isin(toa, (2, 5, 7))
    oldh = (share < .03) | (tot == 0)
    on(t13 & ~strata & ~hs & (A > 550), 'toa'); on(t13 & hs & ((inner & oldh) | (mid & oldh & (A > 480)) | ((toa == 3) & oldh & (A > 660))), 'toa'); on(t13 & strata & (year > 0) & (year <= yr - 38) & (A > 1200), 'toa')
    on((toa == 0) & np.isin(use, (2, 7)) & ~strata & built & (gap > 1.1) & (fsr < .32 * f) & (A > 900) & usable & ~notdev & ~alr, 'peer')
    i, j = T.query(G, 'dwithin', .4); k = (i != j) & t13[i] & t13[j]; rn = np.bincount(i[k], minlength=n); on((sig & BIT['toa'] > 0) & (rn >= 2), 'row')
    on(alr, 'alr'); on(res, 'reserve'); on(strata, 'strata'); on(d.asrc == 3, 'nearaddr')

    # what gets a light: private land, not already for sale, not already being rebuilt
    W = dict(tired=34, oldstrata=36, drop=26, demo=40, app=24, nextdoor=14, idle=14, oldoffice=30, vacant=38, lowcover=30, parking=26, oversized=24, indvacant=36, toa=30, peer=30, row=8)
    has = lambda b: (sig & BIT[b]) > 0
    raw = sum(W[b] * has(b) for b in W).astype(float); raw += has('app') * stale * 14 + np.clip(np.log(A / 500), 0, 4) * 5 + np.clip(gap, 0, 5) * (toa > 0) * 3 + inner * has('toa') * 8
    raw -= 10 * ((use == 1) & (A < 500))
    ok = (own == 0) & ~res & ~listed & ~has('project') & ~has('nonmarket') & (use != 6) & (use != 4) & (use != 5)
    lens = np.zeros(n, int); tb = (sig & TIMING) > 0; lb = (sig & LAND) > 0; cb = (sig & CAPACITY) > 0
    wt = sum(W[b] * has(b) for b in 'tired oldstrata drop demo app nextdoor idle oldoffice'.split()); wl = sum(W[b] * has(b) for b in 'vacant lowcover parking oversized indvacant'.split()); wc = sum(W[b] * has(b) for b in 'toa peer row'.split()) + has('toa') * 2
    weak = (wt <= 14) & ~lb & ~cb                                    # "project next door" alone is not enough
    lens = np.where(ok & ~weak & (tb | lb | cb), tb * 1 + lb * 2 + cb * 4, 0); prim = np.select([wt >= np.maximum(wl, wc), wl >= wc], [1, 2], 3); lens = np.where(lens > 0, lens | prim << 4, 0)
    sc = np.zeros(n, int); k = np.flatnonzero(lens); r = np.argsort(np.argsort(raw[k])); sc[k] = 20 + (r * 79 // len(k))
    log('flagged', len(k), f'{len(k)/n:.1%}', {m: int(((lens >> 4) == v).sum()) for m, v in (('timing', 1), ('land', 2), ('capacity', 3))}); log({b: int((has(b) & (lens > 0)).sum()) for b in BIT})
    log(pd.DataFrame(dict(m=d.muni.map(dict(enumerate(NAMES))), t=(lens >> 4) == 1, l=(lens >> 4) == 2, c=(lens >> 4) == 3, n=1)).groupby('m').sum().to_string())
    log('by use', pd.Series(use[k]).value_counts().to_dict(), 'hi percentiles $k', np.percentile(hi[k], [5, 25, 50, 75, 95]))

    out = dict(geometry=d.geometry, pid=d.pid, num=d.num, street=d.street, zone=d.zone, muni=d.muni, own=own, use=use, year=np.clip(year, 0, 2100), land=(d.land / 1000).round().astype(int), impr=(d.impr / 1000).round().astype(int),
               chg=np.clip(np.round(chg), -100, 100).astype(int), lo=lo, hi=hi, vsrc=src, sig=sig, lens=lens, score=sc, units=np.where(d.units > 0, d.units, np.where(use == 7, d.aunits, 0)), gfa=d.gfa.round().astype(int), fp=d.fp.round().astype(int),
               area=d.area.round().astype(int), fsr=np.round(f, 1), sto=np.clip(s, 1, 60), toa=toa)
    pq.write_table(pa.table({k: pa.array(list(v) if k in ('geometry', 'street', 'zone') else np.asarray(v)) for k, v in out.items()}), f'{WORK}/lots.parquet')
    pid = d.pid.to_numpy(); E = {str(pid[z]): sorted(e, key=lambda r: r['d'] or '', reverse=True)[:4] for z, e in ev.items() if e and pid[z]}
    import gzip, os; os.makedirs(OUT, exist_ok=True); open(f'{OUT}/records.bin', 'wb').write(gzip.compress(json.dumps(E, separators=(',', ':'), ensure_ascii=False).encode(), 9, mtime=0)); log('records', len(E), os.path.getsize(f'{OUT}/records.bin'))
    S = json.load(open(f'{WORK}/stations.json'))['stations']; F = json.load(open(f'{RAW}/fetched.json'))
    places = json.load(open(f'{WORK}/places.json')) if os.path.exists(f'{WORK}/places.json') else []
    json.dump(dict(munis=NAMES, publicOwners=[1, 2, 3, 4, 5], bits=list(BIT), stations=[[s['name'], s['x'], s['y'], int(s['rail'])] for s in S], data=F['fetched'], roll=F['vancouver_roll'], spread=spread, places=places), open(f'{WORK}/meta.json', 'w'), ensure_ascii=False)


main()
