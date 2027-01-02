// The 3D city: renderer, camera, tile streaming, picking and post-processing.
import * as THREE from './lib/three.module.min.js';
import * as S from './shaders.js';

const V3 = THREE.Vector3, V2 = THREE.Vector2;
export const TILE = 1024, TILE1 = 4096, Q = 1 / 16, Q1 = 1 / 8;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
const rgb = (...c) => c.map(h => new V3(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255));
const boost = (v, k) => v.multiplyScalar(k);
//                          none       timing     land       capacity   match      cyan       gold
const LINE = rgb('#8a90a0', '#ffd24a', '#5cf0a4', '#d9c9ff', '#6ff7a4', '#6fe9f7', '#ffdc4e').map((v, i) => boost(v, i ? 1.28 : 1));
const FILL = rgb('#333333', '#96601c', '#1d7a4a', '#4c3b86', '#1f7a48', '#2b8b98', '#a37618');
const ROOF = rgb('#555a66', '#c9a878', '#3f9a6c', '#a79bd0', '#4cba7b', '#8fe0e6', '#dcb04e');

export class City {
  constructor(canvas, { mobile }) {
    this.canvas = canvas; this.mobile = mobile;
    const r = this.r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    r.autoClear = false; r.outputColorSpace = THREE.LinearSRGBColorSpace; THREE.ColorManagement.enabled = false;
    this.maxDpr = Math.min(window.devicePixelRatio || 1, mobile ? 2 : 2); this.dpr = this.maxDpr;
    this.cam = new THREE.PerspectiveCamera(30, 1, 5, 60000);
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = true;
    this.view = { x: 12000, z: -29500, dist: 1500, az: -.7, tilt: .92 };       // tilt: 0 straight down
    this.goal = null; this.vel = { x: 0, z: 0 };
    this.tiles = new Map(); this.over = new Map(); this.loading = new Set(); this.time = 0; this.listeners = {};
    this.bounds = { x0: 0, x1: 153000, z0: -53000, z1: 0 };
    this.uniforms();
    this.materials();
    this.post();
    this.shadow();
    this.proto();
    this.workers = Array.from({ length: mobile ? 2 : 3 }, () => { const w = new Worker(new URL('./tile-worker.js', import.meta.url), { type: 'module' }); w.busy = 0; w.onmessage = e => this.arrived(w, e.data); return w; });
    this.jobs = new Map();
    this.fx = new THREE.Group(); this.scene.add(this.fx);
    this.resize(); addEventListener('resize', () => this.resize());
    this.controls();
  }
  on(k, f) { (this.listeners[k] ||= []).push(f); }
  emit(k, ...a) { for (const f of this.listeners[k] || []) f(...a); }

  uniforms() {
    const el = 36 * Math.PI / 180, az = 205 * Math.PI / 180;                     // low sun from the south-west
    const sun = new V3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    const u = (v) => ({ value: v });
    this.u = {
      uMood: u(0), uFocusR: u(500), uDim: u(0), uTime: u(0), uPop: u(0), uSweep: u(0), uSweepOn: u(0), uHatch: u(0), uFog: u(.0003), uDusk: u(0),
      uFocus: u(new V2()), uRef: u(new V2()), uSweepDir: u(new V2(1, 0)), uSun: u(sun), uEye: u(new V3()),
      uShadow: u(null), uShadowM: u(new THREE.Matrix4()), uShadowOn: u(1), uLine: u(LINE), uFill: u(FILL), uRoof: u(ROOF),
      uRes: u(new V2(1, 1)), uDpr: u(1), uPx: u(2), uAir: u(0), uIcon: u(0), uLift: u(16), uMinScore: u(0), uLens: u(0), uGain: u(1), uHiCap: u(4e9), uPt: u(3),
    };
  }
  mat(v, f, own = {}, o = {}) {
    return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: v, fragmentShader: f, uniforms: { ...this.u, ...own }, ...o });
  }
  materials() {
    const u = v => ({ value: v }), flat = { depthWrite: false };
    const glow = { transparent: true, depthWrite: false };
    this.make = {
      building: st => this.mat(S.buildingV, S.buildingF, { uQ: u(Q), uState: u(st), uLod: u(0), uMask: u(0) }),
      overBld: () => this.mat(S.buildingV, S.buildingF, { uQ: u(Q1), uState: u(null), uLod: u(1), uMask: u(0) }),
      lot: st => this.mat(S.lotV, S.lotF, { uQ: u(Q), uState: u(st) }, flat),
      lotGlow: st => this.mat(S.lotV, S.lotGlowF, { uQ: u(Q), uState: u(st) }, { ...glow, depthTest: true }),
      line: st => this.mat(S.lineV, S.lineF, { uQ: u(Q), uState: u(st), uMode: u(0), uOff: u(0) }, glow),
      air: st => this.mat(S.buildingV, S.airF, { uQ: u(Q), uState: u(st), uLod: u(0) }, glow),
      airLine: st => this.mat(S.lineV, S.lineF, { uQ: u(Q), uState: u(st), uMode: u(0), uOff: u(0) }, glow),
      pin: st => this.mat(S.pinV, S.pinF, { uState: u(st) }, { ...glow, side: THREE.DoubleSide }),
    };
    this.m = {
      ground: this.mat(S.groundV, S.groundF, { uQ: u(Q), uKind: u(-1) }, flat), ground1: this.mat(S.groundV, S.groundF, { uQ: u(Q1), uKind: u(-1) }, flat),
      base: this.mat(S.groundV, S.groundF, { uQ: u(1), uKind: u(0) }, flat),
      walk: this.mat(S.roadV, S.roadF, { uQ: u(Q), uPad: u(3.4) }, flat), road: this.mat(S.roadV, S.roadF, { uQ: u(Q), uPad: u(0) }, flat), road1: this.mat(S.roadV, S.roadF, { uQ: u(Q1), uPad: u(0) }, flat),
      tree: this.mat(S.instV, S.treeF, { uKindI: u(0) }), car: this.mat(S.carV, S.carF), mark: this.mat(S.markV, S.markF, { uZeb: u(0) }, { ...glow, side: THREE.DoubleSide }), zeb: this.mat(S.markV, S.markF, { uZeb: u(1) }, { ...glow, side: THREE.DoubleSide }),
      depth: this.mat(S.depthV, S.depthF, { uQ: u(Q) }, { side: THREE.DoubleSide }), depthTree: this.mat(S.depthInstV, S.depthF), depthC: this.mat(S.conceptDepthV, S.depthF, {}, { side: THREE.DoubleSide }),
    };
  }

  // ---- post ----
  post() {
    this.quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2))); this.quad.geometry.boundingSphere = new THREE.Sphere(new V3(), 1);
    this.quad.frustumCulled = false; this.qs = new THREE.Scene(); this.qs.add(this.quad); this.qc = new THREE.Camera();
    const q = (f, un) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: S.quadV, fragmentShader: f, uniforms: un, depthTest: false, depthWrite: false });
    const u = v => ({ value: v });
    this.p = { bright: q(S.brightF, { t: u(null), px: u(new V2()) }), blur: q(S.blurF, { t: u(null), d: u(new V2()) }), final: q(S.finalF, { t: u(null), b0: u(null), b1: u(null), uTime: this.u.uTime, uVig: u(1) }), sky: q(S.skyF, { uDuskS: this.u.uDusk, uHor: u(.8) }) };
    const rt = s => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: !!s, samples: s || 0, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.rt = { main: rt(4), a: rt(), b: rt(), c: rt(), d: rt() };
  }
  pass(mat, target) { this.quad.material = mat; this.r.setRenderTarget(target); this.r.render(this.qs, this.qc); }
  resize() {
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    this.r.setPixelRatio(this.dpr); this.r.setSize(w, h, false); this.w = w; this.h = h;
    const W = Math.floor(w * this.dpr), H = Math.floor(h * this.dpr); this.rt.main.setSize(W, H);
    const s = this.dpr > 1.3 ? 4 : 2; this.rt.a.setSize(W / s | 0, H / s | 0); this.rt.b.setSize(W / s | 0, H / s | 0); this.rt.c.setSize(W / s / 3 | 0, H / s / 3 | 0); this.rt.d.setSize(W / s / 3 | 0, H / s / 3 | 0);
    this.u.uRes.value.set(W, H); this.u.uDpr.value = this.dpr; this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); this.dirty = true;
  }

  // ---- shadow map: redrawn only when the view has moved enough ----
  shadow() {
    const N = 2048, t = this.srt = new THREE.WebGLRenderTarget(N, N, { depthBuffer: true });
    t.depthTexture = new THREE.DepthTexture(N, N, THREE.UnsignedIntType); t.depthTexture.compareFunction = THREE.LessEqualCompare; t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.LinearFilter;
    this.u.uShadow.value = t.depthTexture; this.scam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10); this.sscene = new THREE.Scene(); this.skey = '';
  }
  drawShadow() {
    const v = this.view, R = clamp(v.dist * .85, 260, 2400), step = R * .12, k = [Math.round(v.x / step), Math.round(v.z / step), Math.round(Math.log2(R) * 4), this.shadowRev | 0].join();
    if (k === this.skey) return; this.skey = k;
    const c = this.scam, s = this.u.uSun.value, x = Math.round(v.x / step) * step, z = Math.round(v.z / step) * step;
    c.left = c.bottom = -R; c.right = c.top = R; c.near = 10; c.far = R * 2 + 1600; c.position.set(x + s.x * (R + 800), s.y * (R + 800), z + s.z * (R + 800)); c.lookAt(x, 0, z); c.updateProjectionMatrix(); c.updateMatrixWorld();
    const swap = [];
    for (const t of this.tiles.values()) {
      if (Math.abs(t.cx - x) > R + 800 || Math.abs(t.cz - z) > R + 800) continue;
      t.group.visible = true;
      for (const [o, m] of [[t.bld, this.m.depth], [t.det, this.m.depth], [t.tree, this.m.depthTree]]) if (o && (o !== t.tree || R < 900) && (o !== t.det || R < 900)) { swap.push([o, o.material, o.layers.mask, o.visible]); o.material = m; o.visible = true; o.layers.set(5); }
    }
    for (const o of this.casters || []) { swap.push([o, o.material, o.layers.mask, o.visible]); o.material = this.m.depthC; o.layers.set(5); }
    c.layers.set(5); this.r.setRenderTarget(this.srt); this.r.clear(); this.r.render(this.scene, c);
    for (const [o, m, l, vis] of swap) { o.material = m; o.layers.mask = l; o.visible = vis; }
    this.u.uShadowM.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
  }

  // ---- shared instanced shapes ----
  proto() {
    const tint = (g, r) => { const n = g.attributes.position.count, c = new Float32Array(n * 3).fill(r); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
    const join = gs => { const o = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'color']) { const a = gs.map(g => (g.index ? g.toNonIndexed() : g).attributes[k].array); const f = new Float32Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { f.set(x, p); p += x.length; } o.setAttribute(k, new THREE.BufferAttribute(f, 3)); } return o; };
    const blob = (r, x, y, z) => { const g = new THREE.IcosahedronGeometry(r, this.mobile ? 0 : 1); g.scale(1, .88, 1); g.translate(x, y, z); return tint(g, 0); };
    const trunk = tint(new THREE.CylinderGeometry(.16, .24, 2.6, 5, 1, true).translate(0, 1.3, 0), 1);
    this.treeG = join([trunk, blob(2.0, 0, 4.3, 0), blob(1.45, 1.2, 3.6, .5), blob(1.35, -1, 3.7, -.8)]);
    const body = tint(new THREE.BoxGeometry(4.5, .8, 1.85).translate(0, .62, 0), 0), cab = tint(new THREE.BoxGeometry(2.4, .58, 1.6).translate(-.2, 1.26, 0), 1), roof = tint(new THREE.BoxGeometry(1.9, .08, 1.5).translate(-.2, 1.58, 0), 0);
    this.carG = join([body, cab, roof]);
    this.segG = new THREE.BufferGeometry(); this.segG.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 1, 0, 1, 1, -1, 1]), 2)); this.segG.setIndex([0, 1, 2, 0, 2, 3]);
    this.markG = new THREE.BufferGeometry(); this.markG.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2)); this.markG.setIndex([0, 1, 2, 0, 2, 3]);
    this.pinG = new THREE.BufferGeometry(); this.pinG.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 10, 1, 10, 1, 11, -1, 11, -1.05, -1.05, 1.05, -1.05, 1.05, 1.05, -1.05, 1.05]), 2)); this.pinG.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  }
  inst(base, attrs, n, mat, order) {
    const g = new THREE.InstancedBufferGeometry(); g.index = base.index; for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
    for (const k in attrs) g.setAttribute(k, attrs[k]); g.instanceCount = n; g.boundingSphere = new THREE.Sphere(new V3(), 1e6);
    const m = new THREE.Mesh(g, mat); m.frustumCulled = false; m.renderOrder = order; return m;
  }
  segments(arr, mat, order) {
    const b = new THREE.InstancedInterleavedBuffer(arr, 8);
    return this.inst(this.segG, { a: new THREE.InterleavedBufferAttribute(b, 4, 0), b: new THREE.InterleavedBufferAttribute(b, 4, 4) }, arr.length / 8, mat, order);
  }
  geo(attrs, index, sphere) {
    const g = new THREE.BufferGeometry(); for (const k in attrs) g.setAttribute(k, attrs[k]); g.setIndex(new THREE.BufferAttribute(index, 1)); g.boundingSphere = sphere; return g;
  }
  bgeo(m, sphere) { const A = THREE.BufferAttribute; return this.geo({ p: new A(m.p, 4), n: new A(m.n, 4, true), u: new A(m.u, 4), q: new A(m.q, 2) }, m.i, sphere); }

  // ---- streaming ----
  setRegion(base, meta) { this.base = base; this.has = new Set(meta.tiles); this.tileIds = meta.tiles; this.hasOver = new Set(meta.overview); this.makeBase(); }
  makeBase() {
    const S_ = 60000, g = new THREE.BufferGeometry(); g.setAttribute('p', new THREE.BufferAttribute(new Float32Array([-S_, -S_, S_, -S_, S_, S_, -S_, S_]), 2)); g.setAttribute('k', new THREE.BufferAttribute(new Float32Array(4), 1)); g.setIndex([0, 2, 1, 0, 3, 2]); g.boundingSphere = new THREE.Sphere(new V3(), 1e9);
    this.plane = new THREE.Mesh(g, this.m.base); this.plane.renderOrder = -100; this.plane.frustumCulled = false; this.scene.add(this.plane);
  }
  want() {
    const v = this.view, near = v.dist < 4600, R = clamp(v.dist * 1.55, 1000, this.mobile ? 2300 : 3000), fx = v.x + Math.sin(v.az) * v.dist * .25 * Math.sin(v.tilt), fz = v.z - Math.cos(v.az) * v.dist * .25 * Math.sin(v.tilt);
    const need = [];
    if (near) { const k = Math.ceil(R / TILE), tx = Math.floor(fx / TILE), ty = Math.floor(-fz / TILE); for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) { const key = `${tx + a}_${ty + b}`; if (!this.has.has(key)) continue; const d = Math.hypot((tx + a + .5) * TILE - fx, -(ty + b + .5) * TILE - fz); if (d < R + 300) need.push([d, 0, key]); } }
    const R1 = clamp(v.dist * 3.2, 11000, 22000), k = Math.ceil(R1 / TILE1), tx = Math.floor(v.x / TILE1), ty = Math.floor(-v.z / TILE1);
    for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) { const key = `${tx + a}_${ty + b}`; if (!this.hasOver.has(key)) continue; const d = Math.hypot((tx + a + .5) * TILE1 - v.x, -(ty + b + .5) * TILE1 - v.z); if (d < R1) need.push([d * .25 + (d > 6000 ? 1500 : 0), 1, key]); }
    need.sort((a, b) => a[0] - b[0]); return need;
  }
  stream() {
    const need = this.want(), keep = new Set(need.map(n => n[1] + n[2])); this.pending = 0;
    for (const [, lv, key] of need) {
      const id = lv + key, store = lv ? this.over : this.tiles; if (store.has(key)) { store.get(key).seen = this.time; continue; }
      this.pending++; if (this.jobs.has(id)) continue;
      const w = this.workers.find(w => w.busy < 2); if (!w) continue;
      w.busy++; this.jobs.set(id, { lv, key }); w.postMessage({ id, url: new URL(`${this.base}/${lv ? 'o' : 't'}/${key}.bin`, location.href).href, level: lv, budget: this.mobile ? 900 : 2200 });
    }
    for (const [store, cap] of [[this.tiles, this.mobile ? 34 : 60], [this.over, this.mobile ? 50 : 110]]) if (store.size > cap) {
      const old = [...store.entries()].filter(([k]) => !keep.has((store === this.over ? 1 : 0) + k)).sort((a, b) => a[1].seen - b[1].seen).slice(0, store.size - cap);
      for (const [k, t] of old) { this.scene.remove(t.group); t.group.traverse(o => { if (o.geometry && o.geometry !== this.treeG) o.geometry.dispose(); }); t.state?.dispose(); store.delete(k); this.masks(); }
    }
  }
  arrived(w, d) {
    w.busy--; const job = this.jobs.get(d.id); this.jobs.delete(d.id);
    if (d.error) { console.warn(d.error); if (job) (job.lv ? this.hasOver : this.has).delete(job.key); return; }
    job.lv ? this.addOver(job.key, d) : this.addTile(job.key, d); this.dirty = true; this.stream();
  }
  addOver(key, d) {
    const [x, y] = key.split('_').map(Number), g = new THREE.Group(); g.position.set(x * TILE1, 0, -y * TILE1); const sp = new THREE.Sphere(new V3(TILE1 / 2, 0, -TILE1 / 2), 3200), A = THREE.BufferAttribute;
    const add = (geo, mat, o) => { const m = new THREE.Mesh(geo, mat); m.renderOrder = o; g.add(m); return m; };
    add(this.geo({ p: new A(d.ground.p, 2), k: new A(d.ground.k, 1) }, d.ground.i, sp), this.m.ground1, -90); add(this.geo({ p: new A(d.water.p, 2), k: new A(d.water.k, 1) }, d.water.i, sp), this.m.ground1, -89);
    add(this.geo({ p: new A(d.road.p, 2), d: new A(d.road.d, 2), f: new A(d.road.f, 4) }, d.road.i, sp), this.m.road1, -88);
    const t = { group: g, x, y, seen: this.time }; t.bld = add(this.bgeo(d.mesh, sp), this.make.overBld(), 10);
    this.scene.add(g); this.over.set(key, t); this.masks();
  }
  masks() { for (const t of this.over.values()) { let m = 0; for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (this.tiles.get(`${t.x * 4 + a}_${t.y * 4 + b}`)?.group.visible) m |= 1 << (b * 4 + a); t.bld.material.uniforms.uMask.value = m; } }
  addTile(key, d) {
    const [x, y] = key.split('_').map(Number), g = new THREE.Group(), T = d.data, n = T.pn.length, A = THREE.BufferAttribute, I = THREE.InstancedBufferAttribute; g.position.set(x * TILE, 0, -y * TILE);
    const H = Math.max(1, Math.ceil(n / 256)), st = new THREE.DataTexture(new Uint8Array(256 * H * 4), 256, H, THREE.RGBAFormat); st.needsUpdate = true;
    const sp = new THREE.Sphere(new V3(TILE / 2, 30, -TILE / 2), 900), t = { key, x, y, group: g, d: T, ctr: d.sig.ctr, bbox: d.bbox, state: st, n, cx: (x + .5) * TILE, cz: -(y + .5) * TILE, seen: this.time, id: T.m.id };
    const add = (geo, mat, o) => { const m = new THREE.Mesh(geo, mat); m.renderOrder = o; g.add(m); return m; };
    const q = this.geo({ p: new A(new Int16Array([0, 0, 16384, 0, 16384, -16384, 0, -16384]), 2), k: new A(new Uint8Array(4), 1) }, new Uint16Array([0, 1, 2, 0, 2, 3]), sp); add(q, this.m.ground, -60);
    const lg = this.geo({ p: new A(d.lot.p, 2), q: new A(d.lot.q, 2) }, d.lot.i, sp); add(lg, this.make.lot(st), -55);
    add(this.geo({ p: new A(d.ground.p, 2), k: new A(d.ground.k, 1) }, d.ground.i, sp), this.m.ground, -50);
    add(this.geo({ p: new A(d.water.p, 2), k: new A(d.water.k, 1) }, d.water.i, sp), this.m.ground, -45);
    const rg = this.geo({ p: new A(d.road.p, 2), d: new A(d.road.d, 2), f: new A(d.road.f, 4) }, d.road.i, sp); add(rg, this.m.walk, -40); add(rg, this.m.road, -35);
    t.marks = this.inst(this.markG, { iM: pad4(d.fx.marks, 3) }, d.fx.marks.length / 3, this.m.mark, -30); t.zeb = this.inst(this.markG, { iM: new I(d.fx.zeb, 4) }, d.fx.zeb.length / 4, this.m.zeb, -29); g.add(t.marks, t.zeb);
    add(lg, this.make.lotGlow(st), -20);
    t.bld = add(this.bgeo(d.mesh, sp), this.make.building(st), 5); t.det = add(this.bgeo(d.det, sp), t.bld.material, 6);
    t.tree = this.inst(this.treeG, { iPos: new I(d.fx.trees, 3) }, d.fx.trees.length / 3, this.m.tree, 7); t.cars = this.inst(this.carG, { iCar: new I(d.fx.cars, 4) }, d.fx.cars.length / 4, this.m.car, 8); g.add(t.tree, t.cars);
    t.air = add(this.bgeo(d.sig.air, sp), this.make.air(st), 30); t.airL = this.segments(d.sig.airSeg, this.make.airLine(st), 31); t.lines = this.segments(d.sig.seg, this.make.line(st), 25); g.add(t.airL, t.lines);
    const pb = new THREE.InstancedInterleavedBuffer(d.sig.pins, 6); t.pins = this.inst(this.pinG, { a: new THREE.InterleavedBufferAttribute(pb, 4, 0), b: new THREE.InterleavedBufferAttribute(pb, 2, 4) }, d.sig.pins.length / 6, this.make.pin(st), 40); t.pinData = d.sig.pins; g.add(t.pins);
    for (const m of [t.marks, t.zeb, t.tree, t.cars, t.airL, t.lines, t.pins]) { m.geometry.boundingSphere = sp; m.frustumCulled = true; } // skip tiles behind the camera
    this.tiles.set(key, t); this.scene.add(g); this.paint(t); this.masks(); this.shadowRev = (this.shadowRev | 0) + 1; this.emit('tile', t);
    function pad4(a, k) { const n = a.length / k, o = new Float32Array(n * 4); for (let i = 0; i < n; i++) { o[i * 4] = a[i * k]; o[i * 4 + 1] = a[i * k + 1]; o[i * 4 + 2] = a[i * k + 2]; } return new I(o, 4); }
  }
  // painter(tile, lot) -> [class, strength 0..1, darken 0..1, icon]
  paint(t) { const f = this.painter, a = t.state.image.data; if (f) for (let i = 0; i < t.n; i++) { const s = f(t, i), k = i * 4; if (s) { a[k] = s[0]; a[k + 1] = s[1] * 255; a[k + 2] = s[2] * 255; a[k + 3] = s[3] || 0; } else a[k] = a[k + 1] = a[k + 2] = a[k + 3] = 0; } t.state.needsUpdate = true; this.dirty = true; }
  repaint() { for (const t of this.tiles.values()) this.paint(t); }

  // ---- camera ----
  place(v = this.view) {
    const c = this.cam, s = Math.sin(v.tilt), r = v.dist; c.position.set(v.x - Math.sin(v.az) * s * r, Math.cos(v.tilt) * r, v.z + Math.cos(v.az) * s * r);
    c.up.set(0, 1, 0); if (v.tilt < .02) c.up.set(Math.sin(v.az), 0, -Math.cos(v.az)); c.lookAt(v.x, v.lift || 0, v.z); c.near = Math.max(2, r * .05); c.far = r * 12 + 30000;
    const off = this.off || { x: 0, y: 0 }; c.setViewOffset(this.w, this.h, -off.x, -off.y, this.w, this.h); c.updateMatrixWorld();
  }
  fly(to, ms = 1400, ease) {
    const a = { ...this.view }, b = { ...a, ...to }; let d = (b.az - a.az) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; b.az = a.az + d;
    const far = Math.hypot(b.x - a.x, b.z - a.z), hop = Math.max(0, far * .55 - Math.max(a.dist, b.dist) * .7); this.vel.x = this.vel.z = 0;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 1;
    return new Promise(res => { this.goal = { a, b, t: 0, ms: far > 6000 ? Math.max(ms, 2200) : ms, hop, res, ease: ease || (t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) }; });
  }
  stop() { if (this.goal) { const g = this.goal; this.goal = null; g.res(false); } }
  ground(px, py) { // screen point -> world ground point
    const o = this.ray(px, py); if (o.d.y > -1e-4) return null; const t = -o.o.y / o.d.y; return { x: o.o.x + o.d.x * t, z: o.o.z + o.d.z * t };
  }
  ray(px, py) { const n = new V3(px / this.w * 2 - 1, 1 - py / this.h * 2, .5).unproject(this.cam), o = this.cam.position; return { o, d: n.sub(o).normalize() }; }
  project(x, y, z) { const v = new V3(x, y, z).project(this.cam); return { x: (v.x + 1) / 2 * this.w, y: (1 - v.y) / 2 * this.h, on: v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 }; }
  limit() { const v = this.view, b = this.bounds; v.dist = clamp(v.dist, 90, 26000); v.tilt = clamp(v.tilt, 0, v.dist > 6000 ? lerp(1.1, .75, clamp((v.dist - 6000) / 14000, 0, 1)) : 1.36); v.x = clamp(v.x, b.x0, b.x1); v.z = clamp(v.z, b.z0, b.z1); }
  controls() {
    const el = this.canvas, pts = new Map(); let mode = null, moved = 0, last = 0, tapAt = 0, anchor, start, lastMid, lastD, lastA;
    const pan = (x0, y0, x1, y1) => { const a = this.ground(x0, y0), b = this.ground(x1, y1); if (!a || !b) return; let dx = a.x - b.x, dz = a.z - b.z; const l = Math.hypot(dx, dz), m = this.view.dist * .6; if (l > m) { dx *= m / l; dz *= m / l; } this.view.x += dx; this.view.z += dz; return [dx, dz]; };
    el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); this.stop(); this.vel.x = this.vel.z = 0; moved = pts.size > 1 ? 99 : 0; start = [e.clientX, e.clientY]; mode = e.button === 2 || e.ctrlKey || e.metaKey ? 'orbit' : 'pan'; if (pts.size === 2) { const [a, b] = [...pts.values()]; lastMid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; lastD = Math.hypot(a[0] - b[0], a[1] - b[1]); lastA = Math.atan2(b[1] - a[1], b[0] - a[0]); } last = performance.now(); });
    el.addEventListener('pointermove', e => {
      const p = pts.get(e.pointerId); if (!p) { if (e.pointerType === 'mouse') this.hover = [e.clientX, e.clientY]; return; }
      const x = e.clientX, y = e.clientY, now = performance.now(), dt = Math.max(8, now - last); last = now;
      if (pts.size === 1) {
        moved += Math.hypot(x - p[0], y - p[1]);
        if (mode === 'orbit') { this.view.az += (x - p[0]) * .006; this.view.tilt -= (y - p[1]) * .005; } else if (moved > 5) { const d = pan(p[0], p[1], x, y); if (d) { this.vel.x = lerp(this.vel.x, d[0] / dt, .4); this.vel.z = lerp(this.vel.z, d[1] / dt, .4); } }
        pts.set(e.pointerId, [x, y]);
      } else if (pts.size === 2) {
        pts.set(e.pointerId, [x, y]); const [a, b] = [...pts.values()], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], D = Math.hypot(a[0] - b[0], a[1] - b[1]), A = Math.atan2(b[1] - a[1], b[0] - a[0]);
        let da = A - lastA; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI; const g = this.ground(...mid);
        this.view.az -= da; const k = clamp(lastD / D, .8, 1.25); this.view.dist *= k; if (g) { this.view.x = g.x + (this.view.x - g.x) * k; this.view.z = g.z + (this.view.z - g.z) * k; }
        const dy = mid[1] - lastMid[1], dx = mid[0] - lastMid[0]; if (Math.abs(k - 1) < .012 && Math.abs(da) < .012) this.view.tilt -= dy * .0055; else { this.place(); pan(lastMid[0], lastMid[1], mid[0], mid[1]); } void dx;
        lastMid = mid; lastD = D; lastA = A;
      }
      this.limit(); this.place(); this.emit('drag'); this.dirty = true;
    });
    const up = e => { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (pts.size) { moved = 99; return; } if (moved < 7 && e.type === 'pointerup' && mode === 'pan') { const now = performance.now(); if (now - tapAt < 300) { tapAt = 0; const g = this.ground(e.clientX, e.clientY); if (g) this.fly({ x: lerp(this.view.x, g.x, .6), z: lerp(this.view.z, g.z, .6), dist: this.view.dist * .5 }, 500); } else { tapAt = now; this.emit('tap', e.clientX, e.clientY); } this.vel.x = this.vel.z = 0; } else if (performance.now() - last > 60) this.vel.x = this.vel.z = 0; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('contextmenu', e => e.preventDefault()); el.addEventListener('pointerleave', () => { this.hover = null; });
    el.addEventListener('wheel', e => { e.preventDefault(); this.stop(); const k = Math.exp(clamp(e.deltaY, -120, 120) * .0016), g = this.ground(e.clientX, e.clientY); this.view.dist *= k; if (g && this.view.dist > 90 && this.view.dist < 26000) { this.view.x = g.x + (this.view.x - g.x) * k; this.view.z = g.z + (this.view.z - g.z) * k; } this.limit(); this.emit('drag'); this.dirty = true; }, { passive: false });
    addEventListener('keydown', e => { if (e.target.matches('input,textarea,select')) return; const s = this.view.dist * .06, f = [Math.sin(this.view.az), -Math.cos(this.view.az)], k = e.key; const mv = (a, b) => { this.view.x += (f[0] * a - f[1] * b) * s; this.view.z += (f[1] * a + f[0] * b) * s; }; if (k === 'ArrowUp') mv(1, 0); else if (k === 'ArrowDown') mv(-1, 0); else if (k === 'ArrowLeft') mv(0, -1); else if (k === 'ArrowRight') mv(0, 1); else if (k === '+' || k === '=') this.view.dist *= .88; else if (k === '-') this.view.dist /= .88; else if (k === 'q') this.view.az -= .08; else if (k === 'e') this.view.az += .08; else return; this.stop(); this.limit(); this.dirty = true; });
  }

  // ---- picking: walk the ray through the real building prisms ----
  pick(px, py) {
    const { o, d } = this.ray(px, py); if (d.y > -1e-3) return null; const tTop = Math.max(0, (o.y - 215) / -d.y), tGround = o.y / -d.y, step = 1.6; let t = tTop; const n = Math.min(1600, (tGround - tTop) / step);
    let fast = Math.max(step, (tGround - tTop) / n);
    for (; t < tGround; t += fast) { const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t, h = this.at(x, z, y); if (h) return h; }
    return this.at(o.x + d.x * tGround, o.z + d.z * tGround, -1);
  }
  at(x, z, y) {
    const tx = Math.floor(x / TILE), ty = Math.floor(-z / TILE);
    for (let a = 0; a < 9; a++) { const t = this.tiles.get(`${tx + [0, -1, 1, 0, 0, -1, 1, -1, 1][a]}_${ty + [0, 0, 0, -1, 1, -1, -1, 1, 1][a]}`); if (!t) continue; const lx = (x - t.x * TILE) * 16, ly = (-z - t.y * TILE) * 16; if (a && (lx < -3000 || ly < -3000 || lx > 19400 || ly > 19400)) continue; const i = y >= 0 ? hitB(t, lx, ly, y) : hitL(t, lx, ly); if (i >= 0) return { t, i }; if (y >= 0) break; }
    return null;
  }

  // ---- frame ----
  frame(now) {
    const dt = Math.min(500, now - (this.prev || now)); /* real time, so slow devices do not get slow-motion moves */ this.prev = now; this.time = now; this.u.uTime.value = now / 1000 % 1000; const v = this.view;
    if (this.goal) { const g = this.goal; g.t = Math.min(1, g.t + dt / g.ms); const e = g.ease(g.t), m = Math.sin(Math.PI * e); v.x = lerp(g.a.x, g.b.x, e); v.z = lerp(g.a.z, g.b.z, e); v.az = lerp(g.a.az, g.b.az, e); v.tilt = lerp(g.a.tilt, g.b.tilt, e) - (g.hop > 500 ? m * .25 : 0); v.lift = lerp(g.a.lift || 0, g.b.lift || 0, e); v.dist = Math.exp(lerp(Math.log(g.a.dist), Math.log(g.b.dist), e)) + g.hop * m; if (g.t >= 1) { this.goal = null; g.res(true); } }
    else if (Math.abs(this.vel.x) + Math.abs(this.vel.z) > .002) { const k = Math.exp(-dt / 190), d = 190 * (1 - k); v.x += this.vel.x * d; v.z += this.vel.z * d; this.vel.x *= k; this.vel.z *= k; this.limit(); }
    this.place(); const u = this.u; u.uRef.value.set(Math.round(v.x / 1000) * 1000, Math.round(v.z / 1000) * 1000); if (this.focus) u.uFocus.value.set(this.focus.x - u.uRef.value.x, this.focus.z - u.uRef.value.y);
    u.uFog.value = lerp(.30, .22, clamp(v.tilt, 0, 1)) / clamp(v.dist, 420, 26000) * lerp(1, 1.4, u.uMood.value * 0); if (v.tilt > 1.2) u.uFog.value *= lerp(1, .32, (v.tilt - 1.2) / .16);
    u.uPx.value = clamp(1.15 * this.dpr * Math.pow(900 / Math.max(v.dist, 250), .22), .8 * this.dpr, 1.9 * this.dpr); u.uLift.value = clamp(v.dist * .018, 6, 60); u.uPt.value = this.dpr * clamp(14000 / v.dist, 1.9, 3.6);
    this.plane.position.set(Math.round(v.x / 4096) * 4096, 0, Math.round(v.z / 4096) * 4096);
    const fine = v.dist < 1500, mid = v.dist < 4600; for (const t of this.tiles.values()) { const d = Math.hypot(t.cx - v.x, t.cz - v.z), vis = mid && d < v.dist * 2.6 + 1400; if (vis !== t.group.visible) { t.group.visible = vis; this.maskDirty = true; } const nearT = fine && d < 1700; t.det.visible = v.dist < 2600 && d < 2200; t.tree.visible = v.dist < 2300 && d < (this.mobile ? Math.min(1500, v.dist * 1.8 + 500) : 2100); t.cars.visible = nearT && d < v.dist * 1.6 + 450; t.marks.visible = t.zeb.visible = nearT; t.air.visible = t.airL.visible = u.uAir.value > .01; }
    if (this.maskDirty) { this.masks(); this.maskDirty = false; }
    if (now - (this.streamed || 0) > 180) { this.streamed = now; this.stream(); }
    this.emit('frame', dt, now);
    this.drawShadow(); this.scene.updateMatrixWorld();
    const r = this.r, R = this.rt, hor = this.cam.position.clone(); const f = new V3(Math.sin(v.az), 0, -Math.cos(v.az)).multiplyScalar(1e5).add(hor).project(this.cam); this.p.sky.uniforms.uHor.value = (f.y + 1) / 2;
    r.setRenderTarget(R.main); r.clear(); this.pass(this.p.sky, R.main); r.render(this.scene, this.cam);
    const P = this.p, half = this.dpr > 1.3 ? 4 : 2; P.bright.uniforms.t.value = R.main.texture; P.bright.uniforms.px.value.set(half / 4 / R.main.width, half / 4 / R.main.height); this.pass(P.bright, R.a);
    const bl = (s, d, x, y) => { P.blur.uniforms.t.value = s.texture; P.blur.uniforms.d.value.set(x / s.width, y / s.height); this.pass(P.blur, d); };
    bl(R.a, R.b, 1, 0); bl(R.b, R.a, 0, 1); bl(R.a, R.c, 1.6, 0); bl(R.c, R.d, 0, 1.3); bl(R.d, R.c, 1.3, 0); bl(R.c, R.d, 0, 2);
    P.final.uniforms.t.value = R.main.texture; P.final.uniforms.b0.value = R.a.texture; P.final.uniforms.b1.value = R.d.texture; this.pass(P.final, null);
    this.adapt(dt);
  }
  adapt(dt) { if (this.lockDpr) return; this.avg = lerp(this.avg || 16, Math.min(60, dt), .04); this.cool = (this.cool || 0) + dt; if (this.cool < 3500 || this.pending) return; if (this.avg > 30 && this.dpr > 1) { this.dpr = Math.max(1, this.dpr - .25); this.cool = 0; this.resize(); } else if (this.avg < 17.5 && this.dpr < this.maxDpr && !this.capped) { this.dpr = Math.min(this.maxDpr, this.dpr + .25); this.cool = -4000; if ((this.ups = (this.ups || 0) + 1) > 3) this.capped = true; this.resize(); } }
}

function pip(xy, a, n, x, y) { let c = false; for (let i = 0, j = n - 1; i < n; j = i++) { const yi = xy[a + i * 2 + 1], yj = xy[a + j * 2 + 1]; if ((yi > y) !== (yj > y) && x < (xy[a + j * 2] - xy[a + i * 2]) * (y - yi) / (yj - yi) + xy[a + i * 2]) c = !c; } return c; }
export function offsets(t) { if (!t.ls) { const d = t.d; t.ls = new Uint32Array(d.pn.length + 1); for (let i = 0; i < d.pn.length; i++) t.ls[i + 1] = t.ls[i] + d.pn[i] * 2; t.bs = new Uint32Array(d.bn.length + 1); for (let i = 0; i < d.bn.length; i++) t.bs[i + 1] = t.bs[i] + d.bn[i] * 2; } return t; }
function hitB(t, x, y, h) { offsets(t); const b = t.bbox, d = t.d; for (let i = 0; i < d.bn.length; i++) if (x > b[i * 4] && y > b[i * 4 + 1] && x < b[i * 4 + 2] && y < b[i * 4 + 3] && h < d.bh[i] / 10 && d.bl[i] !== 65535 && pip(d.bxy, t.bs[i], d.bn[i], x, y)) return d.bl[i]; return -1; }
function hitL(t, x, y) { offsets(t); const d = t.d; let best = -1, ba = 1e12; for (let i = 0; i < d.pn.length; i++) if (d.ar2[i] < ba && pip(d.pxy, t.ls[i], d.pn[i], x, y)) { best = i; ba = d.ar2[i]; } return best; }
export { THREE, clamp, lerp, LINE };
