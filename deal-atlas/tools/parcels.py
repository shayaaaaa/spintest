"""Cut ParcelMap BC down to the Lower Mainland and store it in scene coordinates.
Usage: python parcels.py RAW_DIR WORK_DIR"""
import sys, glob, numpy as np, pyogrio, shapely, pyarrow as pa, pyarrow.parquet as pq
from pyproj import Transformer
from geo import E0, N0
RAW, WORK = sys.argv[1:3]
p = glob.glob(f'{RAW}/pmbc/*.gdb')[0]
t = Transformer.from_crs(26910, 3005, always_xy=True)
xs, ys = t.transform([480000, 634000, 480000, 634000], [5427000, 5427000, 5481500, 5481500])
m, _, g, f = pyogrio.raw.read(p, bbox=(min(xs), min(ys), max(xs), max(ys)), columns=['PID_NUMBER', 'PLAN_NUMBER', 'PARCEL_CLASS', 'PARCEL_STATUS', 'OWNER_TYPE', 'PARCEL_START_DATE', 'MUNICIPALITY', 'REGIONAL_DISTRICT'])
b = Transformer.from_crs(3005, 26910, always_xy=True)
def pr(c):
    x, y = b.transform(c[:, 0], c[:, 1]); return np.column_stack([x - E0, y - N0])
G = shapely.transform(shapely.from_wkb(g), pr)
d = dict(zip(m['fields'], f))
T = {k.lower(): pa.array(v.astype('datetime64[D]') if 'DATE' in k else v, from_pandas=True) for k, v in d.items()}
pq.write_table(pa.table({'geometry': shapely.to_wkb(G), **T}), f'{WORK}/pmbc.parquet')
print(len(G))
import collections
for k in ('PARCEL_CLASS', 'PARCEL_STATUS', 'OWNER_TYPE', 'MUNICIPALITY'): print(k, collections.Counter(d[k].tolist()).most_common(45))
