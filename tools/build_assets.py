#!/usr/bin/env python3
"""Builds assets/world/ from open-licensed source art.

    python3 tools/build_assets.py <megaglest dir> <0ad public.zip>

Sources (both CC BY-SA 3.0; see assets/CREDITS.md): the MegaGlest data
(Debian package megaglest-data) and 0 A.D.'s art (0ad-data). Characters come
over with their animations frame by frame; buildings and scenery are regraded,
combined with a few parts modelled here, and scaled to the game's tiles.

Written out: world.json (what there is and where), models.bin (all the vertex
data, addressed by world.json) and img/*.webp (textures and icons).
"""
import glob, io, json, math, os, struct, sys, zipfile
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
MG = sys.argv[1]
AD = zipfile.ZipFile(sys.argv[2]); AD_NAMES = set(AD.namelist())
OUT = os.path.join(HERE, '..', 'assets', 'world')

OPAQUE, CUTOUT, TEAM_MIX, TEAM_MUL, GLOW = 0, 1, 2, 3, 4

# ---------------------------------------------------------------- textures

class Textures:
    """Two texture arrays, one per resolution; a model draws from one of them."""
    def __init__(self): self.sets = {256: [], 512: []}; self.index = {}
    def add(self, size, key, image):
        k = (size, key)
        if k not in self.index:
            self.index[k] = len(self.sets[size])
            self.sets[size].append(resized(image().convert('RGBA'), size))
        return self.index[k]

def resized(im, size):
    # Channel by channel: resizing RGBA in one go blacks out see-through texels,
    # and here those are the ones that take the owner's colour.
    return Image.merge('RGBA', [c.resize((size, size), Image.LANCZOS) for c in im.split()])

TEX = Textures()

def grade(im, bright=1.0, contrast=1.0, sat=1.0, tint=None, gamma=1.0, wash=0.0, paint=(), mask=2.1, soft=0):
    """Regrades a texture. Its alpha says how much of the original colour to
    keep over the owner's colour, so `wash` (everywhere) and `paint` (boxes of
    x0, y0, x1, y1, strength in texture space) hand more of it to the owner."""
    im = im.convert('RGBA'); a = np.asarray(im.getchannel('A')).astype(np.float32) / 255; rgb = im.convert('RGB')
    if paint or wash:
        a = 1 - np.clip((1 - a) * mask, 0, 1); a = np.minimum(a, 1 - wash); H, W = a.shape
        for x0, y0, x1, y1, k in paint: q = a[int(y0 * H):int(y1 * H), int(x0 * W):int(x1 * W)]; np.minimum(q, 1 - k, out=q)
    a = Image.fromarray((a * 255).astype(np.uint8))
    x = (np.asarray(rgb).astype(np.float32) / 255) ** gamma
    if tint: x = x * np.array(tint, np.float32)
    l = x @ np.array([.3, .59, .11], np.float32)
    x = l[..., None] + (x - l[..., None]) * sat
    x = (x - .35) * contrast + .35
    x = 1 - np.exp(-np.clip(x, 0, None) * bright * 1.35) if bright > 1.35 else np.clip(x * bright, 0, 1)
    rgb = Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(soft) if soft else ImageFilter.UnsharpMask(1.2, 60, 2))
    rgb.putalpha(a); return rgb

def all_team(im):
    im = im.convert('RGBA'); im.putalpha(0); return im

_sw = Image.open(os.path.join(HERE, 'swatches.png')).convert('RGB')
SW = ['plain', 'planks', 'bark', 'stone', 'shingle', 'metal', 'cloth', 'hide', 'fur', 'chitin', 'skin', 'bone', 'leaves', 'thatch', 'brick', 'rock']
def swatch(name, color, **g):
    i = SW.index(name); c = _sw.crop(((i % 4) * 256, (i // 4) * 256, (i % 4) * 256 + 256, (i // 4) * 256 + 256))
    x = np.asarray(c).astype(np.float32) / 255 * (np.array([int(color[k:k + 2], 16) for k in (1, 3, 5)], np.float32) / 255)
    return grade(Image.fromarray((x * 255).astype(np.uint8)), **g)

# ---------------------------------------------------------------- geometry

class Geo:
    """F frames x V vertices, with per-vertex texture layer and mode."""
    def __init__(self, pos, nor, uv, idx, layer, mode):
        self.pos = np.asarray(pos, np.float32).reshape(-1, len(uv), 3); self.nor = np.asarray(nor, np.float32).reshape(self.pos.shape)
        self.uv = np.asarray(uv, np.float32); self.idx = np.asarray(idx, np.int64).reshape(-1, 3)
        self.layer = np.full(len(uv), layer, np.uint8) if np.isscalar(layer) else layer
        self.mode = np.full(len(uv), mode, np.uint8) if np.isscalar(mode) else mode
        self.fix_winding()
    def fix_winding(self):
        p, n = self.pos[0], self.nor[0]; a, b, c = (p[self.idx[:, k]] for k in range(3))
        f = np.einsum('ij,ij->i', np.cross(b - a, c - a), n[self.idx].sum(1)) < 0
        self.idx[f] = self.idx[f][:, ::-1]
    def move(self, at=(0, 0, 0), rot=(0, 0, 0), s=1.0):
        s = np.array(s if np.iterable(s) else (s, s, s), np.float32); R = euler(rot)
        self.pos = (self.pos * s) @ R.T + np.array(at, np.float32); n = (self.nor / s) @ R.T
        self.nor = n / np.maximum(1e-6, np.linalg.norm(n, axis=-1, keepdims=True)); return self
    @staticmethod
    def join(parts):
        F = max(p.pos.shape[0] for p in parts); off = 0; I = []
        for p in parts: I.append(p.idx + off); off += len(p.uv)
        rep = lambda a: a if a.shape[0] == F else np.repeat(a[:1], F, 0)
        g = Geo.__new__(Geo); g.pos = np.concatenate([rep(p.pos) for p in parts], 1); g.nor = np.concatenate([rep(p.nor) for p in parts], 1)
        g.uv = np.concatenate([p.uv for p in parts]); g.idx = np.concatenate(I); g.layer = np.concatenate([p.layer for p in parts]); g.mode = np.concatenate([p.mode for p in parts]); return g
    def bounds(self): q = self.pos.reshape(-1, 3); return q.min(0), q.max(0)
    def fit(self, width, turn=0.0, sink=0.0, trim=1.0):
        """Centres on the origin, stands on the ground, scales to `width` tiles."""
        if turn: self.move(rot=(0, turn, 0))
        q = self.pos[0]; lo = np.percentile(q, (1 - trim) * 50, 0); hi = np.percentile(q, 100 - (1 - trim) * 50, 0); y0 = q[:, 1].min()
        s = width / max(hi[0] - lo[0], hi[2] - lo[2])
        return self.move((-(lo[0] + hi[0]) / 2, -y0, -(lo[2] + hi[2]) / 2)).move((0, -sink, 0), s=s)

def euler(r):
    cx, sx, cy, sy, cz, sz = math.cos(r[0]), math.sin(r[0]), math.cos(r[1]), math.sin(r[1]), math.cos(r[2]), math.sin(r[2])
    X = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]); Y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]); Z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return (Y @ X @ Z).astype(np.float32)

class Parts:
    """Hand-modelled additions. Textures here are (layer, mode, tiles per unit)."""
    def __init__(self): self.g = []
    def add(self, geo): self.g.append(geo); return self
    def quad(self, p, tex, uv=None):
        p = np.array(p, np.float32); n = np.cross(p[1] - p[0], p[3] - p[0]); n /= max(1e-6, np.linalg.norm(n)); w = np.linalg.norm(p[1] - p[0]) * tex[2]; h = np.linalg.norm(p[3] - p[0]) * tex[2]
        return self.add(Geo(p, np.repeat(n[None], 4, 0), uv or [(0, 0), (w, 0), (w, h), (0, h)], [0, 1, 2, 0, 2, 3], tex[0], tex[1]))
    def box(self, size, at, tex, rot=(0, 0, 0), top=(1, 1)):
        w, h, d = (v / 2 for v in size); tx, tz = top; k = len(self.g)
        b = [(-w, -h, d), (w, -h, d), (w, -h, -d), (-w, -h, -d)]; t = [(-w * tx, h, d * tz), (w * tx, h, d * tz), (w * tx, h, -d * tz), (-w * tx, h, -d * tz)]
        for i in range(4): j = (i + 1) % 4; self.quad([b[i], b[j], t[j], t[i]], tex)
        self.quad(t, tex); [g.move(at, rot) for g in self.g[k:]]; return self
    def tube(self, pts, r0, r1, tex, sides=6, segs=8, tip=True):
        P = np.array(pts, np.float32); T = np.linspace(0, len(P) - 1, segs + 1); C = np.array([catmull(P, t) for t in T]); V, N, U = [], [], []; prev = np.array([.31, .2, .93])
        for i, c in enumerate(C):
            d = C[min(i + 1, segs)] - C[max(i - 1, 0)]; d /= np.linalg.norm(d); a = np.cross(d, prev); a /= np.linalg.norm(a); b = np.cross(d, a); prev = np.cross(a, d) * 1.0
            r = r0 + (r1 - r0) * i / segs
            for j in range(sides + 1): q = j / sides * 2 * math.pi; n = a * math.cos(q) + b * math.sin(q); V.append(c + n * r); N.append(n); U.append((j / sides, i / segs))
        I = [(i * (sides + 1) + j, i * (sides + 1) + j + 1, (i + 1) * (sides + 1) + j + 1, i * (sides + 1) + j, (i + 1) * (sides + 1) + j + 1, (i + 1) * (sides + 1) + j) for i in range(segs) for j in range(sides)]
        return self.add(Geo(V, N, U, I, tex[0], tex[1]))
    def cyl(self, rt, rb, h, at, tex, sides=10, rot=(0, 0, 0), cap=None, vt=None):
        V, N, U, I = [], [], [], []; reps = max(1, round(2 * math.pi * rb * tex[2]))
        for j in range(sides + 1):
            q = j / sides * 2 * math.pi; c, s = math.cos(q), math.sin(q); n = np.array([c, (rb - rt) / max(h, .01), s]); n /= np.linalg.norm(n)
            V += [(c * rb, 0, s * rb), (c * rt, h, s * rt)]; N += [n, n]; U += [(j / sides * reps, 0), (j / sides * reps, vt or h * tex[2])]
        for j in range(sides): a = j * 2; I += [(a, a + 1, a + 2), (a + 2, a + 1, a + 3)]
        k = len(self.g); self.add(Geo(V, N, U, I, tex[0], tex[1])); cp = cap or tex
        if rt > .01:
            V = [(0, h, 0)] + [(math.cos(j / sides * 2 * math.pi) * rt, h, math.sin(j / sides * 2 * math.pi) * rt) for j in range(sides)]
            m = max(.5, min(2, round(rt * 2 * cp[2]))); self.add(Geo(V, [(0, 1, 0)] * (sides + 1), [(.5 + v[0] / rt / 2 * m, .5 + v[2] / rt / 2 * m) for v in V], [(0, j + 1, (j + 1) % sides + 1) for j in range(sides)], cp[0], cp[1]))
        [g.move(at, rot) for g in self.g[k:]]; return self
    def gable(self, w, d, h, at, tex, end=None, over=.08, rot=(0, 0, 0)):
        k = len(self.g); x = w / 2 + over; z = d / 2 + over; dy = -over * h / (w / 2)
        self.quad([(-x, dy, z), (-x, dy, -z), (0, h, -z), (0, h, z)], tex); self.quad([(x, dy, -z), (x, dy, z), (0, h, z), (0, h, -z)], tex)
        if end:
            for s in (1, -1): p = [(-w / 2 * s, 0, d / 2 * s), (w / 2 * s, 0, d / 2 * s), (0, h, d / 2 * s)]; self.add(Geo(p, [(0, 0, s)] * 3, [(0, 0), (w * end[2], 0), (w * end[2] / 2, h * end[2])], [0, 1, 2], end[0], end[1]))
        [g.move(at, rot) for g in self.g[k:]]; return self
    def done(self): return Geo.join(self.g)

def catmull(P, t):
    i = min(int(t), len(P) - 2); f = t - i; p0, p1, p2, p3 = P[max(i - 1, 0)], P[i], P[i + 1], P[min(i + 2, len(P) - 1)]
    return .5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f ** 3)

# ---------------------------------------------------------------- readers

def g3d(path, size, tex=None, **gr):
    """MegaGlest model: every animation frame stored whole."""
    b = open(path, 'rb').read(); assert b[:4] == b'G3D\x04', path
    mc, = struct.unpack_from('<H', b, 4); o = 7; parts = []; folder = os.path.dirname(path); F = 0
    for _ in range(mc):
        o += 64; fc, vc, ic = struct.unpack_from('<III', b, o); o += 44; props, tx = struct.unpack_from('<II', b, o); o += 8; ts = []
        for t in (1, 2, 4):
            if tx & t: ts.append(b[o:o + 64].split(b'\0')[0].decode()); o += 64
        n = fc * vc * 3; pos = np.frombuffer(b, '<f4', n, o); o += n * 4; nor = np.frombuffer(b, '<f4', n, o); o += n * 4
        if tx: uv = np.frombuffer(b, '<f4', vc * 2, o).reshape(vc, 2).copy(); o += vc * 8
        idx = np.frombuffer(b, '<u4', ic, o); o += ic * 4
        if not ts or not vc or not ic: continue
        uv[:, 1] = 1 - uv[:, 1]; src = os.path.join(folder, ts[0]); fix = (tex or {}).get(ts[0])
        layer = TEX.add(size, (os.path.realpath(src), str(fix), str(gr)), lambda: fix(Image.open(src)) if callable(fix) else grade(Image.open(src), **gr))
        img = TEX.sets[size][layer]; holes = np.asarray(img.getchannel('A')).min() < 128
        mode = TEAM_MUL if callable(fix) else TEAM_MIX if props & 1 or any(q[4] for q in gr.get('paint', ())) else CUTOUT if holes else OPAQUE
        parts.append(Geo(pos.reshape(fc, vc, 3), nor.reshape(fc, vc, 3), uv, idx, layer, mode))
    return Geo.join(parts)

def quat(q):
    x, y, z, w = q; return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])

def pmd(name):
    p = 'art/meshes/' + name; p = next(c for c in (p + '.cached.pmd', p.replace('.pmd', '.dae') + '.cached.pmd', p) if c in AD_NAMES)
    b = AD.read(p); ver, _ = struct.unpack_from('<II', b, 4); o = 12; nv, = struct.unpack_from('<I', b, o); o += 4; nt = 1
    if ver >= 4: nt, = struct.unpack_from('<I', b, o); o += 4
    st = 44 + 8 * nt; f = np.frombuffer(b, np.uint8, nv * st, o).reshape(nv, st)[:, :24 + 8 * nt].copy().view('<f4'); o += nv * st
    nf, = struct.unpack_from('<I', b, o); o += 4; idx = np.frombuffer(b, '<u2', nf * 3, o).astype(np.int64); o += nf * 6
    nb, = struct.unpack_from('<I', b, o); o += 4 + nb * 28; m, = struct.unpack_from('<I', b, o); o += 4; props = {}
    for _ in range(m):
        l, = struct.unpack_from('<I', b, o); o += 4; n = b[o:o + l].decode(); o += l; v = struct.unpack_from('<7f', b, o); o += 29; props[n] = (np.array(v[:3]), quat(v[3:]))
    return f, idx, props

def ad_image(name, base='art/textures/skins/'):
    p = base + name; p = p + '.cached.dds' if p + '.cached.dds' in AD_NAMES else p
    return Image.open(io.BytesIO(AD.read(p))).convert('RGBA')

def ad(actor, size, pick=0, tex=None, skip=(), depth=0, T=np.zeros(3), R=np.eye(3), **gr):
    """0 A.D. actor: a mesh, a texture and props hung on named points."""
    root = ET.fromstring(AD.read('art/actors/' + actor + ('' if actor.endswith('.xml') else '.xml'))); mat = root.findtext('material') or ''; mesh = tx = None; hang = {}
    for g in root.findall('group'):
        vs = [v for v in g.findall('variant') if (v.get('name') or '').lower() not in ('death', 'garrisoned', 'constructed', 'attack') and v.get('frequency') != '0'] or g.findall('variant'); v = vs[pick % len(vs)]; els = list(v)
        if v.get('file'): els = list(ET.fromstring(AD.read('art/variants/' + v.get('file')))) + els
        for e in els:
            if e.tag == 'mesh': mesh = e.text.strip()
            elif e.tag == 'textures': tx = next((t.get('file') for t in e if t.get('name') == 'baseTex'), tx)
            elif e.tag == 'props':
                for q in e:
                    if q.get('actor'): hang[q.get('attachpoint')] = q.get('actor')
                    else: hang.pop(q.get('attachpoint'), None)
    if not mesh: raise KeyError(actor)
    f, idx, pts = pmd(mesh); parts = []
    if tx:
        fix = (tex or {}).get(tx); layer = TEX.add(size, (tx, str(fix), str(gr)), lambda: fix(ad_image(tx)) if callable(fix) else grade(ad_image(tx), **gr))
        mode = TEAM_MUL if fix or 'player' in mat else CUTOUT if 'trans' in mat or 'alpha' in mat else OPAQUE
        flip = np.array([1, 1, -1]); uv = f[:, 6:8].copy(); uv[:, 1] = 1 - uv[:, 1]
        parts.append(Geo((f[:, :3] @ R.T + T) * flip, (f[:, 3:6] @ R.T) * flip, uv, idx, layer, mode))
    if depth < 3:
        for at, ac in hang.items():
            if any(s in ac for s in ('fire', 'smoke', 'particle', 'garrison', 'fauna', 'units/') + tuple(skip)): continue
            t, r = pts.get(at) or pts.get('prop-' + at) or (np.zeros(3), np.eye(3))
            if at not in pts and 'prop-' + at not in pts and at != 'root': continue
            try: parts.append(ad(ac, size, pick, tex, skip, depth + 1, t @ R.T + T, R @ r, **gr))
            except (KeyError, StopIteration, ValueError, AttributeError): pass
    return Geo.join(parts)

# ---------------------------------------------------------------- the cast

MODELS = {}
def model(name, size, clips, **meta): MODELS[name] = dict(size=size, clips=clips, **meta)
F = MG + '/techs/megapack/factions/'

def unit(name, folder, clips, scale, wide=1.0, speed=1.0, **gr):
    gr = dict(dict(bright=1.22, contrast=1.12, sat=1.18, paint=((0, 0, 0, 0, 0),)), **gr); out = {}
    for clip, file in clips.items(): out[clip] = g3d(f'{F}{folder}/models/{file}.g3d', 256, **gr).move(s=(scale * wide, scale, scale * wide))
    model(name, 256, out, stride=speed)

def worker(name, folder, prefix, scale, cut='harversting_wood', mine='mining', **gr):
    unit(name, folder, {'idle': prefix + '_standing', 'walk': prefix + '_walking', 'idleGold': prefix + '_standing_loaded', 'idleWood': prefix + '_standing_loaded_wood', 'walkGold': prefix + '_walking_loaded', 'walkWood': prefix + '_walking_loaded_wood', 'chop': f'{prefix}_{cut}', 'mine': f'{prefix}_{mine}', 'build': prefix + '_building', 'attack': prefix + '_building', 'die': prefix + '_dying'}, scale, 1.12, **gr)

def basic(p, idle='_standing', walk='_walking', attack='_attacking', die='_dying'): return {'idle': p + idle, 'walk': p + walk, 'attack': p + attack, 'die': p + die}

worker('wrenchHand', 'tech/units/worker', 'worker', .5)
unit('stoker', 'tech/units/guard', basic('guard'), .52, 1.16, bright=1.35, paint=((.05, .02, .5, .27, .75), (.27, .56, .48, .94, .85), (.48, .53, .8, .67, .9), (.0, .53, .27, .72, .9), (.3, .3, .43, .44, .8), (.82, .3, .98, .44, .8), (.55, .24, .72, .32, .7)))
unit('clanktread', 'tech/units/catapult', basic('catapult'), .5, 1.0, bright=1.35)
unit('ironclad', 'tech/units/horseman', basic('horseman'), .5, 1.14, bright=1.35, paint=((.25, .58, .56, .94, .9), (.24, .1, .42, .34, .55)))
unit('ironwright', 'romans/units/general', basic('general', '_idle1', '_walk', '_attack', '_die'), .62, 1.14, bright=1.4)
worker('snarehand', 'norsemen/units/thrall', 'worker', .5, bright=1.4)
unit('ridgeLasher', 'norsemen/units/battleaxe', basic('axeman'), .54, 1.14)
unit('warYak', 'magic/units/behemoth', basic('behemoth'), .42, 1.05, bright=1.45, gamma=.75, tint=(1.0, .82, .66), mask=.7, paint=((.5, .3, .95, .5, .85),))
unit('direwolf', 'magic/units/dragon_rider', basic('drake_rider'), .5, 1.1, bright=1.3, gamma=.85, mask=.9, paint=((.14, 0, .5, .18, .9),))
unit('beastcaller', 'norsemen/units/thor', basic('thor'), .56, 1.14, bright=1.7, sat=1.2, gamma=.85, paint=((.2, .6, .5, 1, .6), (.53, .22, .83, .57, .6), (0, .3, .3, .62, .6)))
worker('larvaDrudge', 'magic/units/initiate', 'initiate', .5, 'harvesting', 'harvesting')
unit('chitinSkirmisher', 'magic/units/daemon', basic('daemon'), .56, 1.12)
unit('spinemaw', 'magic/units/summoner', basic('summoner'), .52, 1.1)
unit('carapaceTitan', 'magic/units/golem', basic('golem'), .5, 1.0, bright=1.6)
unit('genestitcher', 'magic/units/archmage', basic('archmage'), .62, 1.12, bright=1.3)
unit('summonedTurret', 'romans/units/ballista', {'idle': 'ballista_idle', 'attack': 'ballista_attack', 'die': 'ballista_die'}, .48, bright=1.45)
def rebuild_hammer(clips, size=256):
    # The clan hero's hammer head points at an empty bit of its texture.
    L = TEX.add(size, 'hammer', lambda: swatch('metal', '#c9ced8', bright=1.3))
    for g in clips:
        im = np.asarray(TEX.sets[size][g.layer[0]].convert('RGB')).astype(int).sum(-1); q = (np.mod(g.uv, 1) * (size - 1)).astype(int); dark = im[q[:, 1], q[:, 0]] < 24
        tri = dark[g.idx].all(1); v = np.unique(g.idx[tri]); g.layer[v] = L; g.mode[v] = OPAQUE; g.uv[v] = np.random.RandomState(1).rand(len(v), 2) * .6
rebuild_hammer(MODELS['beastcaller']['clips'].values())
model('stone', 256, {'idle': g3d(F + 'tech/units/catapult/models/stone_model.g3d', 256).fit(.24)})
model('arrow', 256, {'idle': g3d(F + 'romans/units/ballista/models/arrow.g3d', 256).move(s=.5)})

# ---------------------------------------------------------------- buildings

def t512(name, color, tiles, mode=OPAQUE, **g): return (TEX.add(512, ('sw', name, color, str(g)), lambda: swatch(name, color, **g)), mode, tiles)
STONE = t512('stone', '#c9c6bd', 1.5); PAVE = t512('rock', '#b9b3a6', 1.2); WOOD = t512('planks', '#a9713c', 1.6); LOG = t512('bark', '#8f6238', 1.2); BONE = t512('bone', '#f1e6c8', 1)
ROOF = t512('shingle', '#ffffff', 1.0, TEAM_MUL); TILE = t512('shingle', '#c07a4a', 1.5); IRON = t512('metal', '#7e858f', 1.6); GOLD = t512('metal', '#ffd25a', 1.4); DARK = t512('plain', '#120d0c', 1)
CLOTH = t512('cloth', '#ffffff', 1.0, TEAM_MUL); ORE = t512('rock', '#ffcf3a', 1.3, bright=1.6); GLOWT = lambda c: t512('plain', c, 1, GLOW); HIDE = t512('hide', '#a87a4c', 1.2)
for t in (ROOF, CLOTH): TEX.sets[512][t[0]].putalpha(0)

def tusks(p, spots, s=1.0):
    for x, z, h in spots: d = math.hypot(x, z) or 1; ux, uz = x / d, z / d; p.tube([(x, -.05, z), (x + ux * .26 * s, h * .45, z + uz * .26 * s), (x + ux * .1 * s, h * .85, z + uz * .1 * s), (x - ux * .16 * s, h * 1.1, z - uz * .16 * s)], .1 * s, .012, BONE); p.cyl(.115 * s, .125 * s, .13, (x, 0, z), IRON, 8)
def torch(p, x, z, h=.62): p.cyl(.03, .04, h, (x, 0, z), LOG, 6); p.cyl(.085, .05, .1, (x, h, z), IRON, 7); p.cyl(.0, .07, .2, (x, h + .08, z), GLOWT('#ffb347'), 6)
def banner(p, x, z, h, w, yaw=0): k = len(p.g); p.cyl(.028, .034, h, (0, 0, 0), LOG, 6); p.box((w, h * .46, .025), (w / 2 + .02, h * .7, 0), CLOTH); p.cyl(0, .05, .1, (0, h, 0), GOLD, 6); [g.move((x, 0, z), (0, yaw, 0)) for g in p.g[k:]]
def steps(p, r, h, at=(0, 0, 0), n=3, sides=8, tex=None):
    for i in range(n): p.cyl(r * (1 - i * .15) * .97, r * (1 - i * .15), h / n, (at[0], at[1] + i * h / n, at[2]), tex or STONE, sides, (0, math.pi / 8, 0), PAVE)

def with_parts(geo, build): p = Parts(); build(p); return Geo.join([geo, p.done()])

fort = ad('structures/gauls/fortress', 512, tex={'structural/gaul_tile_mossy.png': lambda im: all_team(grade(im, bright=2.2, sat=0, contrast=1.3))}, bright=1.3, contrast=1.0, sat=.62, gamma=.8, tint=(1.0, .98, .93)).fit(2.95)
model('cogforge:foundry', 512, {'idle': with_parts(fort, lambda p: (banner(p, -.72, 1.5, 1.35, .34), banner(p, .72, 1.5, 1.35, -.34)))}, lights=[[0, .7, 1.6, 1.6], [-.8, 1.2, .9, .8], [.8, 1.2, .9, .8]])
def brick(im, *paint):
    # Pale dressed stone from the dark original, roof tiles left to the owner's colour.
    im = im.convert('RGBA'); im.putalpha(255); return grade(im, bright=1.2, contrast=.85, sat=.6, gamma=.55, tint=(1.0, .97, .9), paint=paint, soft=.5)
bar = g3d(F + 'tech/units/barracks/models/barracks.g3d', 512, tex={'texture_barracks.png': lambda im: brick(im, (.36, 0, .74, .42, 1))}).fit(1.95)
model('cogforge:barracks', 512, {'idle': bar}, lights=[[0, .5, 1.1, 1.2]])
def cog_altar(p):
    steps(p, .98, .36); p.box((.5, .02, 1.0), (0, .3, .55), CLOTH, (.36, 0, 0))
    for x in (-.7, .7): p.box((.2, 1.05, .2), (x, .75, -.38), STONE, top=(.86, .86)); p.box((.3, .1, .3), (x, 1.32, -.38), STONE); p.cyl(.105, .105, .16, (x, .8, -.38), CLOTH, 8); p.cyl(.1, .06, .1, (x, 1.36, -.38), IRON, 8); p.cyl(0, .08, .26, (x, 1.44, -.38), GLOWT('#ffb347'), 7)
def opaque(im, tint): x = np.asarray(im.convert('RGB')).astype(np.float32) * np.array(tint, np.float32); return Image.fromarray(np.clip(x, 0, 255).astype(np.uint8)).convert('RGBA')
def gilded(im): return opaque(grade(im, bright=2.1, contrast=1.25, sat=0), (1.0, .84, .46))
def stat(path, frame, h, at, fix):
    g = g3d(path, 512, tex={os.path.basename(t): fix for t in glob.glob(os.path.dirname(path) + '/*.png')}); g.pos = g.pos[frame:frame + 1]; g.nor = g.nor[frame:frame + 1]; g.mode[:] = OPAQUE; lo, hi = g.bounds(); s = h / (hi[1] - lo[1]); return g.move((0, -lo[1], 0)).move(at, s=s)
model('cogforge:heroAltar', 512, {'idle': with_parts(stat(F + 'romans/units/general/models/general_idle1.g3d', 0, 1.25, (0, .36, -.12), gilded), cog_altar)}, lights=[[0, 1.0, .5, 1.4]])

CELT = dict(bright=1.4, contrast=1.12, sat=1.05, tint=(1.0, .86, .72))
hall = ad('structures/gauls/civic_centre', 512, skip=('siege',), **CELT).fit(2.75, trim=.985)
def clan_hall(p): tusks(p, [(-1.25, 1.1, 1.0), (1.25, 1.1, 1.0), (-1.38, -.1, .85), (1.38, -.1, .85), (-1.15, -1.2, .9), (1.15, -1.2, .9)], 1.0); torch(p, -.62, 1.42); torch(p, .62, 1.42); banner(p, -.95, 1.36, 1.5, .36, -.2); banner(p, .95, 1.36, 1.5, -.36, .2)
model('thornback:campfireHearth', 512, {'idle': with_parts(hall, clan_hall)}, lights=[[0, .7, 1.5, 1.7], [-.9, .8, .8, .7], [.9, .8, .8, .7]])
cb = ad('structures/celts/barracks', 512, skip=('siege',), **CELT).fit(1.9, trim=.985)
def clan_barracks(p): tusks(p, [(-.88, .78, .68), (.88, .78, .68), (-.92, -.75, .68), (.92, -.75, .68)], .72); banner(p, .55, .9, 1.25, .3); torch(p, -.5, .92, .5)
model('thornback:barracks', 512, {'idle': with_parts(cb, clan_barracks)}, lights=[[0, .5, 1, 1.2]])
def clan_altar(p):
    steps(p, .97, .3, n=2, sides=9, tex=t512('rock', '#a08f78', 1.1)); tusks(p, [(-.72, .4, 1.15), (.72, .4, 1.15), (-.62, -.55, 1.35), (.62, -.55, 1.35)], .95); torch(p, -.4, .72, .55); torch(p, .4, .72, .55); p.box((.62, .02, .5), (0, .31, .45), CLOTH)
chief = stat(F + 'norsemen/units/thor/models/thor_standing.g3d', 0, 1.35, (0, .3, -.12), lambda im: opaque(grade(im, bright=2.6, contrast=1.1, sat=0), (.86, .82, .76))); rebuild_hammer([chief], 512)
model('thornback:heroAltar', 512, {'idle': with_parts(chief, clan_altar)}, lights=[[0, .9, .6, 1.4]])

DARKG = dict(bright=1.3, contrast=1.05, sat=.8, gamma=.68, tint=(.98, .9, 1.1), soft=.6)
def vh(file, w, *paint): return g3d(F + 'magic/units/' + file, 512, **DARKG, paint=paint or ((0, 0, 0, 0, 0),)).fit(w)
def fires(spots, c='#b26bff'):
    def f(p):
        for x, z, h in spots: p.cyl(.07, .1, h, (x, 0, z), t512('rock', '#8c7a86', 1.4), 6); p.cyl(.11, .07, .1, (x, h, z), IRON, 7); p.cyl(0, .085, .26, (x, h + .08, z), GLOWT(c), 6)
    return f
model('vharn:hiveCore', 512, {'idle': with_parts(vh('mage_tower/models/mage_tower.g3d', 2.75, (0, .02, .48, .98, .62)), fires([(-.75, 1.35, .5), (.75, 1.35, .5)]))}, lights=[[0, .8, 1.5, 1.6]])
model('vharn:barracks', 512, {'idle': with_parts(vh('summoner_guild/models/summoner_guild.g3d', 1.85, (0, 0, .72, .38, .5)), fires([(-.55, .9, .4), (.55, .9, .4)]))}, lights=[[0, .6, 1, 1.2]])
def dark_altar(p): steps(p, .98, .22, n=2, sides=8, tex=t512('rock', '#83727e', 1.1)); fires([(-.72, .5, .55), (.72, .5, .55), (-.72, -.5, .55), (.72, -.5, .55)])(p)
model('vharn:heroAltar', 512, {'idle': with_parts(vh('energy_source/models/energy_source.g3d', 1.35, (0, .55, .48, 1, 1)).move((0, .2, 0)), dark_altar)}, lights=[[0, 1.0, .4, 1.6]])

model('site', 512, {'idle': g3d(F + 'norsemen/units/blacksmith/models/blacksmith_construction.g3d', 512, bright=1.4).fit(1.0)})
def scaffold(p):
    # Unit cube of poles and planks; stretched over whatever is being built.
    for x in (-.5, 0, .5):
        for z in (-.5, .5): p.cyl(.017, .02, 1, (x, 0, z), LOG, 5); p.cyl(.017, .02, 1, (z, 0, x), LOG, 5)
    for y in (.34, .7):
        for s in (-.5, .5): p.box((1.08, .018, .018), (0, y, s * 1.03), LOG); p.box((.018, .018, 1.08), (s * 1.03, y, 0), LOG); p.box((.7, .012, .09), (s * .25, y + .015, s * .95), WOOD); p.box((.09, .012, .7), (s * .95, y + .015, -s * .25), WOOD)
model('scaffold', 512, {'idle': (lambda p: (scaffold(p), p.done())[1])(Parts())})
def rubble(seed):
    r = np.random.RandomState(seed); p = Parts()
    for i in range(26): a, d, s = r.rand() * 6.28, .47 * math.sqrt(r.rand()), .03 + r.rand() * .06; at = (math.cos(a) * d, s * .3, math.sin(a) * d); (p.box((.24 + r.rand() * .2, .03, .05), (at[0], .04 + r.rand() * .05, at[2]), WOOD, (r.rand() * .5, a, r.rand() * .4)) if i % 3 == 0 else p.box((s * 1.6, s * 1.2, s * 1.4), at, PAVE, (r.rand(), a, r.rand()), (.7, .8)))
    return p.done()
model('rubble', 512, {'idle': rubble(3)})

# ---------------------------------------------------------------- nature

LEAF = dict(bright=1.25, contrast=1.15, sat=1.25, tint=(.82, 1.08, .72))
def tree(name, actor, pick, width, **g):
    t = ad('flora/trees/' + actor, 512, pick, **dict(LEAF, **g)); t.mode[:] = CUTOUT; model(name, 512, {'idle': t.fit(width, trim=.97)})
tree('treeA', 'oak_large', 0, 1.75); tree('treeB', 'oak_large', 1, 1.65); tree('treeC', 'pine', 0, 1.5, bright=1.5); tree('treeD', 'pine', 1, 1.55, bright=1.5); tree('treeE', 'european_beech', 0, 1.35)
rock = lambda f, w, **g: g3d(MG + '/tilesets/' + f, 512, **dict(dict(bright=1.35, contrast=1.15, sat=.9), **g)).fit(w)
model('cragA', 512, {'idle': ad('geology/stonemine_alpine_round', 512, 0, bright=1.35, contrast=1.2).fit(1.5)}); model('cragB', 512, {'idle': ad('geology/stonemine_temperate_quarry', 512, 0, bright=1.25, contrast=1.15, sat=.7).fit(1.35)})
def mine(p):
    # Timbered adit with a shingled roof, ore crates and a log kerb.
    p.box((.62, .62, .4), (-.22, .31, .74), DARK, top=(.9, 1))
    for x in (-.52, .08):
        for z in (.62, 1.0): p.box((.1, .74, .1), (x, .37, z), LOG)
    p.box((.74, .1, .1), (-.22, .74, 1.0), LOG); p.gable(.66, .62, .34, (-.22, .76, .78), TILE, WOOD, .1); p.box((.5, .05, .8), (-.22, .03, 1.02), WOOD, (.05, 0, 0))
    for x in (-.32, -.12): p.box((.025, .03, .8), (x, .07, 1.02), IRON, (.05, 0, 0))
    for x, z, s, a in ((.38, .86, .3, .15), (.68, .62, .32, -.2), (.7, .98, .26, .4)): p.box((s, s * .8, s), (x, s * .4, z), WOOD, (0, a, 0), (1.08, 1.08)); p.cyl(0, s * .55, s * .62, (x, s * .78, z), ORE, 6)
    for i in range(9): a = .25 + i / 8 * (math.pi - .5); x, z = math.cos(a) * 1.12, math.sin(a) * 1.14; (abs(x + .22) > .3) and p.cyl(.085, .1, .2 + (i % 2) * .08, (x, 0, z), LOG, 7)
model('mine', 512, {'idle': with_parts(rock('spring/models/big_stone.g3d', 1.95, bright=1.45, sat=.35).move((0, -.08, -.18), s=(1, .92, .92)), mine)})
for n, a, w in (('grassA', 'props/flora/grass_soft_small_tall', .8), ('grassB', 'props/flora/grass_leafy', .7), ('bushA', 'props/flora/bush_tempe_me_lush', .9), ('ferns', 'props/flora/ferns', .9), ('reeds', 'props/flora/reeds_pond_lush_a', .9), ('flowers', 'props/flora/grass_field_bloom_short', .9)):
    try: g = ad(a, 512, 0, **LEAF); g.mode[:] = CUTOUT; model(n, 512, {'idle': g.fit(w)})
    except Exception as e: print('missing', n, repr(e)[:90])

# ---------------------------------------------------------------- write

def octa(n):
    n = np.nan_to_num(n); n = n / np.maximum(1e-6, np.abs(n).sum(-1, keepdims=True)); x, y, z = n[..., 0], n[..., 1], n[..., 2]; w = z < 0
    X = np.where(w, (1 - np.abs(y)) * np.where(x >= 0, 1, -1), x); Y = np.where(w, (1 - np.abs(x)) * np.where(y >= 0, 1, -1), y)
    return np.stack([np.round((X * .5 + .5) * 255), np.round((Y * .5 + .5) * 255)], -1).astype(np.uint8)

blob = bytearray(); head = {'tex': {}, 'ground': {}, 'icons': {}, 'models': {}}
def put(b):
    while len(blob) % 4: blob.append(0)
    o = len(blob); blob.extend(b); return o
os.makedirs(os.path.join(OUT, 'img'), exist_ok=True)
for old in glob.glob(os.path.join(OUT, 'img', '*.webp')): os.remove(old)
def webp(im, q, name): im.save(os.path.join(OUT, 'img', name + '.webp'), 'WEBP', quality=q, method=6); return name
def bleed(im):
    """Fills colour under transparent texels so mip levels don't go black."""
    a = np.asarray(im.getchannel('A')); x = np.asarray(im.convert('RGB')).astype(np.float32); m = (a > 100).astype(np.float32); 
    if m.mean() > .97 or m.mean() < .02: return im.convert('RGB')
    acc = x * m[..., None]; w = m.copy(); out = x.copy(); filled = m > 0
    for r in (2, 6, 18, 60):
        k = Image.fromarray((w * 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(r)); kw = np.asarray(k).astype(np.float32) / 255
        c = np.stack([np.asarray(Image.fromarray(acc[..., i].astype(np.uint8)).filter(ImageFilter.BoxBlur(r))).astype(np.float32) for i in range(3)], -1)
        ok = (kw > .02) & ~filled; out[ok] = (c / np.maximum(kw, .02)[..., None])[ok]; filled |= ok
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))
for size, ims in TEX.sets.items():
    L = []
    for i, im in enumerate(ims):
        a = im.getchannel('A'); has = np.asarray(a).min() < 250; L.append([webp(bleed(im) if has else im.convert('RGB'), 82, f't{size}-{i}'), webp(a.convert('RGB'), 60, f't{size}-{i}a') if has else None])
    head['tex'][str(size)] = L
G = 'art/textures/terrain/types/'
for n, f, g in (('grass', 'temp_grass_clovers_2.png', dict(bright=1.0, contrast=1.05, sat=1.12, tint=(.86, 1.0, .72))), ('grass2', 'temp_grass_long.png', dict(bright=.85, contrast=1.0, sat=1.1, tint=(.8, .95, .7))), ('dirt', 'temperate/mud_01.png', dict(bright=.86, contrast=1.12, sat=1.0, tint=(1.0, .93, .84))), ('rock', 'temp_cliff_c.png', dict(bright=.88, contrast=1.05, sat=.7, tint=(1.0, .95, .88))), ('pave', 'temperate/paving_001.png', dict(bright=.98, contrast=1.15, sat=.75, tint=(1.0, .96, .9))), ('forest', 'temperate/forestfloor_003.png', dict(bright=1.05, sat=.9))):
    head['ground'][n] = webp(grade(ad_image(f, G), **g).convert('RGB').resize((512, 512), Image.LANCZOS), 80, 'ground-' + n)
def icon(name, path):
    head['icons'][name] = webp(Image.open(path).convert('RGB').resize((64, 64), Image.LANCZOS), 82, 'icon-' + name)
ICONS = dict(
    wrenchHand='tech/units/worker/images/worker', stoker='tech/units/guard/images/guard', clanktread='tech/units/catapult/images/catapult', ironclad='tech/units/horseman/images/horseman', ironwright='romans/units/general/images/guard',
    snarehand='norsemen/units/thrall/images/thrull', ridgeLasher='norsemen/units/battleaxe/images/battleaxe', warYak='magic/units/behemoth/images/behemoth', direwolf='magic/units/dragon_rider/images/drake_rider', beastcaller='norsemen/units/thor/images/thor',
    larvaDrudge='magic/units/initiate/images/initiate', chitinSkirmisher='magic/units/daemon/images/daemon', spinemaw='magic/units/summoner/images/summoner', carapaceTitan='magic/units/golem/images/golem', genestitcher='magic/units/archmage/images/archmage', summonedTurret='romans/units/ballista/images/air_ballista',
    move='magic/units/archmage/images/magic_move', stop='magic/units/archmage/images/magic_stop', hold='magic/units/archmage/images/magic_hold', cancel='magic/units/archmage/images/magic_cancel', attack='tech/units/swordman/images/swordman_attack', axe='norsemen/units/battleaxe/images/*attack*', repair='tech/units/worker/images/worker_repair', build='tech/units/worker/images/worker_build_basic', mine='tech/units/worker/images/worker_mine', harvest='tech/units/worker/images/worker_harvest_wood', shield='magic/units/summoner/images/summoner_armor', heal='tech/units/technician/images/technician_heal',
    bolt='magic/units/battlemage/images/battlemage_fire_bolt', nova='magic/units/archmage/images/archmage_ice_nova', fire='magic/units/archmage/images/archmage_static_fire', claw='magic/units/behemoth/images/behemoth_attack', breath='magic/units/dragon/images/*attack*', berserk='norsemen/units/battleaxe_berserk/images/*', gold='../resources/gold/images/gold', lumber='../resources/wood/images/wood', food='../resources/food/images/food', arrow='tech/units/archer/images/archer_attack')
for n, u in ICONS.items():
    hits = [h for h in sorted(glob.glob(F + u + '.*')) if h[-3:] in ('bmp', 'jpg', 'png')]
    icon(n, hits[0]) if hits else print('no icon', n)
total = 0
for name, m in MODELS.items():
    clips = {}
    for c, g in m['clips'].items():
        lo, hi = g.bounds(); ext = np.maximum(hi - lo, 1e-4); q = np.round((g.pos - lo) / ext * 65535).astype('<u2'); assert len(g.uv) < 65536; total += g.pos.shape[0] * g.pos.shape[1]
        clips[c] = dict(f=int(g.pos.shape[0]), v=len(g.uv), i=int(g.idx.size), idx=put(g.idx.astype('<u2').tobytes()), uv=put(np.clip(np.round(g.uv * 2048), -32767, 32767).astype('<i2').tobytes()), at=put(np.stack([g.layer, g.mode], -1).tobytes()), pos=put(q.tobytes()), nor=put(octa(g.nor).tobytes()), lo=[round(float(x), 4) for x in lo], ext=[round(float(x), 4) for x in ext])
    d = dict(size=m['size'], clips=clips); [d.__setitem__(k, v) for k, v in m.items() if k not in ('size', 'clips')]; head['models'][name] = d
with open(os.path.join(OUT, 'models.bin'), 'wb') as f: f.write(blob)
with open(os.path.join(OUT, 'world.json'), 'w') as f: json.dump(head, f, separators=(',', ':'))
print(f"{len(MODELS)} models, {total} vertex-frames, layers {[len(v) for v in TEX.sets.values()]}, models {len(blob)/1e6:.1f} MB")
for n in head['models']: c = head['models'][n]['clips']; k = c['idle']; print(f"  {n:28s} tris {k['i']//3:5d} size {k['ext']}", end='\n')
