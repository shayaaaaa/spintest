import * as THREE from '../../vendor/three.min.js';
import { WORLD_PARS, world } from './shade.js';

// Every spark, puff, ring and scorch mark is a quad cut from one small sheet
// drawn at start-up. Upright ones turn to face the camera; flat ones lie on
// the ground. Two draw calls cover the lot.
const CELL = 128, COLS = 4;
export const S = { glow: 0, smoke: 1, streak: 2, ring: 3, slash: 4, flare: 5, flame: 6, chunk: 7, circle: 8, splat: 9, arrow: 10, ray: 11, rune: 12, claw: 13, shade: 14, dot: 15 };

function sheet() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = CELL * COLS;
  const c = cv.getContext('2d');
  const cell = (n, draw) => { c.save(); c.translate((n % COLS) * CELL + CELL / 2, Math.floor(n / COLS) * CELL + CELL / 2); c.beginPath(); c.rect(-62, -62, 124, 124); c.clip(); c.fillStyle = c.strokeStyle = '#fff'; draw(); c.restore(); };
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const radial = (x, y, r, stops) => { const g = c.createRadialGradient(x, y, 0, x, y, r); stops.forEach(([o, a]) => g.addColorStop(o, `rgba(255,255,255,${a})`)); c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };
  cell(S.glow, () => radial(0, 0, 60, [[0, 1], [0.25, 0.6], [0.6, 0.14], [1, 0]]));
  cell(S.smoke, () => { for (let i = 0; i < 26; i++) { const a = rnd() * 6.28, d = rnd() * 30; radial(Math.cos(a) * d, Math.sin(a) * d, 14 + rnd() * 14, [[0, 0.3], [0.6, 0.16], [1, 0]]); } });
  cell(S.streak, () => { const g = c.createLinearGradient(-58, 0, 58, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.75, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = g; c.beginPath(); c.moveTo(-58, 0); c.quadraticCurveTo(20, -9, 58, 0); c.quadraticCurveTo(20, 9, -58, 0); c.fill(); });
  cell(S.ring, () => { for (let i = 0; i < 9; i++) { c.globalAlpha = 0.16; c.lineWidth = 2 + i * 2; c.beginPath(); c.arc(0, 0, 47, 0, 7); c.stroke(); } });
  cell(S.slash, () => { c.beginPath(); c.arc(0, 0, 56, -1.25, 1.25); c.quadraticCurveTo(50, 0, 17.6, -53); c.closePath(); const g = c.createLinearGradient(0, -56, 0, 56); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.7, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,1)'); c.fillStyle = g; c.fill(); });
  cell(S.flare, () => { for (let i = 0; i < 8; i++) { c.save(); c.rotate(i * Math.PI / 4 + 0.2); c.beginPath(); c.moveTo(0, -4); c.lineTo(i % 2 ? 34 : 58, 0); c.lineTo(0, 4); c.fill(); c.restore(); } radial(0, 0, 26, [[0, 1], [1, 0]]); });
  cell(S.flame, () => { for (let i = 0; i < 16; i++) { const t = i / 15; radial(Math.sin(t * 5) * 6 * t, 34 - t * 74, 25 * (1 - t * 0.72), [[0, 0.5], [0.6, 0.22], [1, 0]]); } });
  cell(S.chunk, () => { c.beginPath(); [[-40, -12], [-14, -38], [30, -30], [44, 6], [16, 36], [-30, 28]].forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y)); c.fill(); });
  cell(S.circle, () => { c.lineWidth = 3.2; c.beginPath(); c.arc(0, 0, 57, 0, 7); c.stroke(); c.globalAlpha = 0.28; c.lineWidth = 7; c.beginPath(); c.arc(0, 0, 55, 0, 7); c.stroke(); });
  cell(S.splat, () => { for (let i = 0; i < 40; i++) { const a = rnd() * 6.28, d = rnd() ** 1.6 * 50, r = 3 + rnd() * 15 * (1 - d / 62); radial(Math.cos(a) * d, Math.sin(a) * d, r, [[0, 0.8], [0.7, 0.6], [1, 0]]); } });
  cell(S.arrow, () => { c.beginPath(); c.moveTo(52, 0); c.lineTo(-10, -34); c.lineTo(4, -10); c.lineTo(-46, -10); c.lineTo(-46, 10); c.lineTo(4, 10); c.lineTo(-10, 34); c.closePath(); c.fill(); });
  cell(S.ray, () => { const g = c.createLinearGradient(-30, 0, 30, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = g; c.fillRect(-30, -62, 60, 124); });
  cell(S.rune, () => { c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 55, 0, 7); c.stroke(); c.beginPath(); c.arc(0, 0, 43, 0, 7); c.stroke(); for (let i = 0; i < 6; i++) { c.save(); c.rotate(i * Math.PI / 3); c.beginPath(); c.moveTo(43, 0); c.lineTo(-21, 37); c.stroke(); c.beginPath(); c.arc(49, 0, 4, 0, 7); c.fill(); c.restore(); } });
  cell(S.claw, () => { for (let i = -1; i <= 1; i++) { c.beginPath(); c.moveTo(-42 + i * 6, i * 22 - 12); c.quadraticCurveTo(4, i * 20 - 14, 48, i * 22 + 12); c.quadraticCurveTo(4, i * 20 - 2, -42 + i * 6, i * 22 - 12); c.fill(); } });
  cell(S.shade, () => radial(0, 0, 60, [[0, 1], [0.45, 0.85], [1, 0]]));
  cell(S.dot, () => radial(0, 0, 60, [[0, 1], [0.8, 1], [1, 0]]));
  const t = new THREE.CanvasTexture(cv);
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.flipY = false;
  return t;
}

const F = 12; // floats per quad: position, size x/y, angle, colour, alpha, additive, cell
class Quads {
  constructor(scene, map, flat, max) {
    this.max = max; this.n = 0; this.data = new Float32Array(max * F);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, F).setUsage(THREE.DynamicDrawUsage);
    ['q0', 'q1', 'q2'].forEach((n, k) => g.setAttribute(n, new THREE.InterleavedBufferAttribute(this.buffer, 4, k * 4)));
    const m = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: flat, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
      uniforms: { ...world, uSheet: { value: map } },
      vertexShader: `in vec4 q0, q1, q2; out vec2 vUvq; out vec4 vCol; out float vAdd; out vec2 vG;
        void main(){
          float c = cos(q1.y), s = sin(q1.y); vec2 p = vec2(position.x * q0.w, position.y * q1.x); p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
          vec3 w = q0.xyz;
          ${flat ? 'w += vec3(p.x, 0., p.y);' : 'vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]); w += r * p.x + u * p.y;'}
          float cell = q2.w; vUvq = (vec2(mod(cell, 4.), floor(cell / 4.)) + vec2(position.x, ${flat ? '' : '-'}position.y) * .484 + .5) / 4.;
          vCol = vec4(q1.zw, q2.x, q2.y); vAdd = q2.z; vG = q0.xz;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.);
        }`,
      fragmentShader: `${WORLD_PARS} uniform sampler2D uSheet; in vec2 vUvq; in vec4 vCol; in float vAdd; in vec2 vG; out vec4 o;
        void main(){ float a = texture(uSheet, vUvq).a * vCol.a * smoothstep(.55, .95, sightAt(vG)); if (a < .004) discard; o = vec4(vCol.rgb * a, a * (1. - vAdd)); }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = flat ? 2 : 5;
    scene.add(this.mesh);
  }
  put(x, y, z, w, h, angle, col, alpha, add, cell) {
    if (this.n >= this.max || alpha <= 0) return;
    this.data.set([x, y, z, w, h, angle, col[0], col[1], col[2], alpha, add, cell], this.n++ * F);
  }
  end() {
    this.mesh.geometry.instanceCount = this.n; this.mesh.visible = this.n > 0;
    if (this.n) { this.buffer.clearUpdateRanges(); this.buffer.addUpdateRange(0, this.n * F); this.buffer.needsUpdate = true; }
    this.n = 0;
  }
}

const rand = (a, b) => a + Math.random() * (b - a);
export const COLORS = {
  fire: [1, 0.55, 0.16], ember: [1, 0.72, 0.3], gold: [1, 0.86, 0.42], white: [1, 0.96, 0.86], blood: [0.42, 0.03, 0.03], ichor: [0.3, 0.42, 0.08],
  dust: [0.52, 0.44, 0.33], smoke: [0.17, 0.16, 0.16], stone: [0.62, 0.6, 0.57], wood: [0.45, 0.3, 0.16], leaf: [0.24, 0.42, 0.1], arcane: [0.72, 0.4, 1], green: [0.45, 1, 0.35], heal: [1, 0.92, 0.5], blue: [0.4, 0.7, 1], red: [1, 0.25, 0.15], acid: [0.55, 0.95, 0.2],
};
const C = COLORS;

export class Effects {
  constructor(scene, heightAt) {
    const map = sheet();
    this.up = new Quads(scene, map, false, 1400);
    this.flat = new Quads(scene, map, true, 500);
    this.heightAt = heightAt;
    this.clear();
  }
  clear() { this.parts = []; this.marks = []; this.shots = []; this.glows = []; }

  // One particle. v: velocity, g: gravity, grow: size per second.
  spawn(p) {
    if (this.parts.length > 1100) return;
    this.parts.push({ age: 0, life: 0.6, vx: 0, vy: 0, vz: 0, g: 0, drag: 0, size: 0.2, grow: 0, sy: 1, angle: 0, spin: 0, col: C.white, alpha: 1, add: 0, cell: S.glow, face: false, delay: 0, ...p });
  }
  burst(n, x, y, z, speed, make) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, e = rand(0.15, 1.2), s = speed * rand(0.4, 1);
      this.spawn({ x, y, z, vx: Math.cos(a) * Math.cos(e) * s, vz: Math.sin(a) * Math.cos(e) * s, vy: Math.sin(e) * s, ...make(i) });
    }
  }
  // Something lying on the ground: scorch, blood, rings, runes.
  mark(m) { if (this.marks.length > 260) this.marks.shift(); this.marks.push({ age: 0, life: 6, size: 0.5, grow: 0, angle: Math.random() * 6.28, spin: 0, col: C.white, alpha: 1, add: 0, cell: S.splat, hold: 0.5, ...m }); }
  light(x, z, r, col, life, strength = 1) { this.glows.push({ x, z, r, col, life, age: 0, strength }); }

  dust(x, z, n = 6, size = 0.3, spread = 0.4) {
    const y = this.heightAt(x, z) + 0.1;
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, d = rand(0, spread); this.spawn({ x: x + Math.cos(a) * d, y, z: z + Math.sin(a) * d, vx: Math.cos(a) * 0.5, vz: Math.sin(a) * 0.5, vy: rand(0.15, 0.5), drag: 1.5, life: rand(0.7, 1.4), size, grow: 0.35, spin: rand(-0.5, 0.5), angle: Math.random() * 6, col: C.dust, alpha: 0.42, cell: S.smoke }); }
  }
  // Steel or claw meeting its target.
  hit(x, y, z, stuff, from) {
    this.spawn({ x, y, z, life: 0.12, size: 0.3, grow: 1.2, col: C.white, add: 1, alpha: 0.85, cell: S.flare, angle: Math.random() * 6 });
    if (stuff === 'flesh' || stuff === 'ichor') {
      const col = stuff === 'flesh' ? C.blood : C.ichor;
      this.burst(6, x, y, z, 2.1, () => ({ g: 7, life: rand(0.25, 0.5), size: rand(0.035, 0.075), col, cell: S.dot, vx: Math.cos(from + rand(-0.8, 0.8)) * rand(0.5, 2), vz: Math.sin(from + rand(-0.8, 0.8)) * rand(0.5, 2) }));
      if (Math.random() < 0.4) this.mark({ x: x + rand(-0.3, 0.3), z: z + rand(-0.3, 0.3), size: rand(0.14, 0.28), col, alpha: 0.7, life: 14, hold: 0.7 });
    } else if (stuff === 'wood') {
      this.burst(6, x, y, z, 2.4, () => ({ g: 8, life: rand(0.35, 0.7), size: rand(0.04, 0.09), sy: 0.35, spin: rand(-12, 12), col: C.wood, cell: S.chunk }));
    } else {
      this.burst(stuff === 'stone' ? 5 : 2, x, y, z, 2.2, () => ({ g: 8, life: rand(0.35, 0.7), size: rand(0.04, 0.085), spin: rand(-9, 9), col: C.stone, cell: S.chunk }));
    }
    if (stuff === 'metal' || stuff === 'stone') this.sparks(x, y, z, 6);
  }
  sparks(x, y, z, n, col = C.ember) { this.burst(n, x, y, z, 4, () => ({ g: 9, life: rand(0.15, 0.35), size: rand(0.09, 0.17), sy: 0.22, face: true, col, add: 1, cell: S.streak })); }
  slash(x, y, z, yaw, col = C.white) { this.spawn({ x, y, z, life: 0.17, size: 0.5, grow: 1.1, angle: -yaw, spin: 5, col, add: 0.8, alpha: 0.5, cell: S.slash }); }
  explosion(x, z, r) {
    const y = this.heightAt(x, z) + 0.25;
    this.spawn({ x, y, z, life: 0.22, size: r * 0.9, grow: r * 3, col: C.ember, add: 1, cell: S.glow });
    this.burst(Math.round(9 * r), x, y, z, 2.4 * r, () => ({ drag: 3, life: rand(0.3, 0.6), size: r * rand(0.2, 0.36), grow: 0.6, col: C.fire, add: 0.75, cell: S.flame, angle: rand(-1, 1) }));
    this.burst(Math.round(7 * r), x, y, z, 1.3 * r, () => ({ drag: 1.6, vy: rand(0.6, 1.5), life: rand(1, 2), size: r * 0.3, grow: 0.5, col: C.smoke, alpha: 0.5, cell: S.smoke, spin: rand(-1, 1), delay: 0.08 }));
    this.burst(Math.round(9 * r), x, y, z, 4 * r, () => ({ g: 9, life: rand(0.5, 1), size: rand(0.05, 0.12), col: Math.random() < 0.5 ? C.stone : C.wood, spin: rand(-12, 12), cell: S.chunk }));
    this.mark({ x, z, size: r * 0.85, col: [0.06, 0.05, 0.04], alpha: 0.75, life: 24, hold: 0.7 });
    this.light(x, z, 4 * r, C.fire, 0.4, 1.4);
  }
  // Fire on something standing at x,z, `y` up. Called every frame; k is how fierce.
  burn(x, y, z, k, dt, col = C.fire) {
    const some = (rate) => Math.floor(rate * dt + Math.random());
    for (let i = some(20 * k); i > 0; i--) this.spawn({ x: x + rand(-0.16, 0.16) * (0.7 + k), y: y + rand(-0.05, 0.1), z: z + rand(-0.08, 0.12), vy: rand(0.55, 1.15) * (0.8 + k * 0.4), life: rand(0.45, 0.85), size: rand(0.24, 0.44) * (0.55 + k * 0.75), grow: -0.28, col: Math.random() < 0.35 ? C.ember : col, add: 0.85, alpha: 0.9, cell: S.flame, angle: rand(-0.25, 0.25) });
    for (let i = some(5 * k); i > 0; i--) this.spawn({ x, y: y + 0.45, z, vx: 0.28, vy: rand(0.65, 1.05), life: rand(1.8, 3), size: 0.24, grow: 0.42, col: C.smoke, alpha: 0.5, cell: S.smoke, spin: rand(-0.6, 0.6), angle: Math.random() * 6 });
    if (Math.random() < dt * 3 * k) this.spawn({ x, y: y + 0.2, z, vx: rand(-0.3, 0.5), vy: rand(1, 2), life: rand(0.7, 1.3), size: 0.035, col: C.ember, add: 1, cell: S.glow });
  }
  smokeWisp(x, y, z, dt) { if (Math.random() < dt * 2) this.spawn({ x, y, z, vx: 0.18, vy: rand(0.35, 0.55), life: 2.6, size: 0.08, grow: 0.15, col: [0.72, 0.7, 0.68], alpha: 0.24, cell: S.smoke, spin: 0.3 }); }

  // Rising motes and a ring under someone: healing, blessings, levelling up.
  bless(x, z, col, big = 1) {
    const y = this.heightAt(x, z);
    this.mark({ x, z, size: 0.35 * big, grow: 1.3 * big, col, add: 1, alpha: 0.9, life: 0.7, hold: 0, cell: S.rune, spin: 2 });
    for (let i = 0; i < 16 * big; i++) { const a = Math.random() * 6.283, d = rand(0.1, 0.5) * big; this.spawn({ x: x + Math.cos(a) * d, y: y + rand(0, 0.3), z: z + Math.sin(a) * d, vy: rand(0.8, 2) * big, life: rand(0.5, 1.1), size: rand(0.06, 0.14), col, add: 1, cell: i % 3 ? S.glow : S.flare, delay: rand(0, 0.35) }); }
    this.light(x, z, 3 * big, col, 0.8, 1);
  }
  levelUp(x, z) { const y = this.heightAt(x, z); this.bless(x, z, C.gold, 1.5); this.spawn({ x, y: y + 1.6, z, life: 1.1, size: 0.4, grow: 0.5, sy: 4.2, col: C.gold, add: 1, alpha: 0.75, cell: S.ray }); }

  // Shots are drawn by the renderer as models; `fly` is how long they take.
  shoot(s) { this.shots.push({ age: 0, ...s }); }

  update(dt) {
    let k = 0;
    for (const p of this.parts) {
      if (p.delay > 0) { p.delay -= dt; this.parts[k++] = p; continue; }
      p.age += dt;
      if (p.age >= p.life) continue;
      p.vy -= p.g * dt;
      if (p.drag) { const f = Math.exp(-p.drag * dt); p.vx *= f; p.vy *= f; p.vz *= f; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.g && p.y < this.heightAt(p.x, p.z) + 0.03) { p.y = this.heightAt(p.x, p.z) + 0.03; p.vy *= -0.3; p.vx *= 0.5; p.vz *= 0.5; p.spin *= 0.5; }
      p.size = Math.max(0.01, p.size + p.grow * dt); p.angle += p.spin * dt;
      this.parts[k++] = p;
    }
    this.parts.length = k; k = 0;
    for (const m of this.marks) { m.age += dt; m.size += m.grow * dt; m.angle += m.spin * dt; if (m.age < m.life) this.marks[k++] = m; }
    this.marks.length = k; k = 0;
    for (const g of this.glows) { g.age += dt; if (g.age < g.life) this.glows[k++] = g; }
    this.glows.length = k; k = 0;
    for (const s of this.shots) {
      s.age += dt;
      if (s.age < s.fly) { this.shots[k++] = s; continue; }
      s.land?.();
    }
    this.shots.length = k;
  }

  draw() {
    for (const m of this.marks) {
      const t = m.age / m.life, a = t < m.hold ? 1 : 1 - (t - m.hold) / (1 - m.hold);
      this.flat.put(m.x, (m.y ?? this.heightAt(m.x, m.z)) + 0.035, m.z, m.size, m.size, m.angle, m.col, m.alpha * a, m.add, m.cell);
    }
    for (const p of this.parts) {
      if (p.delay > 0) continue;
      const t = p.age / p.life, a = p.alpha * Math.min(1, (1 - t) * 2.2) * Math.min(1, t * 12 + 0.4);
      const angle = p.face ? Math.atan2(p.vy * 0.56 - p.vz * 0.83, p.vx) : p.angle;
      this.up.put(p.x, p.y, p.z, p.size, p.size * p.sy, angle, p.col, a, p.add, p.cell);
    }
    this.up.end(); this.flat.end();
  }
}
