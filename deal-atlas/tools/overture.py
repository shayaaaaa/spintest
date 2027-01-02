"""Download the Lower Mainland slice of an Overture Maps release (buildings, roads,
water, land use, addresses, transit) as local parquet files.

Usage: python overture.py OUT_DIR [RELEASE]
Reads public parquet over HTTPS range requests; no account needed.
"""
import sys, os, re, concurrent.futures as cf, xml.etree.ElementTree as ET
import requests, pyarrow as pa, pyarrow.parquet as pq, pyarrow.compute as pc

OUT = sys.argv[1]
REL = sys.argv[2] if len(sys.argv) > 2 else '2026-12-16.0'
HOST = 'https://overturemaps-us-west-2.s3.amazonaws.com/'
BBOX = (-123.45, 49.00, -121.35, 49.48)          # Bowen Island to Hope
NS = '{http://s3.amazonaws.com/doc/2006-03-01/}'
S = requests.Session()
S.mount('https://', requests.adapters.HTTPAdapter(pool_maxsize=32, max_retries=5))

LAYERS = {
    'building':  ('buildings/type=building', ['id', 'geometry', 'bbox', 'height', 'num_floors', 'class', 'subtype', 'names']),
    'segment':   ('transportation/type=segment', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names', 'level_rules']),
    'water':     ('base/type=water', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names']),
    'land_use':  ('base/type=land_use', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names']),
    'land':      ('base/type=land', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names']),
    'infra':     ('base/type=infrastructure', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names']),
    'address':   ('addresses/type=address', ['id', 'geometry', 'bbox', 'number', 'street', 'unit', 'postcode', 'address_levels']),
    'place':     ('places/type=place', ['id', 'geometry', 'bbox', 'names', 'categories', 'confidence']),
    'division':  ('divisions/type=division_area', ['id', 'geometry', 'bbox', 'subtype', 'class', 'names', 'country', 'region']),
}


class Remote:
    """Minimal seekable file over HTTP range requests, with a read-ahead tail."""
    def __init__(self, key, size):
        self.url, self.size, self.pos, self.closed = HOST + key, size, 0, False
        self.tail_at = max(0, size - 4_000_000)
        self.tail = self._get(self.tail_at, size)
    def _get(self, a, b):
        r = S.get(self.url, headers={'Range': f'bytes={a}-{b-1}'}, timeout=120)
        r.raise_for_status()
        return r.content
    def read(self, n=-1):
        if n is None or n < 0: n = self.size - self.pos
        a, b = self.pos, min(self.size, self.pos + n)
        self.pos = b
        if a >= b: return b''
        return self.tail[a - self.tail_at:b - self.tail_at] if a >= self.tail_at else self._get(a, b)
    def seek(self, o, w=0):
        self.pos = o if w == 0 else self.pos + o if w == 1 else self.size + o
        return self.pos
    def tell(self): return self.pos
    def readable(self): return True
    def seekable(self): return True
    def writable(self): return False
    def flush(self): pass
    def close(self): self.closed = True


def keys(prefix):
    tok, out = None, []
    while True:
        p = {'list-type': 2, 'prefix': prefix}
        if tok: p['continuation-token'] = tok
        x = ET.fromstring(S.get(HOST, params=p, timeout=60).text)
        out += [(c.find(NS + 'Key').text, int(c.find(NS + 'Size').text)) for c in x.iter(NS + 'Contents')]
        t = x.find(NS + 'NextContinuationToken')
        if t is None: return [k for k in out if k[0].endswith('.parquet')]
        tok = t.text


def scan(key, size, cols):
    f = pq.ParquetFile(pa.PythonFile(Remote(key, size), 'r'), pre_buffer=True)
    md, idx = f.metadata, {}
    for c in range(md.num_columns):
        idx[md.schema.column(c).path] = c
    hit = []
    for g in range(md.num_row_groups):
        s = {k: md.row_group(g).column(idx['bbox.' + k]).statistics for k in ('xmin', 'xmax', 'ymin', 'ymax')}
        if s['xmin'].min <= BBOX[2] and s['xmax'].max >= BBOX[0] and s['ymin'].min <= BBOX[3] and s['ymax'].max >= BBOX[1]:
            hit.append(g)
    if not hit: return None
    have = [c for c in cols if c in f.schema_arrow.names]
    t = f.read_row_groups(hit, columns=have)
    b = t['bbox']
    fld = lambda k: pc.struct_field(b, k)
    m = pc.and_(pc.and_(pc.less_equal(fld('xmin'), BBOX[2]), pc.greater_equal(fld('xmax'), BBOX[0])),
                pc.and_(pc.less_equal(fld('ymin'), BBOX[3]), pc.greater_equal(fld('ymax'), BBOX[1])))
    return t.filter(m)


os.makedirs(OUT, exist_ok=True)
for name in (sys.argv[3].split(',') if len(sys.argv) > 3 else LAYERS):
    path, cols = LAYERS[name]
    dst = f'{OUT}/{name}.parquet'
    if os.path.exists(dst): continue
    ks = keys(f'release/{REL}/theme={path}/')
    with cf.ThreadPoolExecutor(12) as ex:
        ts = [t for t in ex.map(lambda k: scan(k[0], k[1], cols), ks) if t is not None and t.num_rows]
    t = pa.concat_tables(ts, promote_options='permissive')
    pq.write_table(t, dst)
    print(name, t.num_rows, f'{os.path.getsize(dst)/1e6:.1f} MB', flush=True)
