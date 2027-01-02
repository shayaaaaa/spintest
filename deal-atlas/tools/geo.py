"""Shared helpers: projection, parquet loading, tile container format."""
import gzip, json, struct
import numpy as np, pyarrow.parquet as pq, pyarrow.compute as pc, shapely
from pyproj import Transformer

E0, N0 = 480000, 5427000            # scene origin, UTM zone 10N metres
TF = Transformer.from_crs(4326, 26910, always_xy=True)
TILE, Q = 1024, 16                  # detail tile size (m), quantisation (units per metre)
TILE1, Q1 = 4096, 8                 # overview tile


def project(geoms):
    """lon/lat geometries -> scene metres (x east, y north)."""
    def f(c):
        x, y = TF.transform(c[:, 0], c[:, 1])
        return np.column_stack([x - E0, y - N0])
    return shapely.transform(geoms, f)


def load(path, cols):
    t = pq.read_table(path, columns=['geometry'] + cols)
    g = shapely.from_wkb(t['geometry'].to_numpy(zero_copy_only=False))
    return project(g), {c: t[c].to_pylist() for c in cols}


def primary(names):
    return [(n or {}).get('primary') if n else None for n in names]


DT = {'u1': np.uint8, 'i1': np.int8, 'u2': np.uint16, 'i2': np.int16, 'u4': np.uint32, 'f4': np.float32}


def pack(cols, meta):
    """Columnar container: u32 header length, JSON header, then 4-byte aligned arrays."""
    head, body, off = {'m': meta, 'c': []}, [], 0
    for name, (dt, arr) in cols.items():
        a = np.asarray(arr, DT[dt])
        b = a.tobytes()
        pad = -len(b) % 4
        head['c'].append([name, dt, off, a.size])
        body.append(b + b'\0' * pad)
        off += len(b) + pad
    h = json.dumps(head, separators=(',', ':'), ensure_ascii=False).encode()
    h += b' ' * (-len(h) % 4)
    return gzip.compress(struct.pack('<I', len(h)) + h + b''.join(body), 9, mtime=0)
