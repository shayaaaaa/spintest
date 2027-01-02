// Everything drawn on top of the city: radar curtain, outlines, arcs, rings, envelopes, ground text, the proposed building.
import { THREE, clamp, lerp } from './engine.js';
import * as S from './shaders.js';
import earcut from './lib/earcut.js';
import * as G from './geo.js';

const V3 = THREE.Vector3, u = v => ({ value: v }), hex = h => new V3(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
export const COL = { cyan: hex('#6fe9f7').multiplyScalar(1.3), gold: hex('#ffd94a').multiplyScalar(1.35), purple: hex('#a678ff').multiplyScalar(1.1), violet: hex('#cdb6ff').multiplyScalar(1.25), orange: hex('#ff7a45').multiplyScalar(1.25), white: hex('#f1f4f8'), yellow: hex('#ffd95a').multiplyScalar(1.2), amber: hex('#ffb13a').multiplyScalar(1.25) };
const ease = t => 1 - (1 - t) ** 3;

export class FX {
  constructor(city) {
    this.city = city; this.items = new Map(); this.tweens = new Set(); this.now = 0;
    const g = new THREE.PlaneGeometry(1, 1); g.translate(0, .5, 0);
    this.curtain = new THREE.Mesh(g, city.mat(S.glowV, S.curtainF, { uA: u(0) }, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })); this.curtain.frustumCulled = false; this.curtain.renderOrder = 60; this.curtain.visible = false; city.scene.add(this.curtain);
    city.on('frame', (dt, now) => this.tick(dt, now));
  }
  // --- small animation helper ---
  to(get, set, end, ms, e = ease) { const a = get(), t = { k: 0 }; if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 1; return new Promise(r => { const f = dt => { t.k = Math.min(1, t.k + dt / ms); set(lerp(a, end, e(t.k))); if (t.k >= 1) { this.tweens.delete(f); r(); } }; this.tweens.add(f); }); }
  uni(k, end, ms) { const q = this.city.u[k]; this.running ||= {}; if (this.running[k]) this.tweens.delete(this.running[k]); const a = q.value; let t = 0; const f = dt => { t = Math.min(1, t + dt / (ms || 1)); q.value = lerp(a, end, ease(t)); if (t >= 1) this.tweens.delete(f); }; this.running[k] = f; this.tweens.add(f); }
  tick(dt, now) { this.now = now; for (const f of [...this.tweens]) f(dt); if (this.sweep) this.sweep(dt); }

  // --- radar sweep across what is on screen; cb(progress 0..1, test) ---
  scan(ms, cb) {
    const c = this.city, v = c.view, U = c.u, R = clamp(v.dist * 1.25, 500, 9000), dir = [Math.cos(v.az), Math.sin(v.az)], ox = v.x + Math.sin(v.az) * v.dist * .35, oz = v.z - Math.cos(v.az) * v.dist * .35, mid = ox * dir[0] + oz * dir[1]; let t = 0;
    U.uSweepDir.value.set(...dir); U.uSweepOn.value = 1; this.curtain.visible = true; this.curtain.rotation.y = Math.PI / 2 - v.az; this.curtain.scale.set(R * 3.2, clamp(v.dist * .17, 60, 620), 1);
    return new Promise(res => { this.sweep = dt => {
      t = Math.min(1, t + dt / ms); const at = mid - R * .8 + R * 1.7 * t; U.uSweep.value = at - (U.uRef.value.x * dir[0] + U.uRef.value.y * dir[1]);
      const k = at - mid; this.curtain.position.set(ox + dir[0] * k, 0, oz + dir[1] * k); this.curtain.material.uniforms.uA.value = Math.min(1, t * 8, (1 - t) * 6);
      cb?.(t, (x, z) => x * dir[0] + z * dir[1] < at); if (t >= 1) { this.sweep = null; U.uSweepOn.value = 0; this.curtain.visible = false; res(); }
    }; });
  }

  // --- named groups that can be rebuilt or cleared ---
  set(name, x, y, build) { this.clear(name); const g = new THREE.Group(); g.position.set(x, 0, -y); this.city.scene.add(g); this.items.set(name, g); build(g); return g; }
  clear(name) { const g = this.items.get(name); if (!g) return; this.city.scene.remove(g); g.traverse(o => { o.geometry?.dispose(); if (o.userData.tex) o.userData.tex.dispose(); o.material?.dispose?.(); }); this.items.delete(name); if (name === 'concept') { this.city.casters = []; this.city.shadowRev = (this.city.shadowRev | 0) + 1; } }
  clearAll(keep = []) { for (const k of [...this.items.keys()]) if (!keep.includes(k)) this.clear(k); }

  wire(g, segs, col, { w = 2, w2 = w, a = 1, grow = 1, soft = 0, order = 55, add = false, ys = 1, depth = true } = {}) {
    const d = this.city.dpr, m = this.city.mat(S.wireV, S.wireF, { uCol: u(col), uW: u(w * d), uW2: u(w2 * d), uA: u(a), uGrow: u(grow), uSoft: u(soft), uYs: u(ys) }, { transparent: true, depthWrite: false, depthTest: depth, side: THREE.DoubleSide, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending });
    const o = this.city.segments(new Float32Array(segs.flat()), m, order); g.add(o); o.u = m.uniforms; return o;
  }
  // polygon ring(s) in scene metres -> wire segments with running length 0..1
  loop(polys, [ox, oy], y = .6) { const out = []; for (const p of polys) { let L = 0; const q = p.map(([a, b]) => [a - ox, -(b - oy)]), n = q.length, len = q.map((e, i) => Math.hypot(e[0] - q[(i + 1) % n][0], e[1] - q[(i + 1) % n][1])), T = len.reduce((a, b) => a + b, 0); for (let i = 0; i < n; i++) { const a = q[i], b = q[(i + 1) % n]; out.push([a[0], y, a[1], L / T, b[0], y, b[1], (L + len[i]) / T]); L += len[i]; } } return out; }
  outline(name, polys, c, col, { y = .6, w = 3.2, glow = true, grow = 700 } = {}) {
    return this.set(name, c[0], c[1], g => { const s = this.loop(polys, c, y); if (glow) { const o = this.wire(g, s, col, { w: w * 3.4, a: .33, soft: 1, add: true, grow: 0, order: 54 }); this.to(() => 0, v => o.u.uGrow.value = v, 1.01, grow); } const l = this.wire(g, s, col, { w, grow: 0 }); this.to(() => 0, v => l.u.uGrow.value = v, 1.01, grow); });
  }
  building(name, l, col) {          // roof edges and corners of the buildings on a lot
    this.set(name, l.c[0], l.c[1], g => { const s = []; for (const b of l.b) { if (b.k === 7 || b.k === 9) continue; s.push(...this.loop([b.p], l.c, b.h + .15)); if (b.p.length < 9) for (const [x, y] of b.p) s.push([x - l.c[0], 0, l.c[1] - y, 0, x - l.c[0], b.h, l.c[1] - y, 0]); } if (s.length) this.wire(g, s, col, { w: 1.7, a: .9 }); });
  }

  // --- owner web ---
  arcs(from, hits) {          // from [x,y,h]; hits [{x,y,h,r}]
    return this.set('arcs', from[0], from[1], g => hits.forEach((h, k) => {
      const dx = h.x - from[0], dz = -(h.y - from[1]), L = Math.hypot(dx, dz), H = clamp(L * .42, 26, 2600), s = [], n = 40, P = t => [dx * t, from[2] + (h.h - from[2]) * t + H * 4 * t * (1 - t), dz * t]; for (let i = 0; i < n; i++) { const a = P(i / n), b = P((i + 1) / n); s.push([...a, i / n, ...b, (i + 1) / n]); }
      const wide = clamp(5200 / this.city.view.dist, 3, 9), o = this.wire(g, s, COL.gold, { w: wide * 2.4, w2: wide, a: .5, soft: 1, add: true, grow: 0, order: 62 }), l = this.wire(g, s, COL.gold, { w: wide * .62, w2: wide * .34, grow: 0, order: 63 });
      const ring = []; const r = h.r; for (let i = 0; i < 64; i++) { const a = i / 64 * 6.2832, b = (i + 1) / 64 * 6.2832; ring.push([dx + Math.cos(a) * r, 1.2, dz + Math.sin(a) * r, i / 64, dx + Math.cos(b) * r, 1.2, dz + Math.sin(b) * r, (i + 1) / 64]); }
      const ro = this.wire(g, ring, COL.gold, { w: 2, a: .8, grow: 0 }); setTimeout(() => { this.to(() => 0, v => { o.u.uGrow.value = l.u.uGrow.value = v; }, 1.01, 900).then(() => { h.done?.(); this.to(() => 0, v => ro.u.uGrow.value = v, 1.01, 500); }); }, k * 380);
    }));
  }

  // --- translucent floors ---
  plates(g, plate, c, { y0 = 0, floors = 3, fh = 4.2, col = COL.purple, line = COL.violet, a = .26, gap = 0, grow = 0 }) {
    const holes = plate.filter(p => G.area(p) < 0), outs = plate.filter(p => G.area(p) > 0), pos = [], nor = [], idx = []; let n = 0;
    const H = fh * floors;
    const cap = (y, up) => { for (const o of outs) { const hs = holes.filter(h => G.inside(o, h[0][0], h[0][1])), flat = [], hi = []; for (const q of o) flat.push(q[0] - c[0], -(q[1] - c[1])); for (const h of hs) { hi.push(flat.length / 2); for (const q of h) flat.push(q[0] - c[0], -(q[1] - c[1])); } const t = earcut(flat, hi); for (let i = 0; i < flat.length; i += 2) { pos.push(flat[i], y, flat[i + 1], 1); nor.push(0, up, 0); } for (const i of t) idx.push(n + i); n += flat.length / 2; } };
    for (let f = 0; f < floors; f++) { const a0 = y0 + f * (fh + gap), a1 = a0 + fh - (gap ? .5 : 0); for (const p of plate) for (let i = 0; i < p.length; i++) { const A = p[i], B = p[(i + 1) % p.length], x0 = A[0] - c[0], z0 = -(A[1] - c[1]), x1 = B[0] - c[0], z1 = -(B[1] - c[1]), L = Math.hypot(x1 - x0, z1 - z0) || 1, nx = -(z1 - z0) / L, nz = (x1 - x0) / L; for (const [x, y, z, h] of [[x0, a0, z0, f / floors], [x1, a0, z1, f / floors], [x1, a1, z1, (f + 1) / floors], [x0, a1, z0, (f + 1) / floors]]) { pos.push(x, y, z, h); nor.push(nx, 0, nz); } idx.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; } if (gap || f === floors - 1) cap(a1, 1); if (gap) cap(a0, 1); }
    void H; const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 4)); b.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3)); b.setIndex(idx); b.boundingSphere = new THREE.Sphere(new V3(), 1e6);
    const mat = this.city.mat(S.envV, S.envF, { uCol: u(col), uA: u(a), uYs: u(grow ? .001 : 1) }, { transparent: true, depthWrite: false, side: THREE.DoubleSide }), m = new THREE.Mesh(b, mat); m.renderOrder = 50; m.frustumCulled = false; g.add(m);
    const s = []; for (let f = 0; f <= (gap ? floors - 1 : floors); f++) { const y = y0 + f * (fh + gap); s.push(...this.loop(plate, c, y)); if (gap) s.push(...this.loop(plate, c, y + fh - .5)); } for (const p of plate) if (p.length < 16) for (const [x, y] of p) for (let f = 0; f < floors; f++) { const a0 = y0 + f * (fh + gap); s.push([x - c[0], a0, -(y - c[1]), 0, x - c[0], a0 + fh - (gap ? .5 : 0), -(y - c[1]), 0]); }
    const w = this.wire(g, s, line, { w: 1.5, a: .95, order: 52, ys: grow ? .001 : 1 }), gl = this.wire(g, s, line, { w: 6, a: .22, soft: 1, add: true, order: 51, ys: grow ? .001 : 1 });
    if (grow) this.to(() => .001, v => { mat.uniforms.uYs.value = w.u.uYs.value = gl.u.uYs.value = v; }, 1, grow); return { m, w, gl, fade: (v, ms) => this.to(() => mat.uniforms.uA.value / a, k => { mat.uniforms.uA.value = a * k; w.u.uA.value = .95 * k; gl.u.uA.value = .22 * k; }, v, ms) };
  }

  // --- text painted on the street beside a lot ---
  groundText(name, l, text, { col = COL.cyan, a = .95, edge = 0, size = 0 } = {}) {
    const cam = this.city.cam.position, p = G.ccw(l.poly), es = []; for (let i = 0; i < p.length; i++) { const A = p[i], B = p[(i + 1) % p.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 6) continue; const nx = (B[1] - A[1]) / L, ny = -(B[0] - A[0]) / L, mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2, d = Math.hypot(cam.x - mx, -cam.z - my); const open_ = this.city.at(mx + nx * 5, -(my + ny * 5), -1) ? .22 : 1; es.push({ A, B, L, nx, ny, mx, my, s: Math.min(L, 60) * open_ * Math.max(.05, ((cam.x - mx) * nx + (-cam.z - my) * ny) / d + .35), open: open_ === 1 }); }
    es.sort((x, y) => y.s - x.s); const e = es[edge]; if (!e || (edge && !e.open)) return this.clear(name); if (typeof text === 'function') text = text(e.L);
    const cv = document.createElement('canvas'), k = cv.getContext('2d'), font = '800 92px Montserrat, sans-serif'; k.font = font; const tw = k.measureText(text).width + 24; cv.width = Math.ceil(tw); cv.height = 124; k.font = font; k.fillStyle = '#fff'; k.textBaseline = 'middle'; k.fillText(text, 12, 66);
    const tx = new THREE.CanvasTexture(cv); tx.anisotropy = 8; tx.generateMipmaps = true; tx.minFilter = THREE.LinearMipmapLinearFilter; const h = size || clamp(Math.min(e.L * 1.05 / (tw / 124), this.city.view.dist * .024), clamp(this.city.view.dist * .0115, 2.6, 9), 11), w = h * tw / 124, off = h * .5 + 1.2;
    return this.set(name, e.mx, e.my, g => { const geo = new THREE.PlaneGeometry(w, h); geo.rotateX(-Math.PI / 2); const m = new THREE.Mesh(geo, this.city.mat(S.glowV, S.textF, { uTex: u(tx), uCol: u(col), uA: u(0) }, { transparent: true, depthWrite: false })); m.userData.tex = tx; m.renderOrder = -10; m.position.set(e.nx * off, .12, -e.ny * off); m.rotation.y = Math.atan2(e.B[1] - e.A[1], e.B[0] - e.A[0]); g.add(m); this.to(() => 0, v => m.material.uniforms.uA.value = v, a, 700); });
  }

  // --- the proposed building ---
  concept(plate, c, floors, fh) {
    const pos = [], nor = [], uv = [], idx = [], H = floors * fh + 1; let n = 0; const outs = plate.filter(p => G.area(p) > 0), holes = plate.filter(p => G.area(p) < 0);
    for (const p of plate) for (let i = 0; i < p.length; i++) { const A = p[i], B = p[(i + 1) % p.length], x0 = A[0] - c[0], z0 = -(A[1] - c[1]), x1 = B[0] - c[0], z1 = -(B[1] - c[1]), L = Math.hypot(x1 - x0, z1 - z0); if (L < .2) continue; const nx = -(z1 - z0) / L, nz = (x1 - x0) / L; for (const [x, y, z, q] of [[x0, 0, z0, 0], [x1, 0, z1, L], [x1, H, z1, L], [x0, H, z0, 0]]) { pos.push(x, y, z); nor.push(nx, 0, nz); uv.push(q, y, L, H); } idx.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; }
    for (const o of outs) { const hs = holes.filter(h => G.inside(o, h[0][0], h[0][1])), flat = [], hi = []; for (const q of o) flat.push(q[0] - c[0], -(q[1] - c[1])); for (const h of hs) { hi.push(flat.length / 2); for (const q of h) flat.push(q[0] - c[0], -(q[1] - c[1])); } for (let i = 0; i < flat.length; i += 2) { pos.push(flat[i], H, flat[i + 1]); nor.push(0, 1, 0); uv.push(0, H, 1, H); } for (const i of earcut(flat, hi)) idx.push(n + i); n += flat.length / 2; }
    return this.set('concept', c[0], c[1], g => {
      const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3)); b.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3)); b.setAttribute('uvw', new THREE.BufferAttribute(new Float32Array(uv), 4)); b.setIndex(idx); b.boundingSphere = new THREE.Sphere(new V3(), 1e6);
      const az = this.city.view.az, d = [Math.cos(az), Math.sin(az)]; let lo = 1e9, hi = -1e9; for (let i = 0; i < pos.length; i += 3) { const e = pos[i] * d[0] + pos[i + 2] * d[1]; lo = Math.min(lo, e); hi = Math.max(hi, e); }
      const m = new THREE.Mesh(b, this.city.mat(S.conceptV, S.conceptF, { uTall: u(floors > 6 ? 1 : 0), uReveal: u(0), uRevDir: u(new THREE.Vector2(...d)), uRevRange: u(new THREE.Vector2(lo - 1, hi + 2)) }, { side: THREE.DoubleSide })); m.renderOrder = 9; m.frustumCulled = false; g.add(m); this.city.casters = [m]; this.city.shadowRev = (this.city.shadowRev | 0) + 1;
      this.to(() => 0, v => m.material.uniforms.uReveal.value = v, 1, 2200, t => t < .5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
    });
  }

  // --- region-wide points, shown when the map is too far out for lots ---
  points(R) {
    const g = new THREE.BufferGeometry(), p = new Float32Array(R.n * 3); this.k = new Float32Array(R.n * 2); for (let i = 0; i < R.n; i++) { p[i * 3] = R.x[i] * 2.5; p[i * 3 + 1] = 12; p[i * 3 + 2] = -R.y[i] * 2.5; }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3)); this.kA = new THREE.BufferAttribute(this.k, 2); g.setAttribute('aK', this.kA); this.pts = new THREE.Points(g, this.city.mat(S.ptsV, S.ptsF, { uA: u(0) }, { transparent: true, depthWrite: false, depthTest: false })); this.pts.frustumCulled = false; this.pts.renderOrder = 45; this.city.scene.add(this.pts);
    this.city.on('frame', () => { const a = clamp((this.city.view.dist - 3300) / 1500, 0, 1); this.pts.visible = a > .01; this.pts.material.uniforms.uA.value = a; });
  }
  classes(f) { for (let i = 0; i < this.k.length / 2; i++) { const s = f(i); this.k[i * 2] = s; this.k[i * 2 + 1] = 50; } this.kA.needsUpdate = true; }
}
