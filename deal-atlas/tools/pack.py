"""Join the thousands of small data files into a few hundred packs, for hosts that limit file counts.
Usage: python pack.py DATA_DIR OUT_DIR. Then add <meta name="data-packs" content="data/packs.json"> to index.html."""
import sys, os, json
DATA, OUT = sys.argv[1:3]
MAX = 700_000
os.makedirs(f'{OUT}/p', exist_ok=True)
index, n = {}, 0
def write(names):
    global n
    off = 0
    with open(f'{OUT}/p/{n}.bin', 'wb') as f:
        f.write(b'DATLAS01'); off = 8
        for k in names:
            b = open(f'{DATA}/{k}.bin', 'rb').read(); f.write(b); index[k] = [n, off, len(b)]; off += len(b)
    n += 1
held, total = [], 0
def hold(names, size):                 # small neighbours travel together
    global held, total
    if held and total + size > MAX: write(held); held, total = [], 0
    held += names; total += size
def split(items, x, y, size):          # quadtree: neighbours share a pack, no pack much over MAX
    if not items: return
    if size == 1 or sum(s for *_, s in items) <= MAX: return hold([k for k, *_ in items], sum(s for *_, s in items))
    h = size // 2
    for a in (0, 1):
        for b in (0, 1): split([i for i in items if (i[1] >= x + h) == bool(a) and (i[2] >= y + h) == bool(b)], x + a * h, y + b * h, h)
for d, block in (('t', 16), ('o', 16)):
    g = {}
    for f in sorted(os.listdir(f'{DATA}/{d}')):
        x, y = map(int, f[:-4].split('_')); g.setdefault((x // block, y // block), []).append((f'{d}/{f[:-4]}', x, y, os.path.getsize(f'{DATA}/{d}/{f}')))
    for (a, b), items in g.items(): split(items, a * block, b * block, block)
    if held: write(held); held, total = [], 0
run, size = [], 0
for f in sorted(os.listdir(f'{DATA}/s')):
    s = os.path.getsize(f'{DATA}/s/{f}')
    if run and size + s > MAX: write(run); run, size = [], 0
    run.append(f's/{f[:-4]}'); size += s
write(run)
json.dump({'i': index}, open(f'{OUT}/packs.json', 'w'), separators=(',', ':'))
print(n, 'packs', len(index), 'files')
