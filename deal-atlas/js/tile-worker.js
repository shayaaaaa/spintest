// Turns a baked tile into GPU-ready arrays. Runs off the main thread.
import earcut from './lib/earcut.js';
import { load, starts, usePacks } from './decode.js';

const HOUSE = 1, APT = 2, RETAIL = 3, OFFICE = 4, INDUSTRIAL = 5, CIVIC = 6, SHED = 7, FARM = 8, CANOPY = 9;
const ROAD_W = [0, 15, 14, 12.5, 11, 9.5, 8, 5, 5, 2, 3.2, 7];
const WALL = 0, FLAT = 1, PITCH = 2, BOX = 3;

const rng = seed => { let a = seed | 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };

class Mesh {                        // growable interleaved-by-attribute vertex store
  constructor() { this.p = []; this.n = []; this.u = []; this.q = []; this.i = []; this.v = 0; }
  vert(x, y, z, face, nx, ny, nz, seed, u, v, len, h, lot, kind) {
    this.p.push(x, y, z, face); this.n.push(nx, ny, nz, seed); this.u.push(u, v, len, h); this.q.push(lot, kind); return this.v++;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  out() { return { p: new Int16Array(this.p), n: new Int8Array(this.n), u: new Uint16Array(this.u), q: new Uint16Array(this.q), i: this.v > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i) }; }
}
const clampI = (v) => v < -32767 ? -32767 : v > 32767 ? 32767 : v | 0;

function inside(px, py, xy, a, n) {
  let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xy[a + i * 2], yi = xy[a + i * 2 + 1], xj = xy[a + j * 2], yj = xy[a + j * 2 + 1];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function edgeDist(px, py, xy, a, n) {
  let m = 1e9;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = xy[a + j * 2], ay = xy[a + j * 2 + 1], bx = xy[a + i * 2] - ax, by = xy[a + i * 2 + 1] - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / (bx * bx + by * by || 1)));
    m = Math.min(m, Math.hypot(px - ax - t * bx, py - ay - t * by));
  }
  return m;
}
function axis(xy, a, n) {           // oriented box along the longest edge, in tile units
  let best = 0, ux = 1, uy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dx = xy[a + i * 2] - xy[a + j * 2], dy = xy[a + i * 2 + 1] - xy[a + j * 2 + 1], l = Math.hypot(dx, dy);
    if (l > best) { best = l; ux = dx / l; uy = dy / l; }
  }
  let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
  for (let i = 0; i < n; i++) {
    const x = xy[a + i * 2], y = xy[a + i * 2 + 1], s = x * ux + y * uy, t = -x * uy + y * ux;
    a0 = Math.min(a0, s); a1 = Math.max(a1, s); b0 = Math.min(b0, t); b1 = Math.max(b1, t);
  }
  return { ux, uy, a0, a1, b0, b1 };
}
const area2 = (xy, a, n) => { let s = 0; for (let i = 0, j = n - 1; i < n; j = i++) s += xy[a + j * 2] * xy[a + i * 2 + 1] - xy[a + i * 2] * xy[a + j * 2 + 1]; return s; };

function building(m, det, xy, a, n, hq, kind, lot, seed, Q, floors, detail) {
  const A = area2(xy, a, n), ccw = A > 0, sqm = Math.abs(A) / 2 / Q / Q, S = (seed % 255) - 127, K = kind | Math.min(floors, 255) << 8;
  let eave = hq, box = null;
  if (detail && (kind === HOUSE || (kind === 0 && sqm < 420)) && hq < 12 * Q && sqm < 600) {
    box = axis(xy, a, n);
    const ba = (box.a1 - box.a0) * (box.b1 - box.b0) / Q / Q;
    if (sqm / ba < .7) box = null; else eave = Math.max(hq * .66, hq - Math.min(box.a1 - box.a0, box.b1 - box.b0) * .32) | 0;
  }
  for (let i = 0; i < n; i++) {
    const j = ccw ? i : n - 1 - i, k = ccw ? (i + 1) % n : (n - 2 - i + n) % n;
    const x0 = xy[a + j * 2], y0 = xy[a + j * 2 + 1], x1 = xy[a + k * 2], y1 = xy[a + k * 2 + 1];
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy); if (l < 2) continue;
    const nx = dy / l * 127, nz = dx / l * 127, L = Math.min(65535, l / Q * 10), H = eave / Q * 10;
    const b0 = kind === CANOPY ? eave - Q * .7 : 0;
    const p = m.vert(x0, b0, -y0, WALL, nx, 0, nz, S, 0, b0 / Q * 10, L, H, lot, K), q = m.vert(x1, b0, -y1, WALL, nx, 0, nz, S, L, b0 / Q * 10, L, H, lot, K);
    m.quad(p, q, m.vert(x1, eave, -y1, WALL, nx, 0, nz, S, L, H, L, H, lot, K), m.vert(x0, eave, -y0, WALL, nx, 0, nz, S, 0, H, L, H, lot, K));
  }
  if (box) {
    const o = .35 * Q, { ux, uy } = box; let { a0, a1, b0, b1 } = box;
    let sx = ux, sy = uy;
    if (a1 - a0 < b1 - b0) { [a0, a1, b0, b1] = [b0, b1, -a1, -a0]; sx = -uy; sy = ux; }
    a0 -= o; a1 += o; b0 -= o; b1 += o;
    const mid = (b0 + b1) / 2, hw = (b1 - b0) / 2, hip = seed % 3 ? Math.min(hw * .9, (a1 - a0) / 2 - 1) : 0;
    const P = (s, t, h) => [clampI(s * sx - t * sy), h, clampI(-(s * sy + t * sx))];
    const c = [P(a0, b0, eave), P(a1, b0, eave), P(a1, b1, eave), P(a0, b1, eave), P(a0 + hip, mid, hq), P(a1 - hip, mid, hq)];
    const face = (...ids) => {
      const [p, q, r] = ids.map(i => c[i]);
      const ax = q[0] - p[0], ay = q[1] - p[1], az = q[2] - p[2], bx = r[0] - p[0], by = r[1] - p[1], bz = r[2] - p[2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const l = Math.hypot(nx, ny, nz) || 1;
      const v = ids.map(i => m.vert(...c[i], PITCH, nx / l * 127, ny / l * 127, nz / l * 127, S, 0, 0, 0, 0, lot, K));
      for (let i = 2; i < v.length; i++) m.i.push(v[0], v[i - 1], v[i]);
    };
    face(0, 1, 5, 4); face(2, 3, 4, 5); face(1, 2, 5); face(3, 0, 4);
    return;
  }
  const ring = []; for (let i = 0; i < n * 2; i++) ring.push(xy[a + i]);
  const base = m.v;
  for (let i = 0; i < n; i++) m.vert(ring[i * 2], hq, -ring[i * 2 + 1], FLAT, 0, 127, 0, S, 0, 0, 0, 0, lot, K);
  const t = earcut(ring);
  for (let i = 0; i < t.length; i += 3) m.i.push(base + t[i], base + t[i + 1], base + t[i + 2]);
  if (!detail || sqm < 190 || kind === SHED || kind === CANOPY || kind === FARM) return;
  const R = rng(seed), b = axis(xy, a, n), cnt = Math.min(14, Math.round(sqm / (kind === INDUSTRIAL ? 420 : 210)) + 1);
  for (let c = 0; c < cnt; c++) {
    const s = b.a0 + (b.a1 - b.a0) * (.08 + .84 * R()), q = b.b0 + (b.b1 - b.b0) * (.1 + .8 * R());
    const px = s * b.ux - q * b.uy, py = s * b.uy + q * b.ux;
    const w = (.9 + R() * 1.3) * Q * (c === 0 && sqm > 500 ? 1.9 : 1), d = (.7 + R() * 1) * Q * (c === 0 && sqm > 500 ? 1.7 : 1), h = (.8 + R() * 1) * Q * (c === 0 && sqm > 500 ? 1.9 : 1);
    if (!inside(px, py, xy, a, n) || edgeDist(px, py, xy, a, n) < Math.hypot(w, d) + 6) continue;
    cube(det, px, py, hq, w, d, h, b.ux, b.uy, BOX, S, lot, K);
  }
}
function cube(m, px, py, y, w, d, h, ux, uy, face, S, lot, K) {
  const C = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([s, t]) => [px + s * ux - t * uy, py + s * uy + t * ux]);
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = C[i], [x1, y1] = C[(i + 1) % 4], l = Math.hypot(x1 - x0, y1 - y0), nx = (y1 - y0) / l * 127, nz = (x1 - x0) / l * 127;
    m.quad(m.vert(x0, y, -y0, face, nx, 0, nz, S, 0, 0, 0, 0, lot, K), m.vert(x1, y, -y1, face, nx, 0, nz, S, 0, 0, 0, 0, lot, K), m.vert(x1, y + h, -y1, face, nx, 0, nz, S, 0, 0, 0, 0, lot, K), m.vert(x0, y + h, -y0, face, nx, 0, nz, S, 0, 0, 0, 0, lot, K));
  }
  const t = C.map(([x, z]) => m.vert(x, y + h, -z, face, 0, 127, 0, S, 0, 0, 0, 0, lot, K)); m.quad(t[0], t[1], t[2], t[3]);
}

function ground(t, want) {          // flat polygons: position + kind
  const ps = starts(t.ar), pos = [], idx = [], kind = []; let v = 0, c = 0, r = 0;
  for (let i = 0; i < t.ak.length; i++) {
    const ring = [], holes = [];
    for (let k = 0; k < t.ar[i]; k++, r++) { if (k) holes.push(ring.length / 2); for (let j = 0; j < t.an[r] * 2; j++) ring.push(t.axy[c++]); }
    if (!want(t.ak[i])) continue;
    const e = earcut(ring, holes);
    for (let j = 0; j < ring.length; j += 2) { pos.push(ring[j], -ring[j + 1]); kind.push(t.ak[i]); }
    for (let j = 0; j < e.length; j += 3) idx.push(v + e[j], v + e[j + 1], v + e[j + 2]);
    v += ring.length / 2;
  }
  return { p: new Int16Array(pos), k: new Uint8Array(kind), i: v > 65535 ? new Uint32Array(idx) : new Uint16Array(idx) };
}

function roads(t, Q) {              // strips carrying centre, sideways direction and distance along
  const pos = [], dir = [], inf = [], idx = []; let v = 0, c = 0;
  const add = (x, y, dx, dy, side, along, k, len) => { pos.push(x, -y); dir.push(dx, -dy); inf.push(side, along, k, len); return v++; };
  for (let i = 0; i < t.rk.length; i++) {
    const n = t.rn[i], k = t.rk[i], P = []; let L = 0;
    for (let j = 0; j < n; j++, c += 2) { const x = t.rxy[c], y = t.rxy[c + 1]; if (!j || x !== P[P.length - 1][0] || y !== P[P.length - 1][1]) P.push([x, y]); }
    if (P.length < 2) continue;
    for (let j = 1; j < P.length; j++) L += Math.hypot(P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]) / Q;
    let s = 0, pl, pr;
    for (let j = 0; j < P.length; j++) {
      const a = P[Math.max(0, j - 1)], b = P[j], d = P[Math.min(P.length - 1, j + 1)];
      const n1 = nrm(a, b), n2 = nrm(b, d), u = n1 || n2, w = n2 || n1;
      let mx = u[0] + w[0], my = u[1] + w[1]; const ml = Math.hypot(mx, my);
      if (ml < .2) { mx = u[0]; my = u[1]; } else { const f = Math.min(1.6, 2 / ml) / ml; mx *= f; my *= f; }
      if (j) s += Math.hypot(b[0] - a[0], b[1] - a[1]) / Q;
      const l = add(b[0], b[1], mx, my, 1, s, k, L), r = add(b[0], b[1], -mx, -my, -1, s, k, L);
      if (j) idx.push(pl, pr, r, pl, r, l);
      pl = l; pr = r;
      if (k <= 7 && (j === 0 || j === P.length - 1)) {                // round cap closes the gap at junctions
        const e = j === 0 ? -1 : 1, tx = u[1] * e, ty = -u[0] * e, hub = add(b[0], b[1], 0, 0, 2, s, k, L); let prev = -1;
        for (let q = 0; q <= 6; q++) { const g = Math.PI * q / 6, cx = u[0] * Math.cos(g) + tx * Math.sin(g), cy = u[1] * Math.cos(g) + ty * Math.sin(g), id = add(b[0], b[1], cx, cy, 2, s, k, L); if (q) e > 0 ? idx.push(hub, id, prev) : idx.push(hub, prev, id); prev = id; }
      }
    }
  }
  function nrm(a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); return l ? [-dy / l, dx / l] : null; }
  return { p: new Int16Array(pos), d: new Float32Array(dir), f: new Float32Array(inf), i: v > 65535 ? new Uint32Array(idx) : new Uint16Array(idx) };
}

function lots(t) {
  const s = starts(t.pn, 2), pos = [], idx = [], lot = [], info = []; let v = 0;
  for (let i = 0; i < t.pn.length; i++) {
    const ring = Array.from(t.pxy.subarray(s[i], s[i + 1])), e = earcut(ring);
    for (let j = 0; j < ring.length; j += 2) { pos.push(ring[j], -ring[j + 1]); lot.push(i, t.use[i]); }
    for (let j = 0; j < e.length; j += 3) idx.push(v + e[j], v + e[j + 1], v + e[j + 2]);
    v += ring.length / 2;
  }
  return { p: new Int16Array(pos), q: new Uint16Array(lot), i: v > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), s };
}

const pip = (x, y, s, i, t) => inside(x, y, t.pxy, s[i], t.pn[i]);

function scatter(t, Q, size, B, ls, budget) {
  const R = rng(t.m.x * 7919 + t.m.y * 104729), S = size * Q, G = 64, cell = S / G;
  const grid = Array.from({ length: G * G }, () => []), rg = Array.from({ length: G * G }, () => []);
  const put = (g, x0, y0, x1, y1, v) => { for (let a = Math.max(0, x0 / cell | 0); a <= Math.min(G - 1, x1 / cell | 0); a++) for (let b = Math.max(0, y0 / cell | 0); b <= Math.min(G - 1, y1 / cell | 0); b++) g[b * G + a].push(v); };
  B.forEach((b, i) => put(grid, b[3], b[4], b[5], b[6], i));
  const hit = (x, y, m) => { const g = grid[(y / cell | 0) * G + (x / cell | 0)]; if (!g) return true; for (const i of g) { const b = B[i]; if (x > b[3] - m && x < b[5] + m && y > b[4] - m && y < b[6] + m && (inside(x, y, t.bxy, b[0], b[1]) || edgeDist(x, y, t.bxy, b[0], b[1]) < m)) return true; } return false; };
  const segs = []; let c = 0;
  for (let i = 0; i < t.rk.length; i++) { const n = t.rn[i]; if (t.rk[i] <= 7) for (let j = 0; j < n - 1; j++) { const a = c + j * 2, s = [t.rxy[a], t.rxy[a + 1], t.rxy[a + 2], t.rxy[a + 3], ROAD_W[t.rk[i]] / 2 * Q, t.rk[i], j === 0, j === n - 2]; segs.push(s); const m = s[4] + 6 * Q; put(rg, Math.min(s[0], s[2]) - m, Math.min(s[1], s[3]) - m, Math.max(s[0], s[2]) + m, Math.max(s[1], s[3]) + m, segs.length - 1); } c += n * 2; }
  const road = (x, y, m) => { const g = rg[(y / cell | 0) * G + (x / cell | 0)]; if (g) for (const i of g) { const s = segs[i], dx = s[2] - s[0], dy = s[3] - s[1], q = Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / (dx * dx + dy * dy || 1))); if (Math.hypot(x - s[0] - q * dx, y - s[1] - q * dy) < s[4] + m) return true; } return false; };
  const ok = (x, y) => x > 0 && y > 0 && x < S && y < S;
  const trees = [], cars = [], marks = [];
  const tree = (x, y, k) => { if (trees.length < budget * 3) trees.push(x, -y, k); };
  for (let i = 0; i < t.txy.length && trees.length < budget * 2; i += 2) if (ok(t.txy[i], t.txy[i + 1])) tree(t.txy[i], t.txy[i + 1], .7 + R() * .7);
  for (const s of segs) {           // boulevard trees and kerbside cars
    const dx = s[2] - s[0], dy = s[3] - s[1], l = Math.hypot(dx, dy); if (l < 8 * Q || s[5] < 3) continue;
    const ux = dx / l, uy = dy / l, k = s[5];
    if (k <= 6) for (let d = 9 * Q + R() * 9 * Q; d < l - 7 * Q; d += (11 + R() * 9) * Q) for (const e of [-1, 1]) {
      const o = (s[4] + 2.6 * Q) * e, x = s[0] + ux * d - uy * o, y = s[1] + uy * d + ux * o;
      if (R() < .62 && ok(x, y) && !hit(x, y, 1.5 * Q) && !road(x, y, 1.2 * Q)) tree(x, y, .6 + R() * .6);
    }
    if (k === 6 || k === 5) for (let d = 10 * Q; d < l - 9 * Q; d += 6.4 * Q) for (const e of [-1, 1]) if (R() < .24) {
      const o = (s[4] - 1.1 * Q) * e, x = s[0] + ux * d - uy * o, y = s[1] + uy * d + ux * o;
      if (ok(x, y)) cars.push(x, -y, Math.atan2(uy, ux), R());
    }
  }
  const stalls = (xy, a, n, clear) => {
    const b = axis(xy, a, n), sw = 2.7 * Q, sd = 5.2 * Q, pitch = 2 * sd + 6.6 * Q;
    for (let u = b.b0 + 1.2 * Q; u < b.b1 - sd; u += pitch) for (const row of [0, 1]) for (let s = b.a0 + sw; s < b.a1 - sw; s += sw) {
      const q = u + (row + .5) * sd, x = s * b.ux - q * b.uy, y = s * b.uy + q * b.ux;
      if (!ok(x, y) || marks.length > 24000 || !inside(x, y, xy, a, n) || edgeDist(x, y, xy, a, n) < 1.6 * Q || (clear && (hit(x, y, 3.4 * Q) || road(x, y, 1.5 * Q)))) continue;
      const h = Math.atan2(b.ux, -b.uy); marks.push(x, -y, h);
      if (R() < .46) cars.push(x, -y, h, R());
    }
  };
  let r = 0; c = 0;
  for (let i = 0; i < t.ak.length; i++) {
    const a0 = c, n0 = t.an[r]; for (let k = 0; k < t.ar[i]; k++) c += t.an[r++] * 2;
    const k = t.ak[i];
    if (k === 6) stalls(t.axy, a0, n0, true);
    else if (k === 3 || k === 2) {
      const ar = Math.abs(area2(t.axy, a0, n0)) / 2 / Q / Q, b = axis(t.axy, a0, n0);
      const cnt = Math.min(k === 3 ? budget * .5 : 120, ar / (k === 3 ? 170 : 900));
      for (let j = 0; j < cnt; j++) { const s = b.a0 + (b.a1 - b.a0) * R(), q = b.b0 + (b.b1 - b.b0) * R(), x = s * b.ux - q * b.uy, y = s * b.uy + q * b.ux; if (ok(x, y) && inside(x, y, t.axy, a0, n0) && !hit(x, y, 2 * Q) && !road(x, y, Q)) tree(x, y, k === 3 ? 1 + R() * .8 : .8 + R() * .7); }
    }
  }
  const has = new Uint8Array(t.pn.length); B.forEach(b => { if (b[2] < 65535) has[b[2]] |= b[7]; });
  for (let i = 0; i < t.pn.length; i++) {
    const u = t.use[i], open = t.ar2[i] - t.fp[i];
    if ((u === 2 || u === 3) && open > 500 && t.ar2[i] < 90000) stalls(t.pxy, ls[i], t.pn[i], true);
    else if (u === 1 && R() < .5) { const b = axis(t.pxy, ls[i], t.pn[i]), s = b.a0 + (b.a1 - b.a0) * (.12 + .76 * R()), q = b.b0 + (b.b1 - b.b0) * (.12 + .76 * R()), x = s * b.ux - q * b.uy, y = s * b.uy + q * b.ux; if (ok(x, y) && !hit(x, y, 1.6 * Q) && !road(x, y, 0)) tree(x, y, .5 + R() * .5); }
  }
  // zebra crossings where the map records one
  const zeb = [];
  for (let i = 0; i < t.cxy.length; i += 2) {
    const x = t.cxy[i], y = t.cxy[i + 1]; if (!ok(x, y)) continue; let best = 5 * Q, bs = null;
    for (const k of rg[(y / cell | 0) * G + (x / cell | 0)]) { const s = segs[k]; if (s[5] > 6) continue; const dx = s[2] - s[0], dy = s[3] - s[1], q = Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(x - s[0] - q * dx, y - s[1] - q * dy); if (d < best) { best = d; bs = s; } }
    if (bs) zeb.push(x, -y, Math.atan2(bs[3] - bs[1], bs[2] - bs[0]), bs[4] / Q);
  }
  const metres = (a, k) => { const f = new Float32Array(a); for (let i = 0; i < f.length; i += k) { f[i] /= Q; f[i + 1] /= Q; } return f; };
  return { trees: metres(trees, 3), cars: metres(cars, 4), marks: metres(marks, 3), zeb: metres(zeb, 4) };
}

function signals(t, Q, B, ls) {     // outlines, air space and pins for flagged lots
  const seg = [], air = new Mesh(), airSeg = [], pins = [], top = new Uint16Array(t.pn.length);
  B.forEach((b, i) => { if (b[2] < 65535 && t.bh[i] > top[b[2]]) top[b[2]] = t.bh[i]; });
  const own = new Map(); B.forEach((b, i) => { if (b[2] < 65535 && t.lens[b[2]]) own.has(b[2]) ? own.get(b[2]).push(i) : own.set(b[2], [i]); });
  const loop = (out, xy, a, n, y, lot, k) => { for (let i = 0, j = n - 1; i < n; j = i++) out.push(xy[a + j * 2], y, -xy[a + j * 2 + 1], lot, xy[a + i * 2], y, -xy[a + i * 2 + 1], k); };
  const ctr = new Float32Array(t.pn.length * 3);
  for (let i = 0; i < t.pn.length; i++) {
    const a = ls[i], n = t.pn[i]; let cx = 0, cy = 0, A = 0;
    for (let p = 0, q = n - 1; p < n; q = p++) { const x0 = t.pxy[a + q * 2], y0 = t.pxy[a + q * 2 + 1], x1 = t.pxy[a + p * 2], y1 = t.pxy[a + p * 2 + 1], w = x0 * y1 - x1 * y0; A += w; cx += (x0 + x1) * w; cy += (y0 + y1) * w; }
    if (Math.abs(A) < 1) { cx = t.pxy[a]; cy = t.pxy[a + 1]; } else { cx /= 3 * A; cy /= 3 * A; }
    ctr[i * 3] = cx / Q; ctr[i * 3 + 1] = -cy / Q; ctr[i * 3 + 2] = top[i] / 10;
    if (!t.lens[i]) continue;
    loop(seg, t.pxy, a, n, 2, i, 0);
    for (const b of own.get(i) || []) {
      const h = t.bh[b] / 10 * Q | 0; if (t.bk[b] === SHED) continue;
      const o = B[b]; loop(seg, t.bxy, o[0], o[1], h + 1, i, 1);
      if (h > 7 * Q || o[1] < 7) for (let j = 0; j < o[1]; j++) seg.push(t.bxy[o[0] + j * 2], 0, -t.bxy[o[0] + j * 2 + 1], i, t.bxy[o[0] + j * 2], h, -t.bxy[o[0] + j * 2 + 1], 2);
    }
    pins.push(ctr[i * 3], ctr[i * 3 + 1], ctr[i * 3 + 2], i, t.lens[i], t.sc[i]);
    if (t.lens[i] & 4) {
      const add = Math.max(2, t.sto[i]) * 3.2, y0 = Math.max(top[i] / 10, 0) * Q | 0, y1 = Math.max(y0 + 3.2 * Q, add * Q) | 0;
      const ring = []; const inset = .1;
      for (let j = 0; j < n; j++) ring.push(t.pxy[a + j * 2] + (cx - t.pxy[a + j * 2]) * inset | 0, t.pxy[a + j * 2 + 1] + (cy - t.pxy[a + j * 2 + 1]) * inset | 0);
      building(air, air, ring, 0, n, y1, 0, i, i, Q, 1, false);
      loop(airSeg, ring, 0, n, y1, i, 0); loop(airSeg, ring, 0, n, y0, i, 0);
      for (let j = 0; j < n; j++) airSeg.push(ring[j * 2], y0, -ring[j * 2 + 1], i, ring[j * 2], y1, -ring[j * 2 + 1], 0);
      air.floor = air.floor || []; while (air.floor.length < air.v) air.floor.push(y0);
    }
  }
  const ao = air.out();
  if (air.floor) for (let j = 0; j < air.floor.length; j++) if (ao.p[j * 4 + 1] === 0) ao.p[j * 4 + 1] = air.floor[j];
  return { seg: new Int16Array(seg), air: ao, airSeg: new Int16Array(airSeg), pins: new Float32Array(pins), ctr };
}

onmessage = async ({ data: { id, url, level, detail, budget, packs, base } }) => {
  if (packs) return usePacks(packs, base);
  try {
    const t = await load(url), Q = level ? 8 : 16, size = level ? 4096 : 1024, bs = starts(t.bn, 2), B = [];
    for (let i = 0; i < t.bn.length; i++) {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let j = bs[i]; j < bs[i + 1]; j += 2) { x0 = Math.min(x0, t.bxy[j]); x1 = Math.max(x1, t.bxy[j]); y0 = Math.min(y0, t.bxy[j + 1]); y1 = Math.max(y1, t.bxy[j + 1]); }
      B.push([bs[i], t.bn[i], level ? 65535 : t.bl[i], x0, y0, x1, y1, 1]);
    }
    const mesh = new Mesh(), det = new Mesh(), xy = Array.from(t.bxy);
    for (let i = 0; i < B.length; i++) building(mesh, det, xy, B[i][0], B[i][1], t.bh[i] / 10 * Q | 0, t.bk[i], level ? t.blens[i] : B[i][2], (Math.abs(B[i][3] * 31 + B[i][4] * 17) | 0) + i, Q, level ? 1 : t.bf[i], !level);
    const out = { id, mesh: mesh.out(), ground: ground(t, k => k !== 1), water: ground(t, k => k === 1), road: roads(t, Q) };
    if (!level) {
      out.det = det.out();
      const l = lots(t); out.lot = { p: l.p, q: l.q, i: l.i };
      out.fx = scatter(t, Q, size, B, l.s, budget);
      out.sig = signals(t, Q, B, l.s);
      out.data = t; out.bbox = new Float32Array(B.flatMap(b => b.slice(3, 7)));
    }
    const bufs = new Set(); (function walk(o) { for (const v of Object.values(o)) if (ArrayBuffer.isView(v)) { bufs.add(v.buffer); } else if (v && typeof v === 'object') walk(v); })(out);
    postMessage(out, [...bufs]);
  } catch (e) { postMessage({ id, error: String(e && e.stack || e) }); }
};
