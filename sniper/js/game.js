// Core gameplay: camera, rifle handling, enemies, survivors, missions and the kill cam.
import * as THREE from './three.module.min.js';
import { BASE_FOV, EYE, WALL_Z, WALL_HALF, ZOMBIES, MAPS, LEVELS, WALL_LEVELS, RIFLES, CLASSES, weaponStats, weaponById, survivalWave } from './data.js';
import { save, persist, upgOf } from './save.js';
import { buildWorld } from './world.js';
import { buildHumanoid, zombieLook, survivorLook, buildWeapon, buildRocketProjectile, CYL, bas, disposeOwned } from './models.js';
import { Herd, LOOKS } from './herd.js';
import { Crowd, useRows } from './crowd.js';
import { FX } from './fx.js';
import { HordeMixin } from './horde.js';
import { DuelMixin } from './duel.js';

const UP = new THREE.Vector3(0, 1, 0);
const V1 = new THREE.Vector3(), V2 = new THREE.Vector3();
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
// Survival: sending the next wave early adds this much to the pot for each infected on the field at that moment,
// but only while at least POT_MIN_LEFT are left in total (on the field plus still to spawn).
const POT_PER_INFECTED = 12;
const POT_MIN_LEFT = 5;

// Survival: every wave is fully on the field within this many seconds, however big it is.
const WAVE_OUT = 150;

// Survival: up to this many of the fallen get a full model of their own; the rest are drawn with the crowd.
const FULL_DEATHS = 40;
// Screen shake adds up, but hundreds of bloaters going off together must not throw the aim at the sky.
const SHAKE_MAX = 4;
// The most your own rocket counts for when it lands next to your wall, however far it is upgraded.
const OWN_WALL = { dmg: 7475, reach: 20.4 };
function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Crowd spacing grid for the modes with full models (Survival's crowd has its own, in crowd.js). Once a frame every living infected is sorted into 1.6 m squares, so each one only checks
// the infected in its own square and the 8 around it instead of the whole field. 1.6 m covers the widest spacing
// between ordinary infected (two big brutes: 1.09 m) plus how far a runner moves in one frame (0.45 m).
// Bigger infected (the Butcher) need more room, so they are listed in the 3x3 squares around them and look
// two squares out themselves; `scan` stops them being counted twice by the same neighbour.
const CROWD_CELL = 1.6;
const CROWD_BIG = 1.6;   // scale above which an infected is listed in the 3x3 squares around it
const crowdKey = (cx, cz) => (cx + 1024) * 2048 + (cz + 1024);
class CrowdGrid {
  constructor() { this.cells = new Map(); this.filled = []; this.scan = 0; }
  add(k, z) {
    let a = this.cells.get(k);
    if (!a) { a = []; this.cells.set(k, a); }
    if (!a.length) this.filled.push(a);
    a.push(z);
  }
  build(list) {
    for (const a of this.filled) a.length = 0;   // reuse the arrays: no garbage every frame
    this.filled.length = 0;
    for (const z of list) {
      if (!z.alive) continue;
      const cx = Math.floor(z.root.position.x / CROWD_CELL), cz = Math.floor(z.root.position.z / CROWD_CELL);
      if (z.scale > CROWD_BIG) { for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) this.add(crowdKey(ix, iz), z); }
      else this.add(crowdKey(cx, cz), z);
    }
  }
  clear() { this.cells.clear(); this.filled.length = 0; }
}

// ---------------------------------------------------------------- enemies
class Zombie {
  constructor(g, type, x, z, o = {}) {
    this.g = g; this.type = type;
    const d = this.def = ZOMBIES[type];
    const scale = d.scale * (d.boss ? 1 : rand(0.93, 1.07));
    if (g.herdOn) {   // part of the crowd: a row in its lists, no model of its own
      this.m = null; this.c = g.crowd; this.slot = g.crowd.add(this);
      this.c.type[this.slot] = g.herd.types.indexOf(type);
      this.look = Math.floor(Math.random() * LOOKS);
      this.seenAt = g.wt; this.wait = Math.floor(Math.random() * 4);
    } else {
      this.m = buildHumanoid({ ...zombieLook(type), scale });
      this.root = this.m.root;
      for (const h of this.m.hit) h.userData.zombie = this;
    }
    this.scale = scale;
    this.root.position.set(x, 0, z);
    this.maxHp = this.hp = d.hp * (o.hpMult || 1);
    this.speed = d.speed * (o.speedMult || 1) * (d.boss ? 1 : rand(0.85, 1.15));
    this.target = new THREE.Vector3(clamp(x * 0.3 + rand(-13, 13), -WALL_HALF + 1.5, WALL_HALF - 1.5), 0, WALL_Z - 0.75 - 0.25 * this.scale);
    this.state = o.rise ? 'rise' : 'walk';
    this.heading = Math.atan2(this.target.x - x, this.target.z - z);
    this.root.rotation.y = this.heading;
    this.phase = Math.random() * 10;
    this.groanT = rand(4, 16);
    this.attackT = rand(0.2, 1);
    this.react = 0;
    this.helmet = !!d.helmet;
    this.alive = true;
    this.removeMe = false;
    this.victim = null;
    this.bleed = 0;
    this.name = o.name || d.name;
    this.ambient = !!o.ambient;
    if (o.rise) this.root.position.y = -1.8 * this.scale;
    if (this.m) g.actors.add(this.root);
  }

  // Another one like this, for a squad that splits up.
  twin() { return Object.assign(Object.create(Object.getPrototypeOf(this)), this); }

  // Leave the crowd: a full model takes over, standing exactly where and how this infected was drawn.
  takeModel() {
    const g = this.g, m = g.herd.model(this, g.wt, true);
    this.phase = g.herd.now(this, g.wt).phase;
    this.leaveRow(m.root); g.models.push(this);
    this.m = m;
    for (const h of m.hit) h.userData.zombie = this;
    if (m.helmet && !this.helmet) m.helmet.removeFromParent();
    g.actors.add(this.root);
  }
  // the model to measure on: its own, or the crowd's shared one put in this pose
  body() { return this.m || this.g.herd.model(this, this.g.wt); }
  // put a model in this infected's pose without moving time on
  strike(m, phase) {
    const own = this.m, ph = this.phase;
    this.m = m; this.phase = phase;
    m.body.position.y = 0; m.body.rotation.set(0, 0, 0); m.neck.rotation.set(0, 0, 0);
    m.hipL.rotation.x = m.hipR.rotation.x = 0;
    m.shL.rotation.set(0, 0, -0.1); m.shR.rotation.set(0, 0, 0.1);
    if (this.state === 'rise') { m.shL.rotation.x = -2.7 + Math.sin(phase) * 0.2; m.shR.rotation.x = -2.6 - Math.sin(phase) * 0.2; }
    else if (this.state === 'attack') this.animAttack(0);
    else this.animWalk(0, 0);
    this.m = own; this.phase = ph;
  }

  get pos() { return this.root.position; }
  hitMeshes() { return !this.m ? [] : this.m.hit.filter(h => h.userData.part !== 'helmet' || this.helmet); }
  headWorld(out = new THREE.Vector3()) { return this.body().head.getWorldPosition(out); }

  computeDamage(part, base, hs = 1) {
    if (part === 'helmet' && this.helmet) return { dmg: base * 0.2, helmet: true, headshot: false };
    if (part === 'head') return { dmg: base * this.def.headMult * hs, headshot: true };
    if (part === 'limb') return { dmg: base * 0.7, headshot: false };
    return { dmg: base, headshot: false };
  }

  hit(part, base, point, dir, pre) {
    const r = pre || this.computeDamage(part, base);
    if (point && this.slot >= 0 && this.c.w[this.slot] > 1) this.c.part(this.g, this.slot, this.c.w[this.slot] - 1);   // a bullet finds one of a squad, the rest fight on
    if (r.helmet) this.knockHelmet(dir);
    this.hp -= r.dmg;
    this.react = this.def.boss ? 0.25 : this.def.wide ? 0.55 : 1;
    if (point) this.g.fx.blood(point, dir, r.headshot ? 20 : 10, this.def.boss ? 1.6 : 1);
    if (this.hp <= 0) {
      this.die(dir, r, base);
      return { killed: true, headshot: !!r.headshot, helmet: !!r.helmet };
    }
    return { killed: false, headshot: !!r.headshot, helmet: !!r.helmet };
  }

  knockHelmet(dir) {
    if (!this.helmet) return;
    this.helmet = false;
    const own = this.m || this.g.herd.model(this, this.g.wt, true), h = own.helmet;
    this.g.fx.sparks(h.getWorldPosition(V1), UP, 12);
    this.g.fx.throwPart(h, new THREE.Vector3(dir.x * 3 + rand(-1, 1), 4 + rand(0, 2), dir.z * 3 + rand(-1, 1)), 12, 5, 0.1 * this.scale);
    if (!this.m) disposeOwned(own.root);   // the helmet is on its own now
    this.g.audio.ping();
    this.g.ui.feed('HELMET KNOCKED OFF', 'dim');
    this.g.rebuildHittables();
  }

  die(dir, r, base) {
    const g = this.g, d = this.def;
    this.fell = this.slot >= 0 ? this.c.w[this.slot] : 1;   // a whole squad, in a blast
    if (!this.m) {
      if (g.fullDeaths >= FULL_DEATHS) { this.dieInCrowd(dir, r, base); return; }
      this.takeModel();
      g.fullDeaths++;
    }
    const m = this.m;
    this.alive = false;
    this.state = 'dying';
    this.dyingT = 0;
    if (this.victim) { this.victim.release(this); this.victim = null; }
    // fall away from the bullet
    const local = dir.clone().applyAxisAngle(UP, -this.root.rotation.y);
    this.fallDir = local.z < 0 ? -1 : 1;
    if (r.headshot) {
      m.headG.userData.bleed = 0.8;
      g.fx.throwPart(m.headG, new THREE.Vector3(dir.x * 4 + rand(-1.2, 1.2), 3.5 + rand(0, 2.5), dir.z * 4 + rand(-1.2, 1.2)), 11, 6, 0.29 * this.scale);
      this.bleed = 0.9;
    }
    const bang = d.explode && !this.decoy;
    const gib = bang || (!d.boss && base >= this.maxHp * 1.15 && base >= 200);
    this.slain = { dir, head: r.headshot ? 1 : 0, gib: gib ? 1 : 0 };
    if (gib) {
      for (const part of [m.shL, m.shR]) {
        g.fx.throwPart(part, new THREE.Vector3(dir.x * 5 + rand(-3, 3), 3 + rand(0, 4), dir.z * 5 + rand(-3, 3)), 14, 5, 0.1 * this.scale);
      }
      if (!r.headshot) g.fx.throwPart(m.headG, new THREE.Vector3(dir.x * 5 + rand(-2, 2), 5 + rand(0, 3), dir.z * 5 + rand(-2, 2)), 12, 6, 0.29 * this.scale);
      g.fx.blood(m.torso.getWorldPosition(V1), dir, 30, 1.8);
    }
    if (bang) {
      const p = this.pos.clone();
      this.root.visible = false;
      this.removeMe = true;
      g.bloaterBlast(p, this.fell);
    }
    g.onZombieDown(this);
  }

  // One of many dying at once: the crowd drawing does the fall and throws the head and arms.
  dieInCrowd(dir, r, base) {
    const g = this.g, d = this.def, h = this.root.rotation.y, q = g.herd.now(this, g.wt);
    this.alive = false; this.state = 'dying'; this.diedAt = this.seenAt = g.wt;
    this.root.position.set(q.x, q.y, q.z); this.phase = q.phase;
    this.fx = dir.x; this.fz = dir.z; this.seed = Math.random() * 100;
    // what comes off: 1 head, 2 arms, 4 falls forward, 8 no body left
    const gib = d.explode || (!d.boss && base >= this.maxHp * 1.15 && base >= 200);
    this.off = (gib ? 3 : r.headshot ? 1 : 0) + (dir.x * Math.sin(h) + dir.z * Math.cos(h) < 0 ? 0 : 4) + (d.explode ? 8 : 0);
    if (gib) g.crowdBlood(V1.set(q.x, q.y + 0.89 * this.scale, q.z), dir);
    if (d.explode) g.bloaterBlast(this.pos.clone(), this.fell);
    g.onZombieDown(this);
  }

  update(dt) {
    const g = this.g, m = this.m, d = this.def, p = this.root.position;
    if (dt <= 0) return;
    if (this.puppet) { g.duelFollow(this, dt); return; }   // PvP: the other phone moves this one
    if (this.state === 'rise') {
      p.y += dt * (this.riseRate || 1.1) * this.scale;
      this.phase += dt * 5;
      if (m) { m.shL.rotation.x = -2.7 + Math.sin(this.phase) * 0.2; m.shR.rotation.x = -2.6 - Math.sin(this.phase) * 0.2; }
      if (Math.random() < 0.3) g.fx.puff(V1.set(p.x + rand(-0.4, 0.4), 0.1, p.z + rand(-0.4, 0.4)), 0x6a5a40, 0.4, 0.8, 1, 0.3);
      if (p.y >= 0) { p.y = 0; this.state = 'walk'; }
      return;
    }
    if (this.state === 'dying') return this.updateDeath(dt);
    if (this.state === 'dead') {
      this.deadT += dt;
      if (this.deadT > 4.5) { p.y -= dt * 0.35; if (p.y < -1.0 * this.scale) this.removeMe = true; }
      return;
    }
    this.groanT -= dt;
    if (this.groanT <= 0) { this.groanT = rand(10, 24); if (!this.ambient) g.groanAt(this); }
    if (this.react > 0) this.react = Math.max(0, this.react - dt * 3);

    if (this.state === 'walk' || this.state === 'chase') {
      let tx = this.target.x, tz = this.target.z;
      const s = g.survivors.length ? g.nearestSurvivor(p, 28) : null;
      if (s) {
        tx = s.pos.x; tz = s.pos.z;
        this.state = 'chase';
        if (Math.hypot(tx - p.x, tz - p.z) < 0.85 * Math.max(1, this.scale)) { this.state = 'grab'; this.victim = s; s.grab(this); return; }
      } else this.state = 'walk';
      if (this.lure) { tx = this.lure.x; tz = this.lure.z; }
      if (this.state === 'walk' && p.z >= this.target.z - 0.05) {
        this.state = 'attack';
        if (d.explode && !this.ambient && !this.decoy) { this.hp = 0; this.die(new THREE.Vector3(0, 0, -1), {}, 0); g.damageWall(100 * (this.dpsMult || 1), this); }
        return;
      }
      let dx = tx - p.x, dz = tz - p.z;
      const dist = Math.hypot(dx, dz) || 1;
      dx /= dist; dz /= dist;
      const R = 0.6 * this.scale;
      for (const o of g.world.obstacles) {
        const ox = p.x - o.x, oz = p.z - o.z;
        const od = Math.hypot(ox, oz) || 0.01;
        const rr = o.r + R;
        if (od < rr + 2.5) {
          let px = -oz / od, pz = ox / od;
          if (px * dx + pz * dz < 0) { px = -px; pz = -pz; }
          const w = (rr + 2.5 - od) / 2.5;
          // only steer when the obstacle is ahead
          if ((-ox) * dx + (-oz) * dz > -0.5) { dx += (px + ox / od * 0.5) * w * 1.4; dz += (pz + oz / od * 0.5) * w * 1.4; }
          if (od < rr) { p.x = o.x + ox / od * rr; p.z = o.z + oz / od * rr; }
        }
      }
      // keep a little room from the infected nearby (only the squares around this one, see CrowdGrid)
      const grid = g.grid, cells = grid.cells, cx = Math.floor(p.x / CROWD_CELL), cz = Math.floor(p.z / CROWD_CELL);
      const r = this.scale > CROWD_BIG ? 2 : 1, scan = ++grid.scan;
      for (let ix = cx - r; ix <= cx + r; ix++) {
        for (let iz = cz - r; iz <= cz + r; iz++) {
          const cell = cells.get(crowdKey(ix, iz));
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const z2 = cell[i];
            if (z2 === this || !z2.alive) continue;
            if (z2.scale > CROWD_BIG) { if (z2.crowdScan === scan) continue; z2.crowdScan = scan; }
            const q = z2.root.position, ox = p.x - q.x, oz = p.z - q.z;
            const od = ox * ox + oz * oz;
            const min = 0.7 * (this.scale + z2.scale) * 0.5;
            if (od < min * min && od > 0.0001) { const l = Math.sqrt(od), k = (min - l) * 0.5; p.x += ox / l * k; p.z += oz / l * k; }
          }
        }
      }
      const want = Math.atan2(dx, dz);
      this.heading = lerpAngle(this.heading, want, 1 - Math.exp(-dt * 4));
      const spd = this.speed * (1 - this.react * 0.85) * (this.horde && g.roarT > 0 ? g.roarPow : 1);
      p.x += Math.sin(this.heading) * spd * dt;
      p.z += Math.cos(this.heading) * spd * dt;
      if (!this.breach && p.z > WALL_Z - 0.6) p.z = WALL_Z - 0.6;
      this.root.rotation.y = this.heading;
      this.animWalk(dt, spd);
    } else if (this.state === 'attack') {
      this.root.rotation.y = lerpAngle(this.root.rotation.y, 0, 1 - Math.exp(-dt * 5));
      this.animAttack(dt);
      this.attackT -= dt;
      if (this.attackT <= 0) {
        this.attackT = 1.0;
        if (!this.ambient) g.damageWall(d.dps * (this.dpsMult || 1), this);
        else if (Math.random() < 0.3) g.fx.splinters(V1.set(p.x, 1.0, WALL_Z - 0.2), 3);
      }
    } else if (this.state === 'grab') {
      const v = this.victim;
      if (!v || !v.alive || v.state === 'climb') { this.victim = null; this.state = 'walk'; return; }
      this.root.rotation.y = lerpAngle(this.root.rotation.y, Math.atan2(v.pos.x - p.x, v.pos.z - p.z), 1 - Math.exp(-dt * 8));
      this.animAttack(dt, true);
    }
  }

  animWalk(dt, spd) {
    const m = this.m, d = this.def;
    this.phase += dt * (1.8 + spd * 1.7);
    this.spd = dt > 0 ? spd : this.spd;
    if (!m) return;
    const s = Math.sin(this.phase), c = Math.cos(this.phase);
    const amp = d.lean ? 0.95 : 0.55;
    m.hipL.rotation.x = s * amp;
    m.hipR.rotation.x = -s * amp;
    if (d.lean) {
      m.shL.rotation.x = -1.1 - s * 0.6;
      m.shR.rotation.x = -1.1 + s * 0.6;
    } else {
      m.shL.rotation.x = -1.42 + Math.sin(this.phase * 0.5) * 0.14;
      m.shR.rotation.x = -1.32 + Math.cos(this.phase * 0.5) * 0.14;
    }
    m.shL.rotation.z = -0.1; m.shR.rotation.z = 0.1;
    m.body.position.y = Math.abs(c) * 0.05;
    m.body.rotation.z = s * (d.boss ? 0.09 : 0.06);
    m.body.rotation.x = (d.lean || 0) - this.react * 0.45;
    m.neck.rotation.z = Math.sin(this.phase * 0.5) * 0.2;
    m.neck.rotation.x = 0.12;
  }

  animAttack(dt, grab = false) {
    const m = this.m;
    this.phase += dt * (grab ? 9 : 6.5);
    if (!m) return;
    const s = Math.sin(this.phase);
    m.shL.rotation.x = -1.95 + s * (grab ? 0.25 : 0.75);
    m.shR.rotation.x = -1.95 - s * (grab ? 0.25 : 0.75);
    m.hipL.rotation.x = 0.12; m.hipR.rotation.x = -0.12;
    m.body.rotation.x = 0.16 + s * 0.06 - this.react * 0.45;
    m.body.rotation.z = 0;
    m.neck.rotation.x = 0.25 + s * 0.1;
  }

  updateDeath(dt) {
    const m = this.m;
    this.dyingT += dt;
    const k = Math.min(1, this.dyingT / 0.55);
    const e = k * k;
    m.body.rotation.x += (this.fallDir * 1.5 * e - m.body.rotation.x) * Math.min(1, dt * 20);
    m.body.position.y = 0.17 * e;
    m.body.rotation.z *= 0.9;
    for (const h of [m.hipL, m.hipR]) h.rotation.x *= Math.max(0, 1 - dt * 6);
    m.shL.rotation.x += ((this.fallDir < 0 ? -2.9 : -0.3) - m.shL.rotation.x) * Math.min(1, dt * 6);
    m.shR.rotation.x += ((this.fallDir < 0 ? -2.6 : -0.5) - m.shR.rotation.x) * Math.min(1, dt * 6);
    if (this.bleed > 0) {
      this.bleed -= dt;
      this.g.fx.fountain(m.neck.getWorldPosition(V1), V2.set(0, 1, 0), 2);
    }
    if (k >= 1 && this.dyingT > 0.6) {
      this.state = 'dead'; this.deadT = 0;
      this.g.fx.puff(V1.set(this.pos.x, 0.15, this.pos.z), 0x8a7a60, 0.6 * this.scale, 0.9, 3, 0.3);
      this.g.fx.decal(this.pos, 0.6 * this.scale, 0x4a0606);
    }
  }
}

// One of the Survival crowd: everything about it that changes from frame to frame is in the crowd's lists.
class CrowdZombie extends Zombie {}
useRows(CrowdZombie);

// ---------------------------------------------------------------- survivors
class Survivor {
  constructor(g, x, z) {
    this.g = g;
    this.m = buildHumanoid({ ...survivorLook(), scale: rand(0.88, 0.98) });
    this.root = this.m.root;
    this.scale = this.root.scale.x;
    this.root.position.set(x, 0, z);
    for (const h of this.m.hit) h.userData.survivor = this;
    this.hp = 100;
    this.state = 'run';
    this.speed = rand(2.1, 2.5);
    this.target = new THREE.Vector3(rand(-10, 10), 0, WALL_Z - 0.4);
    this.heading = Math.atan2(this.target.x - x, this.target.z - z);
    this.phase = Math.random() * 6;
    this.grabbers = new Set();
    this.alive = true;
    this.removeMe = false;
    this.t = 0;
    this.helpT = rand(1, 4);
    g.actors.add(this.root);
  }
  get pos() { return this.root.position; }
  get free() { return this.alive && (this.state === 'run' || this.state === 'grabbed'); }

  grab(z) {
    this.grabbers.add(z);
    if (this.state === 'run') {
      this.state = 'grabbed';
      const g = this.g;
      if (g.time - (g.lastGrabAlert || 0) > 2) { g.lastGrabAlert = g.time; g.ui.feed('SURVIVOR GRABBED! SHOOT THE ATTACKER', 'bad'); g.audio.scream(g.panOf(this.pos)); }
    }
  }
  release(z) { this.grabbers.delete(z); if (this.grabbers.size === 0 && this.state === 'grabbed') this.state = 'run'; }

  kill(friendly = false) {
    if (!this.alive) return;
    this.alive = false;
    this.state = 'dying';
    this.dyingT = 0;
    for (const z of this.grabbers) { z.victim = null; z.state = 'walk'; }
    this.grabbers.clear();
    if (this.m.marker) this.m.marker.visible = false;
    this.g.fx.blood(this.m.torso.getWorldPosition(V1), V2.set(0, 0, -1), 16);
    this.g.audio.scream(this.g.panOf(this.pos));
    this.g.onSurvivorLost(this, friendly);
  }

  update(dt) {
    const m = this.m, p = this.root.position, g = this.g;
    this.t += dt;
    if (m.marker) { m.marker.position.y = 2.35 + Math.sin(this.t * 4) * 0.12; m.marker.rotation.y += dt * 2.5; }
    if (this.state === 'run') {
      let dx = this.target.x - p.x, dz = this.target.z - p.z;
      const dist = Math.hypot(dx, dz) || 1;
      dx /= dist; dz /= dist;
      for (const o of g.world.obstacles) {
        const ox = p.x - o.x, oz = p.z - o.z, od = Math.hypot(ox, oz) || 0.01, rr = o.r + 0.5;
        if (od < rr + 2.5 && (-ox) * dx + (-oz) * dz > -0.5) {
          let px = -oz / od, pz = ox / od;
          if (px * dx + pz * dz < 0) { px = -px; pz = -pz; }
          const w = (rr + 2.5 - od) / 2.5;
          dx += (px + ox / od * 0.5) * w * 1.4; dz += (pz + oz / od * 0.5) * w * 1.4;
        }
        if (od < rr) { p.x = o.x + ox / od * rr; p.z = o.z + oz / od * rr; }
      }
      for (const z of g.zombies) {
        if (!z.alive) continue;
        const ox = p.x - z.pos.x, oz = p.z - z.pos.z, od = Math.hypot(ox, oz);
        if (od < 6 && od > 0.01) { const w = (6 - od) / 6 * 0.9; dx += ox / od * w; dz += oz / od * w * 0.4; }
      }
      this.heading = lerpAngle(this.heading, Math.atan2(dx, dz), 1 - Math.exp(-dt * 5));
      p.x += Math.sin(this.heading) * this.speed * dt;
      p.z += Math.cos(this.heading) * this.speed * dt;
      this.root.rotation.y = this.heading;
      this.phase += dt * 11;
      const s = Math.sin(this.phase);
      m.hipL.rotation.x = s * 0.9; m.hipR.rotation.x = -s * 0.9;
      m.shL.rotation.x = -s * 0.9; m.shR.rotation.x = s * 0.9;
      m.body.position.y = Math.abs(Math.cos(this.phase)) * 0.08;
      m.body.rotation.x = 0.15;
      this.helpT -= dt;
      if (this.helpT <= 0) { this.helpT = rand(4, 8); }
      if (p.z >= WALL_Z - 0.9) { this.state = 'climb'; this.climbT = 0; }
    } else if (this.state === 'grabbed') {
      this.hp -= 30 * this.grabbers.size * dt;
      this.phase += dt * 14;
      const s = Math.sin(this.phase);
      m.shL.rotation.x = -2.6 + s * 0.5; m.shR.rotation.x = -2.6 - s * 0.5;
      m.hipL.rotation.x = s * 0.2; m.hipR.rotation.x = -s * 0.2;
      m.body.rotation.z = s * 0.15;
      if (Math.random() < dt * 2) g.fx.blood(m.torso.getWorldPosition(V1), V2.set(rand(-1, 1), 0, rand(-1, 1)), 3);
      if (this.hp <= 0) this.kill();
    } else if (this.state === 'climb') {
      this.climbT += dt;
      p.y = Math.sin(Math.min(1, this.climbT / 0.9) * Math.PI) * 1.4;
      p.z += dt * 1.6;
      m.shL.rotation.x = -2.8; m.shR.rotation.x = -2.8;
      if (this.climbT > 0.9) { this.removeMe = true; this.alive = false; g.onSurvivorSaved(this); }
    } else if (this.state === 'dying') {
      this.dyingT += dt;
      const k = Math.min(1, this.dyingT / 0.6);
      m.body.rotation.x = 1.5 * k * k;
      m.body.position.y = 0.17 * k;
      if (this.dyingT > 6) { p.y -= dt * 0.3; if (p.y < -1) this.removeMe = true; }
    }
  }
}

// ---------------------------------------------------------------- weapon viewmodel
function flashTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  const gr = x.createRadialGradient(64, 64, 2, 64, 64, 62);
  gr.addColorStop(0, 'rgba(255,255,235,1)'); gr.addColorStop(0.25, 'rgba(255,210,110,0.9)'); gr.addColorStop(1, 'rgba(255,120,30,0)');
  x.fillStyle = gr;
  x.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, r = i % 2 ? 26 : 62;
    x.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
  }
  x.closePath(); x.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Where each weapon class sits in front of the camera: hip position, aimed position, scale,
// and an extra scale for the armory showcase.
const POSE = {
  sniper: { rest: [0.19, -0.185, -0.5], ads: [0, -0.075, -0.3], scale: 0.66, show: 1 },
  auto: { rest: [0.17, -0.17, -0.46], ads: [0, -0.112, -0.36], scale: 0.62, show: 1.15 },
  pistol: { rest: [0.14, -0.14, -0.4], ads: [0, -0.098, -0.38], scale: 0.78, show: 1.9 },
  rocket: { rest: [0.2, -0.15, -0.52], ads: [0.068, -0.085, -0.34], scale: 0.5, show: 0.95 },
};

class ViewModel {
  constructor(camera) {
    this.holder = new THREE.Group();
    camera.add(this.holder);
    this.kick = 0; this.adsK = 0; this.reloadK = 0; this.boltK = 0; this.t = 0;
    this.raiseK = 0; this.raiseRate = 4;
    this.showcase = false; this.showT = 0;
    this.models = new Map();
    const tex = flashTexture();
    this.flashMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.flashT = 0;
    this._rest = new THREE.Vector3(); this._ads = new THREE.Vector3();
  }
  setWeapon(def) {
    let m = this.models.get(def.id);
    if (!m) {
      const { group, muzzle } = buildWeapon(def);
      const f = new THREE.Group();
      const a = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), this.flashMat);
      const b = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.5), this.flashMat);
      b.rotation.y = Math.PI / 2; b.position.z = -0.18; b.rotation.z = Math.PI / 2;
      const c = b.clone(); c.rotation.x = Math.PI / 2;
      f.add(a, b, c);
      f.scale.setScalar(def.cls === 'rocket' ? 1.8 : def.cls === 'pistol' ? 0.7 : def.cls === 'auto' ? 0.8 : 1);
      f.visible = false;
      muzzle.add(f);
      m = { group, muzzle, flash: f };
      this.holder.add(group);
      this.models.set(def.id, m);
    }
    for (const v of this.models.values()) v.group.visible = v === m;
    if (this.flash && this.flash !== m.flash) this.flash.visible = false;
    this.gun = m.group; this.muzzle = m.muzzle; this.flash = m.flash; this.def = def;
  }
  raise(time) { this.raiseK = 1; this.raiseRate = 1 / Math.max(0.1, time); }
  fire(strength = 1) { this.kick = Math.min(1, Math.max(this.kick, strength)); this.flashT = 0.05; this.flash.visible = true; this.flash.rotation.z = Math.random() * 6; }
  update(dt, g) {
    this.t += dt;
    this.kick = Math.max(0, this.kick - dt * 5.5);
    this.raiseK = Math.max(0, this.raiseK - dt * this.raiseRate);
    const wantAds = g.scoped ? 1 : 0;
    this.adsK += (wantAds - this.adsK) * Math.min(1, dt * 18);
    const r = g.rifle;
    const rel = g.reloading > 0 ? Math.sin(Math.min(1, 1 - g.reloading / r.reload) * Math.PI) : 0;
    this.reloadK += (rel - this.reloadK) * Math.min(1, dt * 12);
    const bolt = r.cls === 'sniper' && !r.semi && g.chamber > 0 && g.reloading <= 0 ? Math.sin(clamp(1 - g.chamber / r.bolt, 0, 1) * Math.PI) : 0;
    this.boltK += (bolt - this.boltK) * Math.min(1, dt * 20);
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.flash.visible = false; }
    const gun = this.gun;
    const P = POSE[this.def.cls] || POSE.sniper;
    if (this.showcase) {
      this.showT += dt;
      this.holder.visible = true;
      // park the weapon in the empty left half of the armory screen, side-on
      const cam = g.camera, d = 1.7;
      const halfH = d * Math.tan(cam.fov * Math.PI / 360), halfW = halfH * cam.aspect;
      const portrait = cam.aspect < 1;
      gun.position.set(portrait ? 0.1 : -halfW * 0.5 + 0.2, portrait ? halfH * 0.42 : halfH * 0.06, -d);
      gun.rotation.set(0.06, Math.PI / 2 + Math.sin(this.showT * 0.5) * 0.3, 0.04);
      gun.scale.setScalar((portrait ? 0.8 : Math.min(1.05, halfW * 0.62)) * P.show);
      if (gun.userData.warheads) for (const w of gun.userData.warheads) w.visible = true;
      if (gun.userData.hands) gun.userData.hands.visible = false;
      return;
    }
    if (gun.userData.hands) gun.userData.hands.visible = true;
    gun.scale.setScalar(P.scale);
    const bob = Math.sin(this.t * 1.6) * 0.004;
    gun.position.copy(this._rest.fromArray(P.rest)).lerp(this._ads.fromArray(P.ads), this.adsK);
    gun.position.y += bob - this.reloadK * 0.16 - this.boltK * 0.02 - this.raiseK * 0.3;
    const kf = r.cls === 'auto' ? 0.45 : 1;
    gun.position.z += this.kick * 0.07 * kf;
    gun.rotation.set(this.kick * 0.16 * kf - this.reloadK * 0.5 - this.raiseK * 0.8, 0.04 * (1 - this.adsK), this.reloadK * 0.5 + this.boltK * 0.25);
    if (gun.userData.bolt) gun.userData.bolt.position.z = 0.1 + this.boltK * 0.08;
    if (gun.userData.warheads) gun.userData.warheads.forEach((w, i) => { w.visible = i < g.ammo; });
    this.holder.visible = (g.state === 'playing' || g.state === 'over' || g.state === 'paused') && !g.scopeShown && !g.commander;
  }
}

// ---------------------------------------------------------------- game
export class Game {
  constructor(canvas, ui, audio) {
    this.ui = ui; this.audio = audio; this.snd = null;
    this.quiet = !canvas;   // no screen: a match played only in the bot's head (gym.js)
    this.renderer = canvas ? new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }) : ui;
    this.maxPR = Math.min(window.devicePixelRatio || 1, 2);
    this.pr = save.settings.quality === 'low' ? 1 : this.maxPR;
    this.renderer.setPixelRatio(this.pr);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.05, 2200);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.actors = new THREE.Group();
    this.scene.add(this.actors);
    this.fx = new FX(this.scene);
    this.gun = new ViewModel(this.camera);
    this.ray = new THREE.Raycaster();
    this.time = 0;
    this.state = 'menu';
    this.mode = null; this.duel = null;
    this.yaw = 0; this.pitch = -0.1;
    this.slots = {};
    this.cls = 'sniper';
    this.cur = { cls: 'sniper', w: weaponStats('ranger'), ammo: 0, reloading: 0, chamber: 0 };
    this.switchT = 0; this.spread = 0; this.rockets = [];
    this.scoped = false; this.scopeShown = false; this.zoomT = 0.6;
    this.fov = BASE_FOV;
    this.recoil = 0; this.recoilYaw = 0; this.shake = 0;
    this.zombies = []; this.survivors = []; this.hitList = null;
    this.grid = new CrowdGrid();
    this.crowd = new Crowd(); this.models = [];   // Survival: the crowd's lists, and the fallen with a full model
    this.queue = []; this.streams = []; this.timers = [];
    this.wt = 0;              // time in the world: stops in pauses and the kill cam, slows in Focus
    this.herd = null; this.herdOn = false; this.blasts = []; this.fullDeaths = 0; this.stains = 0; this.bloodDrops = 0; this.bloodPuffs = 0;
    this.focusT = 0;
    this.kc = null;
    this.lastKillcam = -99;
    this.mapIndex = -1;
    this.menuT = 0;
    this.perf = { t: 0, n: 0 };
    this.bullet = this.makeBullet();
    this.rocketProto = buildRocketProjectile();
    this.refreshLoadout();
    this.loadMap(0);
    this.resize();
  }

  // The weapon in hand. Ammo, reload and chamber timers live on its loadout slot.
  get rifle() { return this.cur.w; }
  get ammo() { return this.cur.ammo; }
  set ammo(v) { this.cur.ammo = v; }
  get reloading() { return this.cur.reloading; }
  set reloading(v) { this.cur.reloading = v; }
  get chamber() { return this.cur.chamber; }
  set chamber(v) { this.cur.chamber = v; }

  makeBullet() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(CYL, bas(0xd8a640));
    body.scale.set(0.042, 0.19, 0.042); body.rotation.x = Math.PI / 2;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.1, 10), bas(0xb07a3a));
    tip.rotation.x = Math.PI / 2; tip.position.z = 0.145;
    g.add(body, tip);
    g.visible = false;
    this.scene.add(g);
    return g;
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setQuality(q) {
    save.settings.quality = q; persist();
    this.pr = q === 'low' ? 1 : this.maxPR;
    this.renderer.setPixelRatio(this.pr);
    this.resize();
  }

  // Put a weapon into its class slot of the loadout.
  equip(id) {
    const w = weaponById(id);
    save.loadout[w.cls] = id;
    persist();
    this.refreshLoadout();
  }

  // One slot per class the player owns a weapon for. The sniper and pistol slots are always filled.
  refreshLoadout() {
    this.slots = {};
    for (const c of CLASSES) {
      let id = save.loadout[c.key];
      if (!id || !save.owned[id]) id = c.key === 'sniper' ? 'ranger' : c.key === 'pistol' ? 'service' : null;
      if (!id) continue;
      const w = weaponStats(id, upgOf(id));
      this.slots[c.key] = { cls: c.key, w, ammo: w.mag, reloading: 0, chamber: 0 };
    }
    this.cls = 'sniper';
    this.cur = this.slots.sniper;
    this.switchT = 0; this.spread = 0;
    this.gun.setWeapon(this.cur.w);
  }

  loadMap(i) {
    if (this.mapIndex === i && this.world) return;
    if (this.world) { this.scene.remove(this.world.root); this.world.dispose(); }
    this.clearActors();
    this.mapIndex = i;
    const M = MAPS[i];
    this.world = buildWorld(M);
    this.scene.add(this.world.root);
    this.audio.setPlace(i);
    this.scene.fog = new THREE.Fog(M.fog, M.fogNear, M.fogFar);
    this.scene.background = new THREE.Color(M.fog);
    this.rebuildHittables();
  }

  clearActors() {
    for (const z of this.zombies) if (z.m) { this.actors.remove(z.root); disposeOwned(z.root); }
    for (const s of this.survivors) { this.actors.remove(s.root); disposeOwned(s.root); }
    this.zombies = []; this.survivors = []; this.models = [];
    this.grid.clear(); this.crowd.clear(); this.blasts = [];
    this.fx.clear();
    this.timers = [];
    for (const k of this.rockets) this.scene.remove(k.mesh);
    this.rockets = [];
  }

  // Everything a shot can hit: scenery first, then the living. Built when something is fired, not on every
  // spawn and death, so a blast that kills thousands builds it once.
  get hittables() {
    if (this.hitList) return this.hitList;
    const list = this.world ? [...this.world.colliders] : [];
    if (!this.herdOn) for (const z of this.zombies) if (z.alive) list.push(...z.hitMeshes());
    for (const s of this.survivors) if (s.alive) list.push(...s.m.hit);
    if (this.duel) for (const C of this.duel.boxes) list.push(C.m.box);
    return (this.hitList = list);
  }

  rebuildHittables() { this.hitList = null; }

  later(t, fn, real = false) { this.timers.push({ t, fn, real }); }

  // ------------------------------------------------------------ mission setup
  startCampaign(index) {
    this.herdOn = false;
    this.bankProgress(true);
    const L = LEVELS[index];
    this.mode = 'campaign';
    this.level = L;
    this.begin(L.map);
    this.hpMult = L.hpMult; this.speedMult = L.speedMult; this.maxAlive = L.maxAlive;
    this.queue = this.buildQueue(L.comp, L.waves);
    if (L.type === 'boss') {
      const at = Math.max(2, Math.floor(this.queue.length * 0.25));
      this.queue.splice(at, 0, { boss: true });
    }
    if (L.type === 'rescue') {
      this.survivorQueue = L.survivors;
      this.survivorT = 2.5;
      this.maxAlive = Math.min(this.maxAlive, 9);
    }
    const sub = L.type === 'defend' ? 'Eliminate every infected' : L.type === 'rescue' ? `Save at least ${L.required} survivors` : `Kill the ${L.boss.name}`;
    this.ui.banner(L.name.toUpperCase(), sub);
  }

  startSurvival(mapIndex) {
    this.bankProgress(true);
    this.bestAtStart = save.best[MAPS[mapIndex].id] || 0;
    this.mode = 'survival';
    this.herdOn = true;
    if (!this.herd) this.herd = new Herd(this.scene, ZOMBIES, WALL_Z);
    this.level = { type: 'survival', map: mapIndex, name: 'Survival' };
    this.begin(mapIndex);
    this.wave = 0;
    this.clearedWave = 0;
    this.pot = 0; this.potLost = 0;
    this.nextSurvivalWave();
  }

  // The infected of one survival wave, each tagged with that wave's toughness so waves sent early keep their own.
  survivalQueue(n) {
    const W = survivalWave(n);
    const q = this.buildQueue(W.comp, 1).map(e => ({ ...e, hm: W.hpMult, sm: W.speedMult }));
    if (W.boss) q.splice(3, 0, { boss: true, name: W.boss.name, hpMult: W.boss.hpMult * W.hpMult });
    return { W, q };
  }

  // A survival wave coming onto the field, one infected every 0.7 to 2.4 s. A wave too big to be out within
  // WAVE_OUT seconds at that pace comes faster. Nothing limits how many are on the field.
  waveStream(q, delay) {
    return { q, spawnT: delay, pace: Math.min(1, WAVE_OUT / (q.length * 1.55)) };
  }

  nextSurvivalWave() {
    this.wave++;
    const { W, q } = this.survivalQueue(this.wave);
    this.hpMult = 1; this.speedMult = W.speedMult;
    this.queue = [];
    this.waveBonus = W.bonus;
    this.streams = [this.waveStream(q, this.wave === 1 ? 2.5 : rand(0.7, 2.4))];   // waves still coming out, side by side
    this.pendingBonus = W.bonus;     // clear bonuses owed once the field is empty
    this.wavesInClear = 1;           // waves fought since the last clear (more if some were sent early)
    this.pot = 0;                    // cash at stake from waves sent early, banked when the field is clear
    this.waveBreak = 2.5;
    if (this.bankedPot) {
      this.ui.banner(`BANKED +$${this.bankedPot.toLocaleString('en-US')}`, `Wave ${this.wave} next · wave bonus +$${this.waveBonus}`);
      this.bankedPot = 0;
    } else this.ui.banner(`WAVE ${this.wave}`, this.wave === 1 ? 'Hold out as long as you can' : `Wave bonus +$${this.waveBonus}`);
    this.audio.horn();
  }

  begin(mapIndex) {
    this.clearHorde();
    this.loadMap(mapIndex);
    this.clearActors();
    this.rebuildHittables();
    this.refreshLoadout();
    this.wallMax = WALL_LEVELS[save.wall].hp;
    this.wallHp = this.wallMax;
    this.world.barricade.setHealth(1);
    this.scoped = false; this.scopeShown = false;
    this.yaw = 0; this.pitch = -0.12;
    this.focusT = 0; this.audio.setFocus(false); this.ui.focus(false);
    this.stats = { kills: 0, heads: 0, shots: 0, hits: 0, earned: 0, saved: 0, lost: 0, friendly: 0 };
    this.banked = { cash: 0, kills: 0, heads: 0, shots: 0, hits: 0 };
    this.streams = [];
    this.pot = 0; this.potLost = 0;
    this.committed = false; this.pendingResult = null;
    this.streak = 0;
    this.spawnT = 2.5; this.waveBreak = 0; this.waveNum = 1;
    this.ending = null; this.bossDead = false; this.boss = null;
    this.survivorQueue = 0;
    this.lastKillcam = this.time;
    this.state = 'playing';
    this.gun.showcase = false;
    this.ui.setScoped(false);
  }

  buildQueue(comp, waves) {
    const list = [];
    for (const [type, n] of Object.entries(comp)) for (let i = 0; i < n; i++) list.push(type);
    shuffle(list);
    // open with a few walkers so the player can settle in
    const front = [];
    for (let i = 0; i < list.length && front.length < 3; i++) {
      if (list[i] === 'walker') { front.push(list.splice(i, 1)[0]); i--; }
    }
    const ordered = front.concat(list);
    const q = [];
    const per = Math.ceil(ordered.length / waves);
    for (let w = 0; w < waves; w++) {
      if (w > 0) q.push({ wave: w + 1 });
      for (const t of ordered.slice(w * per, (w + 1) * per)) q.push({ type: t });
    }
    return q;
  }

  aliveCount() { if (this.herdOn) return this.crowd.alive; let n = 0; for (const z of this.zombies) if (z.alive) n++; return n; }
  remainingCount() {
    const coming = this.streams.reduce((a, st) => a + st.q.length, 0);
    return this.queue.filter(q => q.type || q.boss).length + coming + this.aliveCount();
  }

  spawnZombie(type, o = {}) {
    let x = 0, z = -80, tries = 0;
    const rescueNear = this.level?.type === 'rescue' && Math.random() < 0.55;
    const runners = this.survivors.filter(s => s.free);
    do {
      if (rescueNear && runners.length) {
        const s = pick(runners);
        x = s.pos.x + (Math.random() < 0.5 ? -1 : 1) * rand(5, 15);
        z = s.pos.z + rand(8, 24);
        if (Math.hypot(x - s.pos.x, z - s.pos.z) < 8) continue;
      } else {
        const a = rand(-0.95, 0.95), r = rand(52, 106);
        x = Math.sin(a) * r; z = -Math.cos(a) * r;
      }
      x = clamp(x, -44, 44); z = clamp(z, -118, rescueNear ? -30 : -38);
      tries++;
    } while (tries < 14 && this.world.obstacles.some(ob => Math.hypot(ob.x - x, ob.z - z) < ob.r + 1.2));
    const rise = !o.ambient && type !== 'boss' && Math.random() < 0.3;
    const zb = new (this.herdOn ? CrowdZombie : Zombie)(this, type, x, z, { hpMult: (o.hpMult || 1) * (o.waveHp || this.hpMult || 1), speedMult: o.waveSp || this.speedMult || 1, rise, name: o.name, ambient: o.ambient });
    this.zombies.push(zb);
    this.rebuildHittables();
    return zb;
  }

  createZombie(type, x, z, o = {}) {
    const zb = new (this.herdOn ? CrowdZombie : Zombie)(this, type, x, z, o);
    this.zombies.push(zb);
    this.rebuildHittables();
    return zb;
  }

  spawnSurvivor() {
    const a = rand(-0.7, 0.7), r = rand(95, 112);
    const s = new Survivor(this, clamp(Math.sin(a) * r, -40, 40), clamp(-Math.cos(a) * r, -118, -90));
    this.survivors.push(s);
    this.rebuildHittables();
    this.ui.feed('SURVIVOR SPOTTED. COVER THEM', 'good');
    this.audio.chime();
  }

  nearestSurvivor(p, maxD) {
    let best = null, bd = maxD * maxD;
    for (const s of this.survivors) {
      if (!s.free) continue;
      const dx = s.pos.x - p.x, dz = s.pos.z - p.z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  updateSpawner(dt, real) {
    if (this.level?.type === 'rescue' && this.survivorQueue > 0) {
      this.survivorT -= dt;
      if (this.survivorT <= 0) { this.survivorQueue--; this.survivorT = rand(9, 13); this.spawnSurvivor(); }
    }
    if (this.waveBreak > 0) { this.waveBreak -= dt; return; }
    if (this.mode === 'survival') {
      for (const st of this.streams) {
        st.spawnT -= real;   // waves arrive on real time, even when slow frames slow the game down
        while (st.spawnT <= 0 && st.q.length) {   // a big wave can owe several in one frame
          const e = st.q.shift();
          if (e.boss) this.spawnBoss(e);
          else this.spawnZombie(e.type, { waveHp: e.hm, waveSp: e.sm });
          st.spawnT += rand(0.7, 2.4) * st.pace;
        }
      }
      this.streams = this.streams.filter(st => st.q.length);
    }
    if (!this.queue.length) {
      if (this.mode === 'survival' && !this.streams.length && this.aliveCount() === 0) {
        this.stats.earned += this.pendingBonus;
        this.ui.feed(this.wavesInClear > 1 ? `WAVES ${this.wave - this.wavesInClear + 1}-${this.wave} CLEARED  +$${this.pendingBonus}`
          : `WAVE ${this.wave} CLEARED  +$${this.pendingBonus}`, 'gold');
        if (this.pot > 0) {
          this.stats.earned += this.pot;
          this.stats.potBanked = (this.stats.potBanked || 0) + this.pot;
          this.bankedPot = this.pot;   // announced by the next wave's banner
          this.ui.feed(`POT BANKED  +$${this.pot.toLocaleString('en-US')}`, 'gold');
          this.audio.chime(); this.audio.buy();
          this.pot = 0;
        }
        this.clearedWave = this.wave;
        this.bankProgress(true);
        this.nextSurvivalWave();
        return;
      }
      if (this.level?.type === 'rescue' && (this.survivorQueue > 0 || this.survivors.some(s => s.free))) {
        this.queue = this.buildQueue({ walker: 4, runner: 2 }, 1);
      }
      return;
    }
    const head = this.queue[0];
    if (head.wave) {
      if (this.aliveCount() === 0) {
        this.queue.shift();
        this.waveNum = head.wave;
        this.ui.banner(`WAVE ${head.wave}`, `${this.remainingCount()} infected incoming`);
        this.audio.horn();
        this.waveBreak = 3;
      }
      return;
    }
    if (head.boss) {
      if (this.aliveCount() > 2) return;
      this.queue.shift();
      this.spawnBoss(head);
      return;
    }
    this.spawnT -= dt;
    if (this.spawnT > 0 || this.aliveCount() >= this.maxAlive) return;
    this.queue.shift();
    this.spawnZombie(head.type, { waveHp: head.hm, waveSp: head.sm });
    this.spawnT = rand(0.7, 2.4) * (this.level?.type === 'rescue' ? 1.3 : 1);
  }

  spawnBoss(e) {
    const bname = e.name || this.level.boss?.name || 'Butcher';
    const b = this.spawnZombie('boss', { hpMult: e.hpMult || this.level.boss?.hpMult || 1, name: bname });
    b.isBoss = true;
    this.boss = b;
    this.ui.banner(`THE ${bname.toUpperCase()}`, 'Aim for the head');
    this.audio.horn();
    this.later(0.4, () => this.audio.groan(this.panOf(b.pos), 0.6, 0.75));
    return b;
  }

  // Survival: what sending the next wave early adds to the pot: $12 for every infected on the field right now
  // (not the ones still to spawn), and nothing once fewer than 5 are left in total. The pot is paid when the
  // field is clear and lost if the wall falls first.
  potOpen() { return this.remainingCount() >= POT_MIN_LEFT; }
  nextPotAdd() {
    return this.potOpen() ? POT_PER_INFECTED * this.aliveCount() : 0;
  }

  // Survival: start the next wave immediately, on top of whatever is still on the field.
  sendNextWave() {
    if (this.mode !== 'survival' || this.state !== 'playing' || this.ending) return;
    const add = this.nextPotAdd();
    this.pot += add;
    this.wave++;
    const { W, q } = this.survivalQueue(this.wave);
    this.streams.push(this.waveStream(q, 0));
    this.pendingBonus += W.bonus;
    this.wavesInClear++;
    this.speedMult = W.speedMult;
    this.waveBonus = W.bonus;
    this.waveBreak = 0;
    this.ui.banner(`WAVE ${this.wave} SENT EARLY`, this.pot > 0 ? `Pot $${this.pot.toLocaleString('en-US')} · clear the field to bank it` : 'Nothing added to the pot');
    this.ui.feed(add > 0 ? `WAVE ${this.wave} SENT  +$${add.toLocaleString('en-US')} TO POT` : `WAVE ${this.wave} SENT  NO POT`, add > 0 ? 'gold' : 'dim');
    this.audio.horn();
  }

  // ------------------------------------------------------------ events
  panOf(p) {
    const dx = p.x - EYE.x, dz = p.z - EYE.z;
    const l = Math.hypot(dx, dz) || 1;
    return clamp((dx * Math.cos(this.yaw) - dz * Math.sin(this.yaw)) / l, -1, 1);
  }

  groanAt(z) {
    if (this.snd) { this.snd.groan(z); return; }
    const d = Math.hypot(z.pos.x, z.pos.z);
    const vol = (z.def.boss ? 0.6 : 0.3) * clamp(1 - d / 130, 0.05, 1);
    this.audio.groan(this.panOf(z.pos), vol, z.def.boss ? 0.75 : z.def.lean ? 1.25 : 1);
  }

  damageWall(amount, z) {
    if (this.state !== 'playing' && this.state !== 'killcam') return;
    if (this.wallHp <= 0) return;
    if (this.mode === 'horde') {
      // the player is attacking this wall; damage feeds the horde extra brains
      if (this.ending) return;
      const a = Math.min(amount, this.wallHp);
      this.wallHp -= a;
      this.hstats.dmg += a;
      this.brains += a * 0.05 * (this.level.feeds ? this.level.feeds / this.wallMax : 1);   // a tougher wall feeds no more in all
      this.world.barricade.setHealth(this.wallHp / this.wallMax);
      this.fx.splinters(V1.set(z.pos.x, 0.9, WALL_Z - 0.1), z.def.boss ? 14 : 5);
      if (Math.random() < 0.4 || z.def.boss) this.audio.wood(this.panOf(z.pos), z.def.boss ? 0.6 : 0.25);
      return;
    }
    if (this.duel) { if (this.ending) return; this.duelBite(Math.min(amount, this.wallHp), z); }
    this.wallHp = Math.max(0, this.wallHp - amount);
    this.world.barricade.setHealth(this.wallHp / this.wallMax);
    this.fx.splinters(V1.set(z.pos.x, 0.9, WALL_Z - 0.1), z.def.boss ? 14 : 5);
    if ((Math.random() < 0.6 || z.def.boss) && this.time - (this.lastWood || 0) > (this.duel ? 0.1 : 0.04)) { this.lastWood = this.time; this.audio.wood(this.panOf(z.pos), z.def.boss ? 0.7 : 0.3); }   // 25 a second at most
    if (z.def.boss) this.shake += 0.8;
    if (!this.commander) this.ui.wallHit();
  }

  crowdDust(x, z) { this.fx.puff(V1.set(x + rand(-0.4, 0.4), 0.1, z + rand(-0.4, 0.4)), 0x6a5a40, 0.4, 0.8, 1, 0.3); }
  crowdStain(x, z, scale, off) {
    if (off & 8 || this.stains-- <= 0) return;
    this.fx.puff(V1.set(x, 0.15, z), 0x8a7a60, 0.6 * scale, 0.9, 3, 0.3);
    this.fx.decal(V1.set(x, 0, z), 0.6 * scale, 0x4a0606);
  }
  // Blood for one infected in a big blast. The pools hold 500 drops and 260 puffs, so more would only replace these.
  crowdBlood(p, dir) {
    if (this.bloodDrops > 0) { this.bloodDrops--; this.fx.blood(p, dir, 30, 1.8); }
    else if (this.bloodPuffs > 0) this.fx.puff(p, 0x7a1010, 0.25, 0.45, 2);
    this.bloodPuffs--;
  }

  explodeAt(p, radius, dmg, o = {}) {
    this.bloodPuffs = 130;
    this.fx.explosion(p, radius / 6);
    if (this.duel) this.duelBoom(p, radius, dmg, o);
    const d0 = Math.hypot(p.x, p.z);
    if (this.time - (this.lastBoom ?? -1) > 0.04) { this.lastBoom = this.time; this.audio.explosion(clamp(1.2 - d0 / 120, 0.3, 1)); }
    this.shake += d0 < 30 ? 1.4 : 0.5;
    let kills = 0;
    const near = this.herdOn ? this.crowd.within(p.x, p.z, radius).map(i => this.crowd.who[i]) : this.zombies;
    for (const z of near) {
      if (!z.alive) continue;
      const q = z.pos, d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d > radius) continue;
      const dir = V2.set(q.x - p.x, 0.5, q.z - p.z).normalize().clone();
      // in Horde mode the bloater's blast is softened for the player's own horde
      const f = this.mode === 'horde' && o.fromBloater ? 0.6 : 1;
      const out = z.hit('body', o.rocket || o.mortar ? dmg : 0, null, dir, { dmg: dmg * f * (1 - d / radius * 0.6), headshot: false });
      if (out.killed) { kills += z.fell; this.onKill(z, false, true, kills > 3); }
    }
    if (!o.mortar) for (const s of this.survivors) if (s.alive && s.state !== 'climb' && Math.hypot(s.pos.x - p.x, s.pos.z - p.z) < radius * 0.7) s.kill();
    if (o.fromBloater && p.z > WALL_Z - 5) this.damageWall(120, { pos: p, def: {} });
    if (o.rocket) {
      // a rocket that lands next to your own wall damages it (only so much, or a fully upgraded one would flatten it)
      const dx = Math.max(0, Math.abs(p.x) - WALL_HALF), dw = Math.hypot(dx, p.z - WALL_Z), reach = Math.min(radius, OWN_WALL.reach);
      if (dw < reach) {
        this.damageWall(Math.min(dmg, OWN_WALL.dmg) * 0.12 * (1 - dw / reach), { pos: p, def: {}, own: true });
        if (this.time - (this.lastBlastWarn || 0) > 4) {
          this.lastBlastWarn = this.time;
          if (this.commander) this.ui.feed('THEIR ROCKET HIT THEIR OWN WALL', 'good');
          else this.ui.feed('YOUR BLAST HIT THE WALL', 'bad');
        }
      }
    }
    if (kills >= 2 && !o.silent) {
      if (this.commander) this.ui.feed(`${kills} OF YOURS CAUGHT IN THE BLAST`, 'bad');
      else this.ui.feed(`CHAIN REACTION ×${kills}`, 'gold');
    }
  }

  // A bloater goes off a moment after it falls. In a packed crowd they take each other along by the thousand, so there all
  // the blasts of a frame are worked out together.
  bloaterBlast(p, n) {
    if (this.duel && !this.duel.host) return;   // PvP: the other phone works it out and says so
    if (this.herdOn && this.crowd.packed || n > 1) this.blasts.push({ x: p.x, z: p.z, n, at: this.wt + 0.08 });
    else this.later(0.08, () => this.explodeAt(p, 6, 340, { fromBloater: true }));
  }
  manyBlasts() {
    const due = this.blasts.filter(b => b.at <= this.wt);
    if (!due.length) return;
    this.blasts = this.blasts.filter(b => b.at > this.wt);
    this.bloodPuffs = 130;
    let atWall = 0, kills = 0, near = 0;
    for (const b of due) { if (b.z > WALL_Z - 5) atWall += b.n; near = Math.max(near, 1.2 - Math.hypot(b.x, b.z) / 120); }
    for (const b of shuffle(due.slice()).slice(0, 12)) {   // more would not be seen
      this.fx.explosion(new THREE.Vector3(b.x, 0, b.z), 1);
      this.shake += Math.hypot(b.x, b.z) < 30 ? 1.4 : 0.5;
    }
    if (this.time - (this.lastBoom ?? -1) > 0.04) { this.lastBoom = this.time; this.audio.explosion(clamp(near, 0.3, 1)); }
    this.crowd.reached(due, 6, (i, force, x, z) => {
      const it = this.crowd.who[i], dir = new THREE.Vector3(x, 0.5, z).normalize();
      if (it.hit('body', 0, null, dir, { dmg: 340 * force, headshot: false }).killed) { kills += it.fell; this.onKill(it, false, true, kills > 3); }
    });
    if (atWall) this.damageWall(120 * atWall, { pos: due[0], def: {} });
    if (kills >= 2) this.ui.feed(`CHAIN REACTION ×${kills}`, 'gold');
  }

  onZombieDown(z) {
    this.rebuildHittables();
    if (this.duel) this.duelFell(z);
    if (z === this.boss) { this.bossDead = true; }
  }

  onKill(z, headshot, explosive = false, quiet = false) {
    if (this.mode === 'horde') { this.onUnitLost(z, headshot); return; }
    if (this.state !== 'playing' && this.state !== 'killcam') return;
    if (z.ambient) return;
    const mine = !this.commander;   // the bot's kills pay the bot, without a word on the horde's screen
    if (z.decoy) { if (!explosive && mine) this.ui.feed('THAT WAS A FAKE', 'dim'); return; }
    const d = z.def;
    let cash = this.duel ? this.duelBounty(z) : d.cash;
    if (headshot) cash = Math.round(cash * 1.5);
    if (this.snd && mine) this.snd.kill(headshot);
    cash *= z.fell;
    this.stats.kills += z.fell;
    cash = this.earn(cash);
    if (!mine) { if (headshot) this.stats.heads++; return; }
    if (headshot) {
      this.stats.heads++;
      this.streak++;
      this.headDue = true;   // shown by showHeadshot(), which very fast guns can't flood
      this.showHeadshot();
    } else if (!explosive) {
      this.streak = 0;
    }
    if (d.boss || (!quiet && this.feedRoom >= 1 && this.feedRoom--)) this.ui.feed(`${(d.boss ? z.name : d.name).toUpperCase()}${z.fell > 1 ? ` ×${z.fell}` : ''}${headshot ? '  HEADSHOT' : explosive ? '  BLAST' : ''}  +$${cash}`, headshot ? 'head' : '');
    if (d.boss) { this.ui.banner(`${z.name.toUpperCase()} DOWN`, `+$${cash}`); this.shake += 1; }
  }

  onSurvivorSaved(s) {
    this.stats.saved++;
    this.stats.earned += 100;
    this.ui.feed('SURVIVOR SAFE  +$100', 'good');
    this.audio.chime();
  }

  onSurvivorLost(s, friendly) {
    this.stats.lost++;
    if (friendly) {
      this.stats.friendly++;
      this.stats.earned = Math.max(0, this.stats.earned - 150);
      this.ui.bigText('FRIENDLY FIRE', 'bad');
      this.ui.feed('YOU SHOT A SURVIVOR  -$150', 'bad');
    } else this.ui.feed('SURVIVOR LOST', 'bad');
    this.rebuildHittables();
  }

  // ------------------------------------------------------------ player actions
  zoomLevel() { const r = this.rifle; return r.cls === 'sniper' ? 2 + (r.zoom - 2) * this.zoomT : r.zoom; }

  // Current bullet spread drawn as the crosshair gap, in CSS pixels.
  spreadPx() {
    const s = this.spread * (this.scopeShown ? 0.5 : 1);
    return s / Math.tan(this.camera.fov * Math.PI / 360) * window.innerHeight / 2;
  }

  // Bullet damage after range falloff (automatics and pistols lose punch at distance).
  damageAt(dist) {
    const r = this.rifle;
    if (!r.falloff) return r.dmg;
    const [a, b, m] = r.falloff;
    const t = clamp((dist - a) / (b - a), 0, 1);
    return r.dmg * (1 - t * (1 - m));
  }

  switchWeapon(cls) {
    if (this.state !== 'playing' || !this.slots[cls] || cls === this.cls) return;
    if (this.scoped) this.toggleScope(false);
    this.cls = cls;
    this.cur = this.slots[cls];
    this.gun.setWeapon(this.cur.w);
    this.gun.raise(this.cur.w.swap);
    this.switchT = this.cur.w.swap;
    this.spread = 0;
    if (!this.commander) this.audio.draw(this.cur.w);
    const slot = this.cur;
    if (slot.ammo === 0 && slot.reloading <= 0) this.later(slot.w.swap, () => this.startReload(slot), true);
  }

  look(dx, dy) {
    if (this.state !== 'playing') return;
    const k = save.settings.sens * (this.camera.fov * Math.PI / 180) / Math.max(320, window.innerHeight) * 1.15;
    this.yaw -= dx * k;
    this.pitch -= dy * k * (save.settings.invertY ? -1 : 1);
    this.yaw = clamp(this.yaw, -1.22, 1.22);
    this.pitch = clamp(this.pitch, -0.86, 0.32);
  }

  toggleScope(on = !this.scoped) {
    if (this.state !== 'playing') return;
    this.scoped = on;
    if (!on) { this.scopeShown = false; this.ui.setScoped(false); }
    this.audio.click(0, on ? 1400 : 1000, 0.15);
  }

  setZoom(t) { this.zoomT = clamp(t, 0, 1); }

  // Reloads keep running even after you switch to another weapon.
  startReload(slot = this.cur) {
    if (this.state !== 'playing' && this.state !== 'killcam') return;
    if (!slot || slot.reloading > 0 || slot.ammo >= slot.w.mag) return;
    slot.reloading = slot.w.reload;
    if (slot === this.cur && !this.commander) this.audio.reload(slot.w);
  }

  useItem(key) {
    if (this.duel) { this.duelItem(key); return; }
    if (this.state !== 'playing' || !(save.items[key] > 0)) return;
    if (key === 'focus' && this.focusT > 0) return;
    if (key === 'repair' && this.wallHp >= this.wallMax) { this.ui.feed('WALL IS ALREADY INTACT', 'dim'); return; }
    save.items[key]--; persist();
    if (key === 'focus') {
      this.focusT = 8;
      this.audio.setFocus(true);
      this.ui.focus(true);
      this.ui.feed('FOCUS: THE INFECTED ARE SLOWED', 'good');
    } else if (key === 'repair') {
      this.wallHp = Math.min(this.wallMax, this.wallHp + this.wallMax * 0.4);
      this.world.barricade.setHealth(this.wallHp / this.wallMax);
      for (let i = 0; i < 6; i++) this.fx.splinters(V1.set(rand(-WALL_HALF, WALL_HALF), 1, WALL_Z), 4);
      this.audio.wood(0, 0.5); this.later(0.25, () => this.audio.wood(-0.4, 0.5), true); this.later(0.5, () => this.audio.wood(0.4, 0.5), true);
      this.ui.feed('WALL REPAIRED', 'good');
    } else if (key === 'strike') this.mortar(600);
  }

  // twelve shells, most of them onto infected near the wall
  mortar(dmg) {
    if (!this.commander) { this.ui.feed('MORTAR STRIKE INBOUND', 'gold'); this.audio.whistle(); }
    const targets = this.zombies.filter(z => z.alive && z.pos.z > WALL_Z - 45).map(z => z.pos.clone());
    for (let i = 0; i < 12; i++) {
      const p = targets.length && i < targets.length * 1.5 ? pick(targets).clone().add(new THREE.Vector3(rand(-2, 2), 0, rand(-2, 2)))
        : new THREE.Vector3(rand(-WALL_HALF, WALL_HALF), 0, rand(WALL_Z - 35, WALL_Z - 4));
      this.later(0.9 + i * 0.16, () => this.explodeAt(p, 6, dmg, { silent: i < 11, mortar: true }), true);
    }
  }

  fire() {
    if (this.state !== 'playing') return;
    if (this.switchT > 0 || this.reloading > 0 || this.chamber > 0) return;
    const slot = this.cur, r = slot.w;
    if (slot.ammo <= 0) { this.audio.dry(); this.startReload(slot); return; }
    slot.ammo--;
    slot.chamber += r.bolt;   // chamber is 0 or just below: the part of this frame that was left over
    this.stats.shots++;
    const heard = this.time - (this.lastShotSound ?? -1) > 0.055;   // very fast guns: 18 shot sounds a second are enough
    if (heard) this.lastShotSound = this.time;
    if (heard) this.audio.gun(r, slot.ammo);
    this.gun.fire(r.cls === 'auto' ? 0.45 : 1);
    if (this.scopeShown && r.cls === 'sniper' && this.time - (this.lastFlash ?? -1) > 0.3) { this.lastFlash = this.time; this.ui.scopeFlash(); }   // never a strobe
    this.camera.updateMatrixWorld();
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3(0, 0, -1);
    // The first shot always goes dead centre. Automatics and pistols drift on follow-up shots,
    // and the crosshair opens up to show exactly how far.
    const sp = this.spread * (this.scopeShown ? 0.5 : 1);
    if (sp > 0) { const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * sp; dir.x += Math.cos(a) * d; dir.y += Math.sin(a) * d; dir.normalize(); }
    dir.applyQuaternion(this.camera.quaternion);
    this.spread = Math.min(r.spreadMax || 0, this.spread + (r.heat || 0));
    const K = { sniper: [0.05, 0.028], auto: [0.016, 0.011], pistol: [0.04, 0.03], rocket: [0.07, 0.05] }[r.cls];
    this.recoil += (this.scopeShown ? K[1] : K[0]) * r.recoil;
    this.recoilYaw += (Math.random() - 0.5) * (r.cls === 'auto' ? 0.008 : 0.012) * r.recoil;
    this.shake += (r.cls === 'auto' ? 0.12 : 0.35) * r.recoil;
    if (slot.ammo === 0) this.later(r.bolt * 0.6, () => this.startReload(slot), true);
    const eye = this.duel?.bot?.eye;   // the practice bot watches
    if (r.cls === 'rocket') { eye?.shoots(origin, dir, slot, null); if (this.duel) this.duelShot(origin.clone().addScaledVector(dir, 20)); this.launchRocket(origin, dir, r); return; }

    const shot = this.traceShot(origin, dir);
    eye?.shoots(origin, dir, slot, shot);
    // kill cam on the final kill, a boss kill, or now and then on a long headshot
    const kills = shot.res.filter(h => h.kind === 'z' && h.willKill);
    let cam = null;
    if (r.cls === 'sniper' && save.settings.killcam && kills.length && !this.duel) {
      const L = this.level;
      const finalKill = this.mode === 'campaign' && L.type === 'defend' && !this.queue.some(q => q.type || q.boss) && this.aliveCount() === kills.length;
      const bossKill = kills.find(h => h.z.def.boss);
      const longHead = kills.find(h => h.dmg.headshot && h.point.distanceTo(origin) > 55);
      if (finalKill) cam = kills[kills.length - 1];
      else if (bossKill) cam = bossKill;
      else if (longHead && this.time - this.lastKillcam > 25 && Math.random() < 0.22) cam = longHead;
    }
    if (cam) this.startKillcam(shot, cam);
    else this.applyShot(shot);
  }

  // The trigger is held down: fire every shot that is due this frame. Bolt-actions and launchers join in once they are
  // too fast to tap.
  holdFire() {
    const r = this.rifle;
    if (!(r.semi || r.auto || r.bolt < 0.25)) return;
    for (let i = 0; i < 8 && this.state === 'playing' && this.rifle === r && this.chamber <= 0 && this.reloading <= 0; i++) {
      this.fire();
      if (this.ammo <= 0) return;
    }
  }

  launchRocket(origin, dir, r) {
    // Find where the crosshair points, then fly from the launcher's muzzle straight to that spot.
    this.scene.updateMatrixWorld();
    this.ray.set(origin, dir); this.ray.far = 420;
    const hit = this.castRay()[0];
    const aim = hit ? hit.point.clone() : origin.clone().addScaledVector(dir, 420);
    const start = this.gun.muzzle.getWorldPosition(new THREE.Vector3());
    if (start.distanceTo(origin) > 2) start.copy(origin).addScaledVector(dir, 0.6);
    this.spawnRocket(start, aim, r, !!hit);
  }

  // A rocket flies straight from start to aim and detonates there (or on anything it meets first).
  spawnRocket(start, aim, r, hit = true) {
    const rdir = aim.clone().sub(start).normalize();
    // Rockets fly straight, so the scenery they will hit is known at launch.
    this.ray.set(start, rdir); this.ray.far = 420;
    const st = this.ray.intersectObjects(this.world.colliders, false)[0];
    // Detonate at the spot under the crosshair, even if the infected there has stepped aside.
    let maxD = st ? st.distance : 420;
    if (hit) maxD = Math.min(maxD, start.distanceTo(aim) + 0.3);
    const mesh = this.rocketProto.clone();
    mesh.position.copy(start);
    mesh.lookAt(V2.copy(start).add(rdir));
    this.scene.add(mesh);
    this.rockets.push({ mesh, flame: mesh.getObjectByName('flame'), pos: start.clone(), dir: rdir, speed: r.speed,
      traveled: 0, maxD, dmg: r.dmg, blast: r.blast, trailT: 0 });
  }

  updateRockets(dt) {
    if (!this.rockets.length) return;
    const dyn = this.hittables.slice(this.world.colliders.length);
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const k = this.rockets[i];
      const step = k.speed * dt;
      let boom = null;
      if (dyn.length || this.herdOn) {
        this.ray.set(k.pos, k.dir); this.ray.far = step + 0.3;
        const h = this.castRay(dyn)[0];
        if (h) boom = h.point.clone();
      }
      if (!boom && k.traveled + step >= k.maxD) boom = k.pos.clone().addScaledVector(k.dir, k.maxD - k.traveled);
      if (boom) {
        this.scene.remove(k.mesh);
        this.rockets.splice(i, 1);
        this.explodeAt(boom.addScaledVector(k.dir, -0.25), k.blast, k.dmg, { rocket: true });
        continue;
      }
      k.pos.addScaledVector(k.dir, step);
      k.traveled += step;
      k.mesh.position.copy(k.pos);
      if (k.flame) k.flame.scale.y = 0.3 + Math.random() * 0.25;
      k.trailT -= dt;
      // smoke starts a few metres out so it doesn't fill the view at launch
      if (k.trailT <= 0 && k.traveled > 6) { k.trailT = 0.025; this.fx.puff(k.pos.clone().addScaledVector(k.dir, -0.5), 0xbab6ae, 0.22, 1.2, 1, 0.2); }
    }
  }

  // Everything along this.ray, nearest first, the crowd included.
  castRay(list = this.hittables) {
    const hits = this.ray.intersectObjects(list, false);
    if (!this.herdOn) return hits;
    return hits.concat(this.herd.cast(this.ray, this.crowd, this.wt)).sort((a, b) => a.distance - b.distance);
  }

  traceShot(origin, dir) {
    this.scene.updateMatrixWorld();
    this.ray.set(origin, dir);
    this.ray.far = 800;
    const hits = this.castRay();
    const res = [];
    let pen = this.rifle.pen;
    const seen = new Set();
    let end = origin.clone().addScaledVector(dir, 500);
    for (const h of hits) {
      const ud = h.object.userData;
      if (ud.zombie) {
        const z = ud.zombie;
        if (!z.alive || seen.has(z)) continue;
        if (ud.part === 'helmet' && !z.helmet) continue;
        seen.add(z);
        const base = this.damageAt(h.distance);
        const dm = z.computeDamage(ud.part, base, this.rifle.hs);
        res.push({ kind: 'z', z, part: ud.part, point: h.point.clone(), base, dmg: dm, willKill: z.hp - dm.dmg <= 0 });
        if (--pen <= 0) { end = h.point.clone(); break; }
      } else if (ud.crate) {
        res.push({ kind: 'crate', crate: ud.crate, point: h.point.clone(), base: this.damageAt(h.distance) });
        end = h.point.clone();
        break;
      } else if (ud.survivor) {
        if (!ud.survivor.alive) continue;
        res.push({ kind: 's', s: ud.survivor, point: h.point.clone() });
        end = h.point.clone();
        break;
      } else {
        const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : null;
        res.push({ kind: 'static', point: h.point.clone(), normal: n, surface: ud.surface || 'dirt' });
        end = h.point.clone();
        break;
      }
    }
    return { res, end, origin, dir };
  }

  applyShot(shot, cinematic = false) {
    let kills = 0;
    let hitAny = false;
    const mine = !this.commander;   // not the bot's
    for (const h of shot.res) {
      if (h.kind === 'z') {
        const z = h.z;
        if (!z.alive) continue;
        hitAny = true;
        const dm = z.computeDamage(h.part, h.base, this.rifle.hs);
        const out = z.hit(h.part, h.base, h.point, shot.dir, dm);
        this.stats.hits++;
        if (out.killed) { kills++; this.onKill(z, out.headshot); }
        else if (mine) this.audio.hit(this.panOf(z.pos));
      } else if (h.kind === 'crate') {
        hitAny = true;
        this.duelCrateHit(h.crate, h.base, h.point);
      } else if (h.kind === 's') {
        h.s.kill(true);
      } else {
        this.fx.impact(h.point, h.normal, h.surface);
        if (!mine) continue;
        const pan = this.panOf(h.point);
        if (h.surface === 'metal' || h.surface === 'wood') this.audio.ricochet(pan); else this.audio.dirt(pan);
      }
    }
    if (this.duel) this.duelShot(shot.end);
    if (hitAny && mine) this.ui.hitmarker(kills > 0);
    if (kills >= 2) {
      const bonus = this.earn((this.duel ? 8 : 30) * kills);
      if (mine) this.ui.feed(`${kills === 2 ? 'DOUBLE' : kills === 3 ? 'TRIPLE' : 'MULTI'} KILL  +$${bonus}`, 'gold');
      if (mine) this.ui.bigText(kills === 2 ? 'DOUBLE KILL' : 'TRIPLE KILL', 'gold');
    }
    if (!cinematic && !(this.scopeShown && this.rifle.cls === 'sniper')) {
      const from = this.gun.muzzle.getWorldPosition(new THREE.Vector3());
      this.fx.shootTracer(from, shot.end);
    }
  }

  // ------------------------------------------------------------ kill cam
  startKillcam(shot, target) {
    this.state = 'killcam';
    this.lastKillcam = this.time;
    const from = shot.origin.clone().addScaledVector(shot.dir, 2.5);
    const to = target.point.clone();
    const dist = from.distanceTo(to);
    const side = new THREE.Vector3().crossVectors(shot.dir, UP).normalize();
    const up = new THREE.Vector3().crossVectors(side, shot.dir).normalize();
    this.kc = { shot, from, to, dir: shot.dir.clone(), side, up, t: 0, dur: clamp(dist / 38, 0.9, 2.2), phase: 'fly', ringT: 0, spin: Math.random() < 0.5 ? 1 : -1, target: target.z };
    this.bullet.visible = true;
    this.ui.killcam(true);
    this.audio.whoosh(this.kc.dur);
    this.camera.fov = 40;
    this.camera.updateProjectionMatrix();
  }

  updateKillcam(dt) {
    const k = this.kc, cam = this.camera;
    k.t += dt;
    if (k.phase === 'fly') {
      const u = Math.min(1, k.t / k.dur);
      const pos = V1.copy(k.from).lerp(k.to, u);
      this.bullet.position.copy(pos);
      this.bullet.lookAt(V2.copy(pos).add(k.dir));
      this.bullet.rotateZ(k.t * 20);
      const ang = u * 1.5 * k.spin + 0.5;
      cam.position.copy(pos)
        .addScaledVector(k.side, Math.cos(ang) * 0.26)
        .addScaledVector(k.up, Math.sin(ang) * 0.14 + 0.1)
        .addScaledVector(k.dir, -0.85);
      cam.up.set(0, 1, 0);
      cam.lookAt(V2.copy(pos).addScaledVector(k.dir, 0.9).lerp(k.to, 0.8));
      this.fx.shootTracer(k.from, V2.copy(pos).addScaledVector(k.dir, -0.3), 0.3, 0.03, true);
      k.ringT -= dt;
      if (k.ringT <= 0) { k.ringT = 0.07; this.fx.ringAt(pos.clone().addScaledVector(k.dir, 0.15), k.dir, 0.05); }
      this.fx.update(0, dt);
      this.gun.update(dt, this);
      if (u >= 1) {
        this.bullet.visible = false;
        this.applyShot(k.shot, true);
        k.phase = 'impact'; k.t = 0;
        k.camOff = k.side.clone().multiplyScalar(3.4 * k.spin).addScaledVector(UP, 0.9).addScaledVector(k.dir, -3.2);
        k.look = k.to.clone();
        this.shake = 0;
      }
    } else {
      this.updateWorld(dt * 0.16, dt);
      const u = k.t / 1.8;
      const off = k.camOff.clone().applyAxisAngle(UP, u * 0.5 * k.spin);
      cam.position.copy(k.look).add(off);
      cam.lookAt(k.look);
      if (k.t >= 1.8) this.endKillcam();
    }
  }

  endKillcam() {
    this.kc = null;
    this.state = 'playing';
    this.bullet.visible = false;
    this.ui.killcam(false);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------ flow
  checkEnd(dt) {
    if (this.ending) {
      if (!this.committed) this.commitResult(this.ending.win, this.ending.reason);
      this.ending.t -= dt;
      if (this.ending.t <= 0) this.finish(this.ending.win, this.ending.reason);
      return;
    }
    if (this.wallHp <= 0) {
      if (this.mode === 'survival' && this.pot > 0) { this.potLost = this.pot; this.pot = 0; }
      this.ui.banner('WALL BREACHED', this.potLost ? `Pot of $${this.potLost.toLocaleString('en-US')} lost` : 'The outpost has fallen');
      this.audio.lose();
      this.ending = { win: false, t: 2.4, reason: 'The infected broke through the wall.' };
      return;
    }
    if (this.mode === 'survival') return;
    const L = this.level;
    if (L.type === 'defend') {
      if (!this.queue.length && this.aliveCount() === 0) this.ending = { win: true, t: 1.4 };
    } else if (L.type === 'boss') {
      if (this.bossDead) this.ending = { win: true, t: 2.0 };
    } else if (L.type === 'rescue') {
      if (this.stats.lost > L.survivors - L.required) {
        this.ui.banner('MISSION FAILED', 'Too many survivors were lost');
        this.audio.lose();
        this.ending = { win: false, t: 2.4, reason: 'Too many survivors were lost.' };
      } else if (this.stats.saved + this.stats.lost >= L.survivors) this.ending = { win: true, t: 1.4 };
    }
    if (this.ending?.win) { this.ui.banner('MISSION COMPLETE', ''); this.audio.win(); }
  }

  // Credit what the current mission has earned so far. Called every second, when the app is hidden,
  // and when a mission is decided, so closing the app or a dead battery never loses kills or cash.
  bankProgress(force = false) {
    if (this.quiet) return;
    if (force) this.duel?.bot?.save();
    let changed = false;
    if ((this.mode === 'campaign' || this.mode === 'survival') && this.stats && this.banked) {
      const st = this.stats, b = this.banked;
      const dc = st.earned - b.cash;
      if (dc) { save.cash = Math.max(0, save.cash + dc); b.cash = st.earned; changed = true; }
      for (const k of ['kills', 'heads', 'shots', 'hits']) {
        const d = st[k] - b[k];
        if (d) { save.stats[k] += d; b[k] = st[k]; changed = true; }
      }
      if (this.mode === 'survival' && this.level) {
        const id = MAPS[this.level.map].id, reached = this.clearedWave || 0;
        if (reached > (save.best[id] || 0)) { save.best[id] = reached; changed = true; }
      }
    } else if (this.mode === 'horde' && this.hstats && this.hbanked) {
      const dna = Math.floor(this.hstats.dmg / 15) - this.hbanked.dna;
      if (dna > 0) { save.horde.dna += dna; this.hbanked.dna += dna; changed = true; }
    }
    if (changed || force) persist();
  }

  // Save the mission's outcome as soon as it is decided, before the ending banner plays.
  commitResult(win, reason) {
    if (this.committed) return;
    this.committed = true;
    const st = this.stats, L = this.level;
    let stars = 0, bonus = 0, first = false;
    if (this.mode === 'campaign' && win) {
      if (L.type === 'rescue') stars = clamp(3 - st.lost, 1, 3);
      else { const f = this.wallHp / this.wallMax; stars = f >= 0.75 ? 3 : f >= 0.4 ? 2 : 1; }
      first = !(save.stars[L.i] > 0);
      bonus = Math.round(L.reward * (0.6 + 0.2 * (stars - 1)) * (first ? 1 : 0.5) / 10) * 10;
      save.stars[L.i] = Math.max(save.stars[L.i] || 0, stars);
      if (save.unlocked < L.i + 1 && L.i + 1 < LEVELS.length) save.unlocked = L.i + 1;
      save.cash += bonus;
    }
    this.pendingResult = { win, reason, stars, bonus, first };
    this.bankProgress(true);
  }

  finish(win, reason) {
    this.commitResult(win, reason);
    this.bankProgress(true);
    this.ending = null;
    this.state = 'over';
    this.scoped = false; this.scopeShown = false; this.ui.setScoped(false);
    if (this.focusT > 0) { this.focusT = 0; this.audio.setFocus(false); this.ui.focus(false); }
    const st = this.stats, R = this.pendingResult;
    const best = this.mode === 'survival' && (this.clearedWave || 0) > (this.bestAtStart || 0);
    this.ui.showResult({ win: R.win, mode: this.mode, level: this.level, stats: st, stars: R.stars, bonus: R.bonus,
      total: st.earned + R.bonus, reason: R.reason, first: R.first, wave: (this.clearedWave || 0) + 1, best, potLost: this.potLost || 0 });
  }

  quitToMenu() {
    this.bankProgress(true);
    this.herdOn = false;
    this.state = 'menu';
    this.mode = null;
    this.level = null;
    this.scoped = false; this.scopeShown = false;
    this.ui.setScoped(false);
    if (this.focusT > 0) { this.focusT = 0; this.audio.setFocus(false); this.ui.focus(false); }
    if (this.kc) this.endKillcam();
    this.state = 'menu';
    this.audio.quietHands();
    this.endDuel();
    this.clearHorde();
    this.camLook = null;
    this.ending = null;
    this.clearActors();
    this.rebuildHittables();
    this.world.barricade.setHealth(1);
    this.fov = BASE_FOV; this.camera.fov = BASE_FOV; this.camera.updateProjectionMatrix();
    this.refreshLoadout();
  }

  // ------------------------------------------------------------ per frame
  update(dt, real = dt) {
    this.time += dt;
    if (this.state === 'paused') return;
    if (this.state === 'playing') {
      this.bankT = (this.bankT || 0) - dt;
      if (this.bankT <= 0) { this.bankT = 1; this.bankProgress(); }
    }
    if (this.state === 'killcam') { this.updateKillcam(dt); return; }
    if (this.mode === 'horde' && (this.state === 'playing' || this.state === 'over')) {
      this.updateHorde(dt);
      this.updateWorld(dt, dt);
      if (this.state === 'playing') this.trackPerf(dt);
      return;
    }
    if (this.duel && (this.state === 'playing' || this.state === 'over')) { this.updateDuel(dt); return; }
    let ws = 1;
    if (this.state === 'playing' && this.focusT > 0) {
      ws = 0.35;
      this.focusT -= dt;
      if (this.focusT <= 0) { this.audio.setFocus(false); this.ui.focus(false); }
    }
    if (this.state === 'playing' || this.state === 'over') this.updatePlayer(dt);
    else this.updateMenu(dt);
    this.updateWorld(dt * ws, dt);
    if (this.state === 'playing') {
      this.updateSpawner(dt * ws, real * ws);
      this.checkEnd(dt);
      this.trackPerf(dt);
    }
  }

  updateWorld(wdt, dt) {
    this.feedRoom = Math.min(4, (this.feedRoom ?? 4) + dt * 14);   // the kill feed takes 14 lines a second at most
    this.showHeadshot();
    const wt = this.wt += wdt;
    this.fullDeaths = this.models.length; this.stains = 40; this.bloodDrops = 34;
    let removed = this.crowdGone = false;
    if (this.herdOn) {
      this.crowd.step(this, wt);
      if (this.blasts.length) this.manyBlasts();
      for (const z of this.models) z.update(wdt);
    } else {
      this.grid.build(this.zombies);
      for (const z of this.zombies) z.update(wdt);
    }
    for (const s of this.survivors) s.update(wdt);
    if (this.crowdGone || (this.herdOn ? this.models : this.zombies).some(z => z.removeMe)) {
      for (const z of this.zombies) if (z.removeMe && z.m) { this.actors.remove(z.root); disposeOwned(z.root); }
      const stays = z => !z.removeMe;
      this.zombies = this.zombies.filter(stays); this.models = this.models.filter(stays);
      this.crowd.tidy();
      removed = true;
    }
    for (let i = this.survivors.length - 1; i >= 0; i--) {
      if (this.survivors[i].removeMe) { const r = this.survivors[i].root; this.actors.remove(r); disposeOwned(r); this.survivors.splice(i, 1); removed = true; }
    }
    if (removed) this.rebuildHittables();
    this.updateRockets(dt);
    this.fx.update(wdt, dt);
    this.world.update(wdt, this.time);
    for (let i = this.timers.length - 1; i >= 0; i--) {
      const t = this.timers[i];
      t.t -= t.real ? dt : wdt;
      if (t.t <= 0) { this.timers.splice(i, 1); t.fn(); }
    }
    this.gun.update(dt, this);
  }

  showHeadshot() {
    if (!this.headDue || this.time - (this.lastHead ?? -1) < 0.055) return;
    this.headDue = false; this.lastHead = this.time;
    this.ui.bigText(this.streak > 1 ? `HEADSHOT ×${this.streak}` : 'HEADSHOT', 'head');
    this.audio.headshot();
  }

  // rounds, reloads and the time between shots, for whoever holds the guns
  tickGuns(dt) {
    for (const sl of Object.values(this.slots)) {
      sl.chamber = sl.chamber > 0 ? sl.chamber - dt : 0;   // may dip below 0 for one frame, so fast guns keep exact time
      if (sl.reloading > 0) {
        sl.reloading -= dt;
        if (sl.reloading <= 0) {
          sl.reloading = 0; sl.ammo = sl.w.mag;
          if (sl !== this.cur && sl.cls === 'rocket' && this.state === 'playing' && !this.commander) this.ui.feed('ROCKET LOADED', 'gold');
        }
      }
    }
    if (this.switchT > 0) this.switchT = Math.max(0, this.switchT - dt);
    this.spread = Math.max(0, this.spread - (this.rifle.cool || 1) * dt);
  }

  updatePlayer(dt) {
    this.tickGuns(dt);
    const r = this.rifle;
    if (this.scoped && !this.scopeShown && this.gun.adsK > 0.8) { this.scopeShown = true; this.ui.setScoped(true); }
    const targetFov = this.scopeShown ? BASE_FOV / this.zoomLevel() : BASE_FOV;
    this.fov += (targetFov - this.fov) * (1 - Math.exp(-dt * 18));
    if (Math.abs(this.camera.fov - this.fov) > 0.0005) { this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }
    this.recoil *= Math.exp(-dt * 7);
    this.recoilYaw *= Math.exp(-dt * 7);
    this.shake = Math.min(SHAKE_MAX, this.shake) * Math.exp(-dt * 9);
    const sw = this.scopeShown ? (r.cls === 'sniper' ? r.sway * 0.0026 : 0.0004) : 0.0005;
    const t = this.time;
    const sx = (Math.sin(t * 0.9) * 0.7 + Math.sin(t * 2.1 + 1.3) * 0.3) * sw;
    const sy = (Math.sin(t * 1.3 + 2) * 0.6 + Math.sin(t * 2.9) * 0.3) * sw;
    const zoomDamp = this.fov / BASE_FOV;
    const shx = (Math.random() - 0.5) * this.shake * 0.02 * zoomDamp, shy = (Math.random() - 0.5) * this.shake * 0.02 * zoomDamp;
    this.camera.position.set(EYE.x, EYE.y, EYE.z);
    this.camera.rotation.set(this.pitch + this.recoil + sy + shy, this.yaw + this.recoilYaw + sx + shx, 0);
  }

  updateMenu(dt) {
    this.menuT += dt;
    if (this.camera.fov !== BASE_FOV) { this.camera.fov = BASE_FOV; this.camera.updateProjectionMatrix(); }
    this.camera.position.set(EYE.x, EYE.y, EYE.z);
    const yaw = Math.sin(this.menuT * 0.06) * 0.75;
    const pitch = -0.1 + Math.sin(this.menuT * 0.045) * 0.04;
    this.camera.rotation.set(pitch, yaw, 0);
    this.yaw = yaw;
    // ambient infected walking toward the wall in the background
    if (this.aliveCount() < 7 && Math.random() < dt * 0.8) {
      const types = ['walker', 'walker', 'walker', 'runner', 'brute', 'soldier'];
      this.hpMult = 1; this.speedMult = 1;
      this.spawnZombie(pick(types), { ambient: true });
    }
    for (const z of this.zombies) if (z.alive && z.state === 'attack' && Math.random() < dt * 0.02) { z.alive = false; z.removeMe = true; }
  }

  trackPerf(dt) {
    if (save.settings.quality !== 'auto') return;
    const p = this.perf;
    p.t += dt; p.n++;
    if (p.t > 3) {
      const avg = p.t / p.n;
      if (avg > 0.027 && this.pr > 1) {
        this.pr = Math.max(1, this.pr - 0.25);
        this.renderer.setPixelRatio(this.pr);
        this.resize();
      }
      p.t = 0; p.n = 0;
    }
  }

  // Range to whatever is under the reticle (for the scope readout).
  rangeAtCenter() {
    this.ray.setFromCamera({ x: 0, y: 0 }, this.camera);
    this.ray.far = 600;
    const meshes = [];
    if (!this.herdOn) for (const z of this.zombies) if (z.alive && z.m) meshes.push(z.m.head, z.m.torsoMesh);
    const near = this.ray.intersectObjects(meshes, false);
    if (this.herdOn) near.push(...this.herd.cast(this.ray, this.crowd, this.wt, m => [m.head, m.torsoMesh]));
    const hit = near.sort((a, b) => a.distance - b.distance)[0];
    if (hit) return hit.distance;
    const d = this.ray.ray.direction;
    if (d.y < -0.001) return Math.min(999, (EYE.y) / -d.y);
    return null;
  }

  render() {
    if (this.herd) { this.herd.group.visible = this.herdOn; if (this.herdOn) this.herd.draw(this.crowd, this.wt, this.camera, this.renderer.domElement.height); }
    this.renderer.render(this.scene, this.camera);
  }
}

Object.assign(Game.prototype, HordeMixin);
Object.defineProperties(Game.prototype, Object.getOwnPropertyDescriptors(DuelMixin));   // it has getters

export { RIFLES };
