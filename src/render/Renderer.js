import * as THREE from '../../vendor/three.min.js';
import { ModelLibrary, Batch } from './Models.js';
import { Ground, BORDER, noiseTexture, hash } from './Ground.js';
import { Sky } from './Sky.js';
import { Effects, S, COLORS } from './Effects.js';
import { world } from './shade.js';
import { drawOverlay } from './Overlay.js';
import { teamOf } from '../game/teams.js';
import { Visibility, tileVisibility, visibilityOf } from '../world/FogOfWar.js';
import { TREE_FALL_SECONDS } from '../systems/ResourceNodeSystem.js';

// How each unit moves, what it is made of (for hit effects) and what it throws.
// `pace` is walk cycles per second.
const LOOK = {
  wrenchHand: { stuff: 'flesh' }, snarehand: { stuff: 'flesh' }, larvaDrudge: { stuff: 'flesh', pace: 1.1 },
  stoker: { stuff: 'metal' }, ridgeLasher: { stuff: 'flesh' }, chitinSkirmisher: { stuff: 'ichor', pace: 1.5 },
  clanktread: { stuff: 'wood', shot: 'stone', arc: 1.7, fly: 0.62, pace: 1.1, ring: 0.62 },
  ironclad: { stuff: 'metal', pace: 1.5, ring: 0.62 }, direwolf: { stuff: 'ichor', pace: 1.6, ring: 0.6 },
  warYak: { stuff: 'flesh', pace: 0.95, ring: 0.6, heavy: true }, carapaceTitan: { stuff: 'stone', pace: 0.85, ring: 0.66, heavy: true },
  spinemaw: { stuff: 'flesh', shot: 'bolt', fly: 0.36, pace: 1.1 },
  ironwright: { stuff: 'metal', ring: 0.55 }, beastcaller: { stuff: 'flesh', ring: 0.58 }, genestitcher: { stuff: 'flesh', ring: 0.52, pace: 1.1 },
  summonedTurret: { stuff: 'wood', shot: 'arrow', fly: 0.24, ring: 0.5 },
};
const PLAIN = { stuff: 'flesh' };
const PAVED = new Set(['cogforge']);
const RACE_FIRE = { vharn: [0.72, 0.42, 1] };
const TREES = ['treeD', 'treeC', 'treeD', 'treeB', 'treeC', 'treeA', 'treeD', 'treeE'];
const HIT_AT = 0.45;             // where in an attack clip the blow lands
const CORPSE_SECONDS = 14, SINK_SECONDS = 2.5, RUBBLE_SECONDS = 24;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const ease = (t) => t * t * (3 - 2 * t);

export class Renderer {
  constructor(canvas, overlay, pack) {
    THREE.ColorManagement.enabled = false; // lit in display space, as games of the period were
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.autoClear = false;
    this.overlay = overlay; this.ctx2d = overlay.getContext('2d');
    this.pack = pack;
    this.library = new ModelLibrary(pack);
    this.noise = noiseTexture();

    this.scene = new THREE.Scene();
    this.lens = new THREE.PerspectiveCamera(40, 1, 0.5, 120);
    this.sky = new Sky(this.scene);
    const sh = this.sky.sun.shadow;
    this.sky.sun.castShadow = true;
    sh.mapSize.set(2048, 2048); sh.bias = -0.0006; sh.normalBias = 0.04;
    this.batch = new Batch(this.library, this.scene);
    this.effects = new Effects(this.scene, (x, y) => this.ground.heightAt(x, y));

    this.stage = new THREE.Scene(); // the portrait's own little set
    this.stageLens = new THREE.PerspectiveCamera(26, 1, 0.1, 30);
    const key = new THREE.DirectionalLight(0xfff0d8, Math.PI * 1.05), rim = new THREE.DirectionalLight(0x7fa0ff, Math.PI * 0.5);
    key.position.set(-1.5, 2, 2.4); rim.position.set(2, 1.4, -2);
    this.stage.add(key, rim, new THREE.HemisphereLight(0xaab4d0, 0x50483c, Math.PI * 0.62));
    this.stageBatch = new Batch(this.library, this.stage, { shadows: false, portrait: true });

    this.glowCanvas = document.createElement('canvas');
    this.glowCanvas.width = this.glowCanvas.height = 160;
    this.glow = this.glowCanvas.getContext('2d');
    this.glowTexture = new THREE.CanvasTexture(this.glowCanvas);
    this.glowTexture.flipY = false; this.glowTexture.generateMipmaps = false; this.glowTexture.minFilter = THREE.LinearFilter;
    world.uGlow.value = this.glowTexture;

    this.ground = null; this.game = null;
    this.seen = new Map(); this.corpses = []; this.ruins = []; this.offs = [];
    this.frameMs = 16; this.slow = 0; this.level = 0; this.frame = 0;

    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', async () => { await pack.refill(); this.lost = false; });
  }

  resize(w, h, dpr) {
    this.w = w; this.h = h; this.dpr = dpr;
    this._applyQuality();
    this.overlay.width = Math.round(w * dpr); this.overlay.height = Math.round(h * dpr);
    this.overlay.style.width = `${w}px`; this.overlay.style.height = `${h}px`;
  }

  _applyQuality() {
    const scale = [1, 0.8, 0.65, 0.55][this.level];
    this.gl.setPixelRatio(Math.max(0.75, this.dpr * scale));
    this.gl.setSize(this.w, this.h);
    const size = this.level >= 2 ? 1024 : 2048, sh = this.sky.sun.shadow;
    if (sh.mapSize.x !== size) { sh.mapSize.set(size, size); sh.map?.dispose(); sh.map = null; }
  }

  // Trades sharpness for smoothness when a device can't keep up.
  _watchSpeed() {
    const now = performance.now(), ms = Math.min(200, now - (this.last || now));
    this.last = now;
    if (ms > 0 && ms < 190) this.frameMs += (ms - this.frameMs) * 0.05;
    this.slow = this.frameMs > 29 ? this.slow + 1 : 0;
    if (this.slow > 90 && this.level < 3 && !this.lockQuality) { this.level++; this.slow = 0; this.frameMs = 20; this._applyQuality(); }
  }

  // ---- a new match ----
  bind(game) {
    this.unbind();
    this.game = game;
    const map = game.map;
    this.ground = new Ground(this.scene, this.pack, map, [...game.store.resourceNodes], this.noise);
    this.effects.clear(); this.seen.clear();
    this.corpses = []; this.ruins = []; this.floats = []; this.time = undefined; this.marker = null;

    const n = map.width * map.height;
    this.fogNow = new Float32Array(n); this.fogWant = new Float32Array(n);
    this.fogPixels = new Uint8Array(n * 4);
    this.fogTexture?.dispose();
    this.fogTexture = new THREE.DataTexture(this.fogPixels, map.width, map.height);
    this.fogTexture.magFilter = this.fogTexture.minFilter = THREE.LinearFilter;
    world.uFog.value = this.fogTexture;
    world.uMap.value.set(0, 0, map.width, map.height);
    world.uGlowMap.value.set(-BORDER, -BORDER, map.width + BORDER * 2, map.height + BORDER * 2);
    this.fogReady = false;

    this.crags = map.obstacles?.flatMap((o) => cragsFor(o)) || [];
    const on = (name, fn) => this.offs.push(game.eventBus.on(name, fn));
    on('unitDamaged', (e) => this._onHit(e));
    on('entityDying', ({ entity }) => this._onDeath(entity));
    on('buildingCompleted', ({ building: b }) => { if (this._inSight(b)) for (let i = 0; i < 6; i++) this.effects.dust(b.x + (Math.random() - 0.5) * b.footprint.w, b.y + (Math.random() - 0.3) * b.footprint.h, 4, 0.4, 0.5); });
    on('abilityCast', (e) => this._onCast(e));
    on('cargoDelivered', ({ unit, type, amount }) => { if (unit.ownerId === game.localPlayerId) this.floats.push({ text: `+${amount}`, x: unit.x, y: unit.y, age: 0, life: 1.6, col: type === 'lumber' ? '#7fe05a' : '#ffd23a' }); });
    on('heroLeveledUp', ({ unit }) => { if (this._inSight(unit)) this.effects.levelUp(unit.x, unit.y); });
    on('unitSpawned', ({ unit }) => { if (unit.isSummon && this._inSight(unit)) { this.effects.dust(unit.x, unit.y, 12, 0.35, 0.5); this.effects.bless(unit.x, unit.y, COLORS.gold, 0.9); } });
  }
  unbind() {
    for (const off of this.offs) off?.();
    this.offs = [];
    this.ground?.dispose(); this.ground = null; this.game = null;
  }

  _inSight(e) { return tileVisibility(this.game.fogByOwner[this.game.localPlayerId], e.x, e.y) === Visibility.VISIBLE; }
  modelOf(e) { return e.kind === 'building' ? `${this.game.players[e.ownerId].raceId}:${e.typeId}` : e.typeId; }

  // ---- things that happen ----
  _onHit({ attacker, target, dmg }) {
    if (!this._inSight(target) && !this._inSight(attacker)) return;
    const look = LOOK[attacker.typeId] || PLAIN, a = this.seen.get(attacker.id), t = this.seen.get(target.id);
    const aim = Math.atan2(target.y - attacker.y, target.x - attacker.x);
    const stuff = target.kind === 'building' ? (this.game.players[target.ownerId].raceId === 'thornback' ? 'wood' : 'stone') : (LOOK[target.typeId] || PLAIN).stuff;
    const reach = target.kind === 'building' ? Math.max(target.footprint.w, target.footprint.h) * 0.42 : 0.16;
    const x = target.x - Math.cos(aim) * reach, z = target.y - Math.sin(aim) * reach;
    const y = this.ground.heightAt(x, z) + (target.kind === 'building' ? 0.75 : 0.62);
    const land = () => {
      if (t) t.flash = 0.13;
      if (look.shot === 'stone') { this.effects.hit(x, y, z, stuff, aim); this.effects.dust(x, z, 8, 0.28, 0.4); this.effects.explosion(x, z, 0.55); }
      else if (look.shot === 'bolt') { this.effects.spawn({ x, y, z, life: 0.3, size: 0.25, grow: 1.6, col: COLORS.arcane, add: 1, cell: S.flare }); this.effects.burst(9, x, y, z, 2, () => ({ life: 0.4, drag: 2, size: 0.09, col: COLORS.arcane, add: 1 })); this.effects.light(x, z, 2, COLORS.arcane, 0.3); }
      else this.effects.hit(x, y, z, stuff, aim);
    };
    if (look.shot) {
      // Normally already in the air (see _windUp); a first shot has to hurry.
      if (a?.shot) { a.shot = false; land(); } else this._shoot(attacker, target, Math.min(0.2, look.fly), land);
      return;
    }
    land();
    if (dmg >= 8 && attacker.typeId !== 'chitinSkirmisher') this.effects.slash(attacker.x + Math.cos(aim) * 0.35, this.ground.heightAt(attacker.x, attacker.y) + 0.7, attacker.y + Math.sin(aim) * 0.35, aim);
    if (look.heavy) { this.effects.dust(x, z, 5, 0.22, 0.3); this.shake = Math.min(1, (this.shake || 0) + 0.25); }
  }

  _shoot(from, to, fly, land) {
    const look = LOOK[from.typeId] || PLAIN, aim = Math.atan2(to.y - from.y, to.x - from.x);
    const lift = look.shot === 'stone' ? 1.1 : look.shot === 'arrow' ? 0.75 : 0.85;
    this.effects.shoot({ kind: look.shot, fly, land, arc: look.arc || 0, x0: from.x + Math.cos(aim) * 0.4, z0: from.y + Math.sin(aim) * 0.4, y0: this.ground.heightAt(from.x, from.y) + lift, to, x1: to.x, z1: to.y, y1: this.ground.heightAt(to.x, to.y) + 0.6, trail: 0 });
  }

  _onDeath(e) {
    const vis = this._inSight(e), v = this.seen.get(e.id);
    if (e.kind === 'building') {
      this.ruins.push({ model: this.modelOf(e), team: teamOf(this.game, e.ownerId).rgb, x: e.x, y: e.y, w: e.footprint.w, h: e.footprint.h, at: this.game.time, stage: 0, id: e.id });
      if (vis) this.shake = 1;
      return;
    }
    if (!vis) return;
    const look = LOOK[e.typeId] || PLAIN, x = v?.x ?? e.x, z = v?.y ?? e.y;
    if (e.isSummon) { this.effects.explosion(x, z, 0.7); return; }
    this.corpses.push({ model: e.typeId, team: teamOf(this.game, e.ownerId).rgb, x, y: z, yaw: v?.yaw ?? 0, at: this.game.time });
    if (this.corpses.length > 60) this.corpses.shift();
    if (look.stuff === 'flesh' || look.stuff === 'ichor' || look.stuff === 'metal') this.effects.mark({ x, z, size: 0.42, col: look.stuff === 'ichor' ? COLORS.ichor : COLORS.blood, alpha: 0.75, life: CORPSE_SECONDS + 4, hold: 0.8 });
    if (look.heavy) this.effects.dust(x, z, 12, 0.4, 0.6);
  }

  _onCast({ hero, abilityId, targetSpec }) {
    const def = this.game.abilities[abilityId], u = targetSpec?.id ? this.game.store.get(targetSpec.id) : null;
    const x = u?.x ?? targetSpec?.x ?? hero.x, z = u?.y ?? targetSpec?.y ?? hero.y;
    const h = this.seen.get(hero.id);
    if (h) h.cast = 0.9;
    if (!this._inSight({ x, y: z })) return;
    const fx = this.effects, y = this.ground.heightAt(x, z);
    fx.bless(hero.x, hero.y, COLORS.blue, 0.8);
    if (def.effect === 'heal') { fx.bless(x, z, COLORS.heal, 1.1); fx.spawn({ x, y: y + 1, z, life: 0.8, size: 0.32, grow: 0.3, sy: 3.4, col: COLORS.heal, add: 1, alpha: 0.6, cell: S.ray }); }
    else if (def.effect === 'buffAttackSpeed') fx.bless(x, z, COLORS.red, 1);
    else if (def.effect === 'stun') { fx.bless(x, z, COLORS.arcane, 1); fx.light(x, z, 3, COLORS.arcane, 0.7); }
    else if (def.effect === 'damageArea') {
      const r = def.params.radius || 2, acid = abilityId === 'causticSpray', col = acid ? COLORS.acid : COLORS.ember;
      fx.mark({ x, z, size: r * 0.5, grow: r * 2.2, life: 0.35, hold: 0, col, add: 1, cell: S.ring });
      for (let i = 0; i < (acid ? 26 : 9); i++) {
        const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * r, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d, delay = d / r * 0.18;
        if (acid) { fx.spawn({ x: px, y: y + 0.15, z: pz, vy: 1.6, g: 3, life: 0.7, size: 0.3, grow: 0.5, col, alpha: 0.7, add: 0.4, cell: S.smoke, delay }); if (i % 3 === 0) fx.mark({ x: px, z: pz, size: 0.4, col: [0.28, 0.45, 0.08], alpha: 0.6, life: 9 }); }
        else { fx.spawn({ x: px, y: y + 0.6, z: pz, life: 0.3, size: 0.75, grow: 0.8, angle: Math.random() * 6, col: COLORS.white, add: 0.8, cell: S.claw, delay }); fx.dust(px, pz, 4, 0.3, 0.3); }
      }
      fx.light(x, z, r * 2, col, 0.6, 1.2);
      this.shake = 0.5;
    }
  }

  orderMark(x, y, hostile) {
    const col = hostile ? COLORS.red : COLORS.green;
    this.marker = { x, y, col, age: 0 };
  }

  // Called after every simulation step, so frames between steps can be blended.
  tick() {
    for (const e of this.game.store.all) {
      if (e.kind !== 'unit') continue;
      const v = this.seen.get(e.id);
      if (!v) { this.seen.set(e.id, { px: e.x, py: e.y, nx: e.x, ny: e.y, x: e.x, y: e.y, yaw: Math.PI / 2 - (e.facing || Math.PI / 2), phase: Math.random(), flash: 0, seed: Math.random(), going: 0 }); continue; }
      v.px = v.nx; v.py = v.ny; v.nx = e.x; v.ny = e.y;
      v.tickAt = this.game.time;
    }
    if (this.seen.size > 40 && (this.sweep = (this.sweep || 0) + 1) % 100 === 0) for (const id of this.seen.keys()) if (!this.game.store.get(id)) this.seen.delete(id);
  }

  // ---- drawing ----
  render(view, alpha = 1) {
    const game = this.game;
    if (!game || this.lost) return;
    this._watchSpeed();
    const time = game.time + (alpha - 1) * 0.05, dt = Math.min(0.1, Math.max(0, time - (this.time ?? time)));
    this.time = time; this.dt = dt; this.frame++;
    world.uTime.value = time;
    const cam = view.camera;

    this.sky.update(time);
    world.uGlowGain.value = 0.25 + this.sky.glow * 0.95;
    this.ground.waterUniforms.uLight.value.copy(this.sky.fill.color).lerp(this.sky.sun.color, 0.45).multiplyScalar(0.75 + this.sky.sun.intensity / Math.PI * 0.4);
    this.ground.waterUniforms.uSunDir.value.copy(this.sky.dir);
    this.ground.waterUniforms.uSun.value.copy(this.sky.sun.color).multiplyScalar(this.sky.sun.intensity / Math.PI);
    this._fog(game, dt);

    this.rect = cam.visibleRect(1.5);
    this.batch.begin();
    this._scenery();
    this._nodes(game, time);
    this._buildings(game, time, dt);
    this._units(game, view, alpha, time, dt);
    this._fallen(time, dt);
    this._ghost(view);
    this._shots();
    this.batch.end();
    this._marker(dt);
    for (const f of this.floats) f.age += dt;
    this.floats = this.floats.filter((f) => f.age < f.life);
    this.effects.update(dt);
    this.effects.draw();
    if (this.frame % 3 === 1) this._glows(game, time);

    this._aim(cam, dt);
    const gl = this.gl;
    gl.setScissorTest(true);
    gl.setClearColor(0x000000, 1);
    this._port(0, 0, this.w, this.h); gl.clear();
    this._port(cam.left, cam.top, cam.viewportWidth, cam.viewportHeight);
    gl.render(this.scene, this.lens);
    if (view.portrait) this._portrait(view.portrait, time);
    this._overlay(game, view);
  }

  _port(x, y, w, h) { this.gl.setViewport(x, this.h - y - h, w, h); this.gl.setScissor(x, this.h - y - h, w, h); }

  _aim(cam, dt) {
    this.shake = Math.max(0, (this.shake || 0) - dt * 2.4);
    const k = this.shake * this.shake * 0.05, jx = Math.sin(this.time * 71) * k, jy = Math.cos(this.time * 83) * k;
    const s = Math.sin(cam.pitch), c = Math.cos(cam.pitch), d = cam.distance, L = this.lens;
    L.fov = cam.fov * 180 / Math.PI; L.aspect = cam.viewportWidth / cam.viewportHeight;
    L.near = Math.max(0.5, d * 0.25); L.far = d * 3 + 20; L.updateProjectionMatrix();
    L.position.set(cam.x + jx, d * s, cam.y + d * c + jy);
    L.lookAt(cam.x + jx, 0, cam.y + jy);

    // Shadows cover what is on screen, moved in whole texels so edges hold still.
    const r = this.rect, sun = this.sky.sun, sc = sun.shadow.camera, dir = this.sky.dir;
    const half = Math.max(r.maxX - r.minX, (r.maxY - r.minY) * 1.05) / 2 + 1, texel = half * 2 / sun.shadow.mapSize.x;
    if (Math.abs(sc.right - half) > 0.01) { sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 1; sc.far = 90; sc.updateProjectionMatrix(); }
    const snap = (v) => Math.round(v / (texel * 8)) * texel * 8;
    const cx = snap((r.minX + r.maxX) / 2), cy = snap((r.minY + r.maxY) / 2);
    sun.target.position.set(cx, 0, cy); sun.position.set(cx + dir.x * 45, dir.y * 45, cy + dir.z * 45);
  }

  _fog(game, dt) {
    const fog = game.fogByOwner[game.localPlayerId], w = fog.width, h = fog.height, want = this.fogWant, now = this.fogNow, g = fog.grid;
    if (fog.dirty || !this.fogReady) {
      const v = (x, y) => { const s = g[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]; return s === 2 ? 1 : s === 1 ? 0.5 : 0; };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) want[y * w + x] = (v(x, y) * 4 + (v(x - 1, y) + v(x + 1, y) + v(x, y - 1) + v(x, y + 1)) * 2 + v(x - 1, y - 1) + v(x + 1, y - 1) + v(x - 1, y + 1) + v(x + 1, y + 1)) / 16;
      fog.dirty = false;
      if (!this.fogReady) { now.set(want); this.fogReady = true; }
    }
    const k = 1 - Math.exp(-dt * 5), p = this.fogPixels;
    for (let i = 0; i < now.length; i++) { now[i] += (want[i] - now[i]) * k; p[i * 4] = now[i] * 255; }
    this.fogTexture.needsUpdate = true;
  }

  _in(x, y, m = 0) { const r = this.rect; return x > r.minX - m && x < r.maxX + m && y > r.minY - m && y < r.maxY + m + 1.5; }

  _tree(x, y, seed, extra) {
    const s = 0.88 + hash(seed, 3) * 0.34, k = 0.6 + hash(seed, 5) * 0.24, warm = hash(seed, 6);
    const def = this.library.get(TREES[Math.floor(hash(seed, 1) * TREES.length)]);
    this.batch.add(def.clips.idle, x, this.ground.heightAt(x, y) - 0.05, y, { scale: s, yaw: hash(seed, 2) * 6.28, tint: [k * (0.9 + warm * 0.16), k, k * 0.86], ...extra });
  }

  _scenery() {
    const g = this.ground;
    for (const t of g.forest) if (this._in(t.x, t.y, 1)) this._tree(t.x, t.y, t.seed);
    for (const p of g.props) if (this._in(p.x, p.y)) this.batch.add(this.library.get(p.model).clips.idle, p.x, p.z, p.y, p);
    for (const c of this.crags) if (this._in(c.x, c.y, 1)) this.batch.add(this.library.get(c.model).clips.idle, c.x, g.heightAt(c.x, c.y) - 0.08, c.y, c);
  }

  _nodes(game, time) {
    for (const n of game.store.resourceNodes) {
      if (!this._in(n.x, n.y, 1.5)) continue;
      if (n.resourceType !== 'lumber') {
        const spent = n.amount <= 0;
        this.batch.add(this.library.get('mine').clips.idle, n.x, this.ground.heightAt(n.x, n.y) - 0.04, n.y, { scale: 0.98, tint: spent ? [0.55, 0.52, 0.5] : undefined });
        continue;
      }
      const seed = Math.floor(n.x) * 53 + Math.floor(n.y) * 97;
      if (n.felledAt === undefined) {
        const s = time - (n.struckAt ?? -9);
        this._tree(n.x, n.y, seed, s < 0.5 ? { tilt: Math.sin(s * 34) * 0.035 * (1 - s * 2) } : undefined);
        continue;
      }
      // Leans, goes over with a bounce, lies there browning, then sinks away.
      const t = clamp01((time - n.felledAt) / TREE_FALL_SECONDS), f = clamp01(t / 0.24);
      const over = f < 1 ? f * f * f * 1.5 : 1.5 - Math.abs(Math.sin((t - 0.24) * 40)) * 0.12 * Math.max(0, 1 - (t - 0.24) * 12);
      const rot = clamp01((t - 0.3) / 0.6), gone = clamp01((t - 0.62) / 0.38);
      if (f >= 1 && !n.thumped) { n.thumped = true; for (let i = 0; i < 4; i++) this.effects.dust(n.x + i * 0.35 * Math.sin(hash(seed, 2) * 6.28), n.y + i * 0.35 * Math.cos(hash(seed, 2) * 6.28), 4, 0.35, 0.4); }
      this._tree(n.x, n.y, seed, { tilt: over, tint: [0.9 - rot * 0.35, 0.95 - rot * 0.55, 0.8 - rot * 0.55], alpha: 1 - gone * 0.95, sy: 1 - gone * 0.35 });
    }
  }

  _buildings(game, time, dt) {
    const fog = game.fogByOwner[game.localPlayerId], stamp = [];
    for (const b of game.store.all) {
      if (b.kind !== 'building' || b.hp <= 0) continue;
      const own = b.ownerId === game.localPlayerId, vis = own ? Visibility.VISIBLE : visibilityOf(fog, b);
      if (vis === Visibility.HIDDEN) continue;
      const race = game.players[b.ownerId].raceId;
      b.paved = PAVED.has(race);
      stamp.push(b);
      if (!this._in(b.x, b.y, 3)) continue;
      const def = this.library.get(this.modelOf(b)), clip = def.clips.idle, y = this.ground.heightAt(b.x, b.y), team = teamOf(game, b.ownerId).rgb;
      const f = b.hp / b.maxHp, worn = b.underConstruction ? 0 : clamp01((0.66 - f) / 0.66), v = this._mind(b);
      const soot = 1 - worn * 0.4;
      v.flash = Math.max(0, v.flash - dt);
      const opts = { yaw: b.isTownHall ? -0.12 : -0.22, team, flash: v.flash * 1.2, tint: [soot, soot * 0.98, soot * 0.95] };
      if (b.underConstruction) {
        const p = b.constructionProgress, top = def.height;
        opts.reveal = top * (0.1 + 0.92 * p);
        const h = Math.min(top * 0.72, 0.5 + top * p * 0.95), away = clamp01((p - 0.9) * 10);
        this.batch.add(this.library.get('scaffold').clips.idle, b.x, y - 0.02, b.y, { sx: b.footprint.w * 0.98, sz: b.footprint.h * 0.98, sy: h * (1 - away), yaw: opts.yaw });
        this.batch.add(this.library.get('site').clips.idle, b.x + b.footprint.w * 0.42, y, b.y + b.footprint.h * 0.5, { scale: 0.8, yaw: 0.5, alpha: 1 - away });
        if (vis === Visibility.VISIBLE && Math.random() < dt * 3) { const a = Math.random() * 6.28; this.effects.dust(b.x + Math.cos(a) * b.footprint.w * 0.45, b.y + Math.sin(a) * b.footprint.h * 0.45, 2, 0.22, 0.2); if (Math.random() < 0.4) this.effects.sparks(b.x + Math.cos(a) * 0.6, y + opts.reveal * 0.9, b.y + 0.6, 4); }
      }
      this.batch.add(clip, b.x, y - 0.03, b.y, opts);
      if (b.underConstruction || vis !== Visibility.VISIBLE) continue;
      if (f < 0.66) for (const [fx, fy, fz, k] of firesOn(b, def.height, f)) this.effects.burn(b.x + fx, y + fy, b.y + fz, k, dt);
      else if (b.isTownHall && race !== 'vharn') this.effects.smokeWisp(b.x + 0.35, y + def.height * 0.92, b.y - 0.35, dt);
    }
    this.ground.setBuildings(stamp);
  }

  // What the renderer remembers about something between frames.
  _mind(e) {
    let v = this.seen.get(e.id);
    if (!v) this.seen.set(e.id, v = { px: e.x, py: e.y, nx: e.x, ny: e.y, x: e.x, y: e.y, yaw: Math.PI / 2 - (e.facing || Math.PI / 2), phase: Math.random(), flash: 0, seed: Math.random(), going: 0 });
    return v;
  }

  _units(game, view, alpha, time, dt) {
    const fog = game.fogByOwner[game.localPlayerId];
    for (const u of game.store.all) {
      if (u.kind !== 'unit' || u.hp <= 0) continue;
      const v = this._mind(u);
      v.x = v.px + (v.nx - v.px) * alpha; v.y = v.py + (v.ny - v.py) * alpha;
      const own = u.ownerId === game.localPlayerId;
      v.hidden = !own && tileVisibility(fog, u.x, u.y) !== Visibility.VISIBLE;
      const look = LOOK[u.typeId] || PLAIN, def = this.library.get(u.typeId);
      const step = Math.hypot(v.nx - v.px, v.ny - v.py) / 0.05; // tiles per second
      v.going += ((step > 0.25 ? 1 : 0) - v.going) * Math.min(1, dt * 14);
      const [name, t, want] = this._pose(game, u, v, def, look, step, time, dt);
      let turn = (want - v.yaw) % (Math.PI * 2);
      if (turn > Math.PI) turn -= Math.PI * 2; else if (turn < -Math.PI) turn += Math.PI * 2;
      v.yaw += turn * Math.min(1, dt * 11);
      v.flash = Math.max(0, v.flash - dt); v.clip = name; v.t = t;
      if (v.hidden || !this._in(v.x, v.y)) continue;

      const y = this.ground.heightAt(v.x, v.y);
      this.batch.add(def.clips[name], v.x, y, v.y, { t, yaw: v.yaw, loop: name !== 'attack', team: teamOf(game, u.ownerId).rgb, flash: v.flash * 1.6, scale: u.isHero ? 1.04 : 1 });
      if (view.selection.has(u.id)) this.effects.flat.put(v.x, y + 0.045, v.y, look.ring || 0.42, look.ring || 0.42, 0, own ? [0.25, 1, 0.25] : [1, 0.2, 0.15], 0.95, 0.35, S.circle);
      if (u.isHero) this.effects.flat.put(v.x, y + 0.04, v.y, 0.95, 0.95, time * 0.35, teamOf(game, u.ownerId).rgb, 0.4 + 0.1 * Math.sin(time * 2), 1, S.rune);
      if (step > 1 && Math.random() < dt * (look.heavy ? 5 : 1.6)) this.effects.spawn({ x: v.x, y: y + 0.06, z: v.y, vy: 0.2, life: 0.8, size: look.heavy ? 0.2 : 0.11, grow: 0.2, col: COLORS.dust, alpha: 0.2, cell: S.smoke, angle: Math.random() * 6 });
      if (u.attackSpeedExpiresAt && u.attackSpeedExpiresAt > time) { this.effects.flat.put(v.x, y + 0.05, v.y, 0.6, 0.6, time * 3, COLORS.red, 0.7, 1, S.rune); if (Math.random() < dt * 9) this.effects.spawn({ x: v.x + (Math.random() - 0.5) * 0.5, y, z: v.y + (Math.random() - 0.5) * 0.4, vy: 1.4, life: 0.5, size: 0.1, col: COLORS.red, add: 1 }); }
      if (u.stunnedUntil && u.stunnedUntil > time) for (let i = 0; i < 3; i++) { const a = time * 4 + i * 2.09; this.effects.up.put(v.x + Math.cos(a) * 0.28, y + def.height + 0.12, v.y + Math.sin(a) * 0.2, 0.12, 0.12, a, COLORS.gold, 1, 1, S.flare); }
    }
  }

  // Which animation a unit is in, how far through it, and which way it faces.
  _pose(game, u, v, def, look, step, time, dt) {
    const c = def.clips, toward = (e) => Math.atan2(e.x - u.x, e.y - u.y);
    const load = u.cargoAmount > 0 ? (u.cargoType === 'lumber' ? 'Wood' : 'Gold') : '';
    const face = Math.PI / 2 - (u.facing || 0);
    if (v.going > 0.5 && c.walk) { // a ballista has no legs to walk on, even if it is shoved
      v.phase = (v.phase + dt * Math.min(1.35, Math.max(0.6, step / 1.9)) * (look.pace || 1.3)) % 1;
      const heading = step > 0.25 ? Math.atan2(v.nx - v.px, v.ny - v.py) : v.yaw;
      return [c[`walk${load}`] ? `walk${load}` : 'walk', v.phase, heading];
    }
    if (u.state === 'gathering') {
      const node = game.store.get(u.gatherNodeId), wood = node?.resourceType === 'lumber', clip = wood ? 'chop' : 'mine';
      const was = v.work || 0;
      v.work = (was + dt / 1.25) % 1;
      if (was < 0.5 && v.work >= 0.5 && node && !v.hidden && this._in(u.x, u.y)) {
        const a = Math.atan2(node.y - u.y, node.x - u.x), x = u.x + Math.cos(a) * 0.45, z = u.y + Math.sin(a) * 0.45, y = this.ground.heightAt(x, z) + 0.5;
        if (wood) { node.struckAt = time; this.effects.burst(4, x, y, z, 1.8, () => ({ g: 7, life: 0.5, size: 0.05, sy: 0.4, spin: 9, col: COLORS.wood, cell: S.chunk })); }
        else { this.effects.sparks(x, y, z, 3, COLORS.gold); this.effects.burst(3, x, y, z, 1.5, () => ({ g: 7, life: 0.5, size: 0.05, spin: 9, col: COLORS.stone, cell: S.chunk })); }
      }
      if (c[clip]) return [clip, v.work, node ? toward(node) : v.yaw];
    }
    if (u.state === 'building') {
      const site = game.store.get(u.workingOn), was = v.work || 0;
      v.work = (was + dt / 1.1) % 1;
      if (site && was < 0.5 && v.work >= 0.5 && !v.hidden && this._in(u.x, u.y)) { const a = Math.atan2(site.y - u.y, site.x - u.x); this.effects.sparks(u.x + Math.cos(a) * 0.45, this.ground.heightAt(u.x, u.y) + 0.45, u.y + Math.sin(a) * 0.45, 3, COLORS.gold); }
      if (c.build) return ['build', v.work, site ? toward(site) : v.yaw];
    }
    if (v.cast > 0) { v.cast -= dt; return ['attack', 1 - Math.max(0, v.cast) / 0.9, face]; }
    if (u.state === 'attacking' && u.dmgMax > 0 && c.attack) {
      const gap = u.cooldown * (u.attackSpeedMultiplier || 1), span = Math.min(gap, 1.05);
      const until = u.attackTimer - (time - (v.tickAt ?? time)), since = gap - until;
      const target = game.store.get(u.targetId);
      if (look.shot && target && !v.shot && until < look.fly && until > 0 && !v.hidden) { v.shot = true; this._shoot(u, target, Math.max(0.12, until)); }
      if (until < span * HIT_AT && target) return ['attack', clamp01(HIT_AT - until / span), face];
      if (since < span * (1 - HIT_AT)) return ['attack', clamp01(HIT_AT + since / span), face];
      return ['idle', (time / 3 + v.seed) % 1, face];
    }
    return [c[`idle${load}`] ? `idle${load}` : 'idle', (time / 3.4 + v.seed) % 1, step > 0.05 || u.state === 'attacking' ? face : v.yaw];
  }

  _fallen(time, dt) {
    let k = 0;
    for (const c of this.corpses) {
      const t = time - c.at;
      if (t > CORPSE_SECONDS + SINK_SECONDS || t < -1) continue;
      this.corpses[k++] = c;
      if (!this._in(c.x, c.y)) continue;
      const def = this.library.get(c.model), sink = Math.max(0, t - CORPSE_SECONDS) / SINK_SECONDS;
      this.batch.add(def.clips.die, c.x, this.ground.heightAt(c.x, c.y) + 0.01 - sink * 0.5, c.y, { t: clamp01(t / 1.15), loop: false, yaw: c.yaw, team: c.team, tint: [1 - clamp01(t / 8) * 0.35, 1 - clamp01(t / 8) * 0.38, 1 - clamp01(t / 8) * 0.38] });
    }
    this.corpses.length = k; k = 0;
    for (const r of this.ruins) {
      const t = time - r.at;
      if (t > RUBBLE_SECONDS + 3 || t < -1) continue;
      this.ruins[k++] = r;
      const def = this.library.get(r.model), y = this.ground.heightAt(r.x, r.y), seen = this._inSight(r);
      while (r.stage < 7 && t > r.stage * 0.24) {
        r.stage++;
        if (!seen) continue;
        const x = r.x + (Math.random() - 0.5) * r.w * 0.8, z = r.y + (Math.random() - 0.3) * r.h * 0.8;
        this.effects.explosion(x, z, 0.6 + Math.random() * 0.5); this.effects.dust(x, z, 10, 0.6, 1);
        this.shake = Math.max(this.shake || 0, 0.7);
      }
      if (t < 1.7) { const q = t / 1.7; this.batch.add(def.clips.idle, r.x + Math.sin(time * 60) * 0.03, y - def.height * q * q, r.y, { yaw: -0.12, tilt: q * 0.12, team: r.team, tint: [0.6, 0.55, 0.5] }); }
      const sink = clamp01((t - RUBBLE_SECONDS) / 3);
      if (t > 0.5) this.batch.add(this.library.get('rubble').clips.idle, r.x, y - sink * 0.4, r.y, { sx: r.w * 1.05, sz: r.h * 1.05, sy: 1.5, tint: [0.62, 0.56, 0.5] });
      if (seen && t < 12) for (let i = 0; i < 3; i++) this.effects.burn(r.x + (hash(i, r.id, 1) - 0.5) * r.w * 0.7, y + 0.15, r.y + (hash(i, r.id, 2) - 0.5) * r.h * 0.6, 0.5 * (1 - t / 12), dt);
    }
    this.ruins.length = k;
  }

  _shots() {
    for (const s of this.effects.shots) {
      const t = clamp01(s.age / s.fly), live = s.to.hp > 0;
      if (live) { s.x1 = s.to.x; s.z1 = s.to.y; }
      const x = s.x0 + (s.x1 - s.x0) * t, z = s.z0 + (s.z1 - s.z0) * t, y = s.y0 + (s.y1 - s.y0) * t + Math.sin(t * Math.PI) * s.arc;
      const yaw = Math.atan2(s.x1 - s.x0, s.z1 - s.z0);
      if (s.kind === 'bolt') {
        this.effects.up.put(x, y, z, 0.34, 0.34, 0, COLORS.arcane, 0.9, 1, S.glow); this.effects.up.put(x, y, z, 0.16, 0.16, t * 9, [1, 0.9, 1], 1, 1, S.flare);
        this.effects.spawn({ x, y, z, life: 0.35, size: 0.14, grow: -0.2, col: COLORS.arcane, add: 1 });
      } else {
        this.batch.add(this.library.get(s.kind).clips.idle, x, y, z, { yaw, tilt: s.kind === 'stone' ? s.age * 9 : 0 });
        if (s.kind === 'stone') { if (this.frame % 2) this.effects.spawn({ x, y, z, life: 0.5, size: 0.1, grow: 0.2, col: COLORS.smoke, alpha: 0.3, cell: S.smoke }); } else this.effects.up.put(x, y, z, 0.35, 0.03, 0, COLORS.white, 0.2, 1, S.streak);
      }
    }
  }

  _ghost(view) {
    const g = view.buildGhost;
    if (!g) return;
    const def = this.library.get(`${this.game.players[g.ownerId].raceId}:${g.typeId}`);
    this.batch.add(def.clips.idle, g.x, this.ground.heightAt(g.x, g.y), g.y, { yaw: -0.22, team: teamOf(this.game, g.ownerId).rgb, tint: g.valid ? [0.6, 1.25, 0.6] : [1.4, 0.45, 0.4], alpha: 0.66 });
  }

  _marker(dt) {
    const m = this.marker;
    if (!m) return;
    m.age += dt || 0.016;
    if (m.age > 0.7) { this.marker = null; return; }
    const y = this.ground.heightAt(m.x, m.y) + 0.06, t = m.age / 0.7, d = 0.62 - 0.4 * Math.min(1, t * 1.6);
    for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + Math.PI / 4; this.effects.flat.put(m.x + Math.cos(a) * d, y, m.y + Math.sin(a) * d, 0.24, 0.24, a + Math.PI, m.col, 1 - t * t, 0.4, S.arrow); }
  }

  // Firelight pooled on the ground, redrawn a few times a second.
  _glows(game, time) {
    const c = this.glow, N = 160, area = world.uGlowMap.value, k = N / area.z;
    c.globalCompositeOperation = 'source-over'; c.fillStyle = '#000'; c.fillRect(0, 0, N, N); c.globalCompositeOperation = 'lighter';
    const put = (x, z, r, col, a) => {
      if (a <= 0 || !this._in(x, z, r)) return;
      const px = (x - area.x) * k, py = (z - area.y) * k, R = r * k, g = c.createRadialGradient(px, py, 0, px, py, R), rgb = col.map((v) => Math.round(v * 255 * Math.min(1, a))).join();
      g.addColorStop(0, `rgba(${rgb},1)`); g.addColorStop(0.35, `rgba(${rgb},.45)`); g.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = g; c.fillRect(px - R, py - R, R * 2, R * 2);
    };
    for (const b of game.store.all) {
      if (b.kind !== 'building' || b.hp <= 0 || b.underConstruction) continue;
      if (b.ownerId !== game.localPlayerId && !this._inSight(b)) continue;
      const race = game.players[b.ownerId].raceId, def = this.library.get(this.modelOf(b)), col = RACE_FIRE[race] || [1, 0.6, 0.26];
      for (const [i, [x, , z, r]] of def.lights.entries()) put(b.x + x, b.y + z, r * 2.3, col, 0.62 + 0.09 * Math.sin(time * 9 + b.id * 3 + i * 2) + 0.06 * Math.sin(time * 23 + i));
      const f = b.hp / b.maxHp;
      if (f < 0.66) put(b.x, b.y + b.footprint.h * 0.4, 3.4, COLORS.fire, (1 - f) * (0.8 + 0.2 * Math.sin(time * 13)));
    }
    for (const u of game.store.all) if (u.isHero && u.hp > 0) { const v = this.seen.get(u.id); if (v && !v.hidden) put(v.x, v.y, 2.6, [0.75, 0.66, 0.45], 0.42); }
    for (const g of this.effects.glows) put(g.x, g.z, g.r, g.col, g.strength * (1 - g.age / g.life));
    this.glowTexture.needsUpdate = true;
  }

  // ---- the console portrait ----
  _portrait({ entity, x, y, w, h }, time) {
    const def = this.library.get(this.modelFor(entity));
    if (!def) return;
    const b = this.stageBatch, v = this.seen.get(entity.id), building = entity.kind === 'building';
    b.begin();
    const team = entity.ownerId === undefined ? undefined : teamOf(this.game, entity.ownerId).rgb;
    b.add(def.clips.idle, 0, 0, 0, { t: (time / 3.4 + (v?.seed || 0)) % 1, yaw: building || entity.kind === 'resourceNode' ? -0.45 : 0.32, team });
    b.end();
    frame(this.stageLens, this.modelFor(entity), def, building, w / h);
    this._port(x, y, w, h);
    this.gl.setClearColor(0x14100c, 1); this.gl.clear();
    this.gl.render(this.stage, this.stageLens);
  }
  modelFor(e) { return e.kind === 'resourceNode' ? (e.resourceType === 'lumber' ? 'treeD' : 'mine') : this.modelOf(e); }

  // Button pictures for anything without a painted icon: the model itself.
  snapshot(name, team, size = 96) {
    const def = this.library.get(name), t = new THREE.WebGLRenderTarget(size, size, { samples: 4 }), b = this.stageBatch;
    b.begin(); b.add(def.clips.idle, 0, 0, 0, { yaw: name.includes(':') ? -0.45 : 0.32, team }); b.end();
    frame(this.stageLens, name, def, name.includes(':'), 1);
    this.gl.setScissorTest(false);
    this.gl.setRenderTarget(t); this.gl.setClearColor(0x2a2118, 1); this.gl.clear(); this.gl.render(this.stage, this.stageLens);
    const px = new Uint8Array(size * size * 4);
    this.gl.readRenderTargetPixels(t, 0, 0, size, size, px);
    this.gl.setRenderTarget(null); t.dispose();
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const c = cv.getContext('2d'), im = c.createImageData(size, size);
    for (let r = 0; r < size; r++) im.data.set(px.subarray((size - 1 - r) * size * 4, (size - r) * size * 4), r * size * 4);
    c.putImageData(im, 0, 0);
    return cv.toDataURL();
  }

  _overlay(game, view) {
    const c = this.ctx2d;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    drawOverlay(c, game, view, this);
  }
}

// Portraits of things without a face to fill the frame: how high to look, and
// how much height to take in.
const SITTERS = { clanktread: [0.62, 1.5], summonedTurret: [0.62, 1.45], ironclad: [1.2, 1.15], direwolf: [1.0, 1.35], carapaceTitan: [0.78, 0.95], treeD: [1.3, 3], mine: [0.62, 2.1] };

function frame(lens, name, def, building, aspect) {
  const c = def.clips.idle, h = c.height, sitter = SITTERS[name];
  lens.aspect = aspect; lens.fov = 28;
  const back = (span) => span / 2 / Math.tan(14 * Math.PI / 180);
  if (building) { const r = back(Math.max(h * 1.12, c.width * 1.05 / Math.min(1.1, aspect)) + 0.2); lens.position.set(0, h * 0.5 + r * 0.42, r); lens.lookAt(0, h * 0.47, 0); }
  else if (sitter) { const r = back(sitter[1] / Math.min(1, aspect)); lens.position.set(0, sitter[0] + r * 0.2, r); lens.lookAt(0, sitter[0], 0); }
  else { const top = Math.min(h, 1.9), r = back(0.42 + top * 0.26); lens.position.set(0.04, top * 0.87, r); lens.lookAt(0, top * 0.8, 0); } // head and shoulders
  lens.updateProjectionMatrix();
}

// Where fire takes hold: more places the worse it gets.
function firesOn(b, height, f) {
  const n = (f < 0.33 ? 5 : f < 0.5 ? 3 : 2) - (b.footprint.w < 3 ? 1 : 0), out = [];
  for (let i = 0; i < n; i++) out.push([(hash(b.id, i, 1) - 0.5) * b.footprint.w * 0.7, height * (0.3 + 0.4 * hash(b.id, i, 2)), (0.24 + hash(b.id, i, 3) * 0.26) * b.footprint.h, 0.5 + (0.66 - f) * 1.1]);
  return out;
}

function cragsFor(o) {
  const w = o.w || 1, h = o.h || 1, out = [];
  if (w > 1 && h > 1) return [{ model: 'cragA', x: o.x + w / 2, y: o.y + h / 2, sx: 1.45, sy: 2, sz: 1.45, yaw: hash(o.x, o.y) * 6 }, { model: 'cragB', x: o.x + w * 0.72, y: o.y + h * 0.3, scale: 1.1, yaw: 2 }];
  for (let i = 0; i < Math.max(w, h); i++) out.push({ model: i % 2 ? 'cragB' : 'cragA', x: o.x + 0.5 + (w > 1 ? i : 0), y: o.y + 0.5 + (h > 1 ? i : 0), sx: 0.86, sy: 1.25 + hash(o.x + i, o.y) * 0.6, sz: 0.86, yaw: hash(o.x, o.y + i) * 6 });
  return out;
}
