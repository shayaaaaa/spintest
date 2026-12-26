// The infected of a Survival crowd as plain lists of numbers: one row per infected, one list per fact.
// Walking and spacing run straight over the lists, which is many times faster than over thousands of objects.
// The rules are the same as in Zombie.update (game.js), which moves the full models of the other modes.
import * as THREE from './three.module.min.js';
import { WALL_Z } from './data.js';

export const EASE = 0.2;
export const ST = { walk: 0, attack: 1, rise: 2, dying: 3, dead: 4 };
const STATES = ['walk', 'attack', 'rise', 'dying', 'dead'];
export const FAR = 70;   // metres from the tower beyond which infected think every 4th frame instead of every 2nd

// Squares of 1.6 m: wider than any two ordinary infected keep apart (two big brutes: 1.09 m) plus how far a runner moves
// in one frame (0.45 m). Bigger ones (the Butcher) are listed in the 3x3 squares around them and look two squares out.
const CELL = 1.6, BIG = 1.6, W = 80, H = 100, X0 = 40, Z0 = 90;
// An infected looks at no more than this many others per row of three squares. About 18 fit there side by side, so only
// an absurd pile standing inside itself has more, and there the ones looked at change with every step.
const ROOM = 300;
// Bodies: up to this many lie as long as they always did. Of more, the oldest shrink away within LEAVE seconds, but
// never before SETTLE seconds, when they have hit the ground. From HEAPS on they lie many deep, mostly out of sight, and
// both times get shorter.
const BODIES = 5000, SETTLE = 0.6, LEAVE = 0.35, HEAPS = 30000;

const NUMBERS = ['x', 'y', 'z', 'turn', 'heading', 'phase', 'speed', 'tx', 'tz', 'scale', 'react', 'seen', 'ex', 'ez',
  'pace', 'groan', 'attack', 'died', 'leave', 'fx', 'fz', 'seed'];
const FLAGS = ['state', 'wait', 'type', 'look', 'off', 'live', 'helmet', 'gone'];

const rand = (a, b) => a + Math.random() * (b - a);
function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
const col = x => { const c = Math.floor(x / CELL) + X0; return c < 0 ? 0 : c >= W ? W - 1 : c; };
const row = z => { const c = Math.floor(z / CELL) + Z0; return c < 0 ? 0 : c >= H ? H - 1 : c; };

export class Crowd {
  constructor() {
    this.n = 0; this.cap = 0; this.alive = 0; this.goneN = 0;
    this.who = [];                             // the Zombie of each row
    this.from = new Int32Array(W * H + 1);     // where each square's infected start in `list`
    this.list = new Int32Array(0); this.cell = new Int32Array(0);
    this.lx = new Float64Array(0); this.lz = this.lx; this.ls = this.lx;   // place and size of everyone in `list`, side by side in memory
    this.at = new Int32Array(0);                                         // and where in `list` each row is
    this.sorted = false; this.stamp = 0;
    this.world = null; this.near = null;       // obstacles close to each square
    this.tally = new Int32Array(64);           // how many bodies are lying, by how long ago they fell
    this.cut = null; this.hurry = 1;           // which bodies have to go, and how fast
    this.grow(256);
  }

  grow(cap) {
    for (const k of NUMBERS) { const a = new Float64Array(cap); if (this[k]) a.set(this[k]); this[k] = a; }
    for (const k of FLAGS) { const a = new Int8Array(cap); if (this[k]) a.set(this[k]); this[k] = a; }
    this.seenBy = new Int32Array(cap); this.stamp = 0;
    this.cap = cap;
  }

  clear() { this.n = this.alive = this.goneN = 0; this.who.length = 0; this.sorted = false; this.cut = null; this.hurry = 1; }

  add(zombie) {
    if (this.n >= this.cap) this.grow(this.cap * 2);
    const i = this.n++;
    for (const k of NUMBERS) this[k][i] = 0;
    for (const k of FLAGS) this[k][i] = 0;
    this.who[i] = zombie; this.sorted = false;
    return i;
  }
  // The row is empty from now on; tidy() closes the gap.
  drop(i) { if (this.gone[i]) return; if (this.live[i]) { this.live[i] = 0; this.alive--; } this.gone[i] = 1; this.goneN++; }
  setLive(i, v) { if (this.live[i] !== +v) { this.live[i] = +v; this.alive += v ? 1 : -1; } }

  tidy() {
    if (!this.goneN || (this.goneN < 64 && this.goneN * 4 < this.n)) return;
    const { gone, who, n } = this;
    let first = 0; while (!gone[first]) first++;
    const keep = this.cell.length >= n ? this.cell : (this.cell = new Int32Array(this.cap));
    let m = first;
    for (let i = first; i < n; i++) if (!gone[i]) { keep[m] = i; who[m] = who[i]; who[m].slot = m; m++; }
    for (const k of NUMBERS) { const a = this[k]; for (let j = first; j < m; j++) a[j] = a[keep[j]]; }
    for (const k of FLAGS) { const a = this[k]; for (let j = first; j < m; j++) a[j] = a[keep[j]]; }
    this.n = who.length = m; this.goneN = 0; this.sorted = false;
  }

  // Sort the living into squares. `list` holds their rows square by square, in row order within a square.
  sort() {
    const { from, live, scale, x, z, n } = this;
    if (this.cell.length < n) this.cell = new Int32Array(this.cap);
    const cell = this.cell;
    from.fill(0);
    let total = 0;
    for (let i = 0; i < n; i++) {
      if (!live[i]) continue;
      const cx = col(x[i]), cz = row(z[i]);
      cell[i] = cx * H + cz;
      if (scale[i] > BIG) {
        for (let a = Math.max(0, cx - 1); a <= Math.min(W - 1, cx + 1); a++) for (let b = Math.max(0, cz - 1); b <= Math.min(H - 1, cz + 1); b++) { from[a * H + b]++; total++; }
      } else { from[cell[i]]++; total++; }
    }
    if (this.list.length < total) {
      const size = Math.max(total, this.cap);
      this.list = new Int32Array(size); this.lx = new Float64Array(size); this.lz = new Float64Array(size); this.ls = new Float64Array(size);
    }
    if (this.at.length < n) this.at = new Int32Array(this.cap);
    const { list, lx, lz, ls, at } = this;
    const put = (c, i) => { const k = --from[c]; list[k] = i; lx[k] = x[i]; lz[k] = z[i]; ls[k] = scale[i]; return k; };
    let sum = 0;
    for (let c = 0; c <= W * H; c++) { sum += from[c]; from[c] = sum; }
    for (let i = n - 1; i >= 0; i--) {   // backwards, so each square ends up in row order and `from` at its start
      if (!live[i]) continue;
      if (scale[i] > BIG) {
        const cx = Math.floor(cell[i] / H), cz = cell[i] % H;
        for (let a = Math.max(0, cx - 1); a <= Math.min(W - 1, cx + 1); a++) for (let b = Math.max(0, cz - 1); b <= Math.min(H - 1, cz + 1); b++) put(a * H + b, i);
      } else at[i] = put(cell[i], i);
    }
    this.sorted = true;
  }

  // Keep the sorted copy right after row `i` moved or died (then it is out of everyone's reach) during a step.
  moved(i, px, pz) {
    const { from, list, lx, lz, cell } = this;
    if (this.scale[i] <= BIG) { lx[this.at[i]] = px; lz[this.at[i]] = pz; return; }
    const cx = Math.floor(cell[i] / H), cz = cell[i] % H;
    for (let a = Math.max(0, cx - 1); a <= Math.min(W - 1, cx + 1); a++) {
      for (let k = from[a * H + Math.max(0, cz - 1)], e = from[a * H + Math.min(H - 1, cz + 1) + 1]; k < e; k++) if (list[k] === i) { lx[k] = px; lz[k] = pz; }
    }
  }

  // Rows of the living within `r` metres of a spot, in row order.
  within(px, pz, r) {
    if (!this.sorted) this.sort();
    const { from, list, live, x, z, seenBy } = this, out = [], id = this.nextStamp(), r2 = r * r;
    const a1 = col(px + r), b0 = row(pz - r), b1 = row(pz + r);
    for (let a = col(px - r); a <= a1; a++) {
      for (let k = from[a * H + b0], e = from[a * H + b1 + 1]; k < e; k++) {
        const i = list[k];
        if (!live[i] || seenBy[i] === id) continue;
        seenBy[i] = id;
        const dx = x[i] - px, dz = z[i] - pz;
        if (dx * dx + dz * dz <= r2) out.push(i);
      }
    }
    return out.sort((p, q) => p - q);
  }
  nextStamp() { if (++this.stamp > 2e9) { this.seenBy.fill(0); this.stamp = 1; } return this.stamp; }

  // Which obstacles an infected in each square could be steering around.
  mapObstacles(world) {
    this.world = world;
    this.near = Array.from({ length: W * H }, (_, c) => {
      const x0 = (Math.floor(c / H) - X0) * CELL, z0 = (c % H - Z0) * CELL;
      return world.obstacles.filter(o => Math.hypot(Math.max(x0 - o.x, 0, o.x - x0 - CELL), Math.max(z0 - o.z, 0, o.z - z0 - CELL)) < o.r + 6);
    });
  }

  // One frame. Everyone is drawn every frame, but thinks only every 2nd or 4th.
  step(g, t) {
    if (this.world !== g.world) this.mapObstacles(g.world);
    this.sort();
    const { x, y, z, turn, heading, phase, speed, tx, tz, scale, react, seen, ex, ez, pace, groan, attack, died, leave, off,
      state, wait, live, gone, from, list, lx, lz, ls, at, seenBy, who, near } = this;
    const n = this.n, wallZ = WALL_Z - 0.6;
    const { tally, cut } = this, settle = SETTLE * this.hurry, leaving = this.leaving;
    let lastDt = -1, k4 = 0, k5 = 0, lying = 0;
    for (let i = 0; i < n; i++) {
      if (gone[i]) continue;
      if (!live[i]) {
        const age = t - died[i];
        if (cut && !leave[i] && age > settle && (died[i] < cut.all || (died[i] < cut.some && Math.random() < cut.share))) leave[i] = t;
        if (state[i] === ST.dying && (age > 0.6 || leave[i])) { state[i] = ST.dead; g.crowdStain(x[i], z[i], scale[i], off[i]); }
        if (age > g.herd.stays(off[i], scale[i]) || (leave[i] && t - leave[i] > leaving)) { who[i].removeMe = true; this.drop(i); g.crowdGone = true; }
        else if (!leave[i]) { lying++; tally[Math.min(63, Math.floor(age * 8))]++; }
        continue;
      }
      if (--wait[i] > 0) continue;
      // where it is drawn right now
      const age = Math.max(0, t - seen[i]), dt = t - seen[i];
      let wx = x[i], wz = z[i];
      if (state[i] === ST.walk) {
        const go = pace[i] * age, h = turn[i];
        wx += Math.sin(h) * go; wz = Math.min(wz + Math.cos(h) * go, Math.max(wz, wallZ));
      }
      const ease = Math.max(0, 1 - age / EASE);
      wx += ex[i] * ease; wz += ez[i] * ease;
      if (dt > 0) {
        if (dt !== lastDt) { lastDt = dt; k4 = 1 - Math.exp(-dt * 4); k5 = 1 - Math.exp(-dt * 5); }
        if (state[i] === ST.rise) {
          y[i] += dt * 1.1 * scale[i]; phase[i] += dt * 5;
          if (Math.random() < 0.3) g.crowdDust(x[i], z[i]);
          if (y[i] >= 0) { y[i] = 0; state[i] = ST.walk; }
        } else {
          groan[i] -= dt;
          if (groan[i] <= 0) { groan[i] = rand(10, 24); g.groanAt(who[i]); }
          if (react[i] > 0) react[i] = Math.max(0, react[i] - dt * 3);
          if (state[i] === ST.attack) {
            turn[i] = lerpAngle(turn[i], 0, k5);
            phase[i] += dt * 6.5;
            attack[i] -= dt;
            if (attack[i] <= 0) { attack[i] = 1; g.damageWall(who[i].def.dps, who[i]); }
          } else if (z[i] >= tz[i] - 0.05) {
            state[i] = ST.attack;
            if (who[i].def.explode) { const w = who[i]; w.hp = 0; w.die(new THREE.Vector3(0, 0, -1), {}, 0); g.damageWall(100, w); this.moved(i, 1e9, 1e9); if (gone[i]) continue; }
          } else {
            let px = x[i], pz = z[i];
            const S = scale[i], cx = col(px), cz = row(pz);
            let dx = tx[i] - px, dz = tz[i] - pz;
            const dist = Math.sqrt(dx * dx + dz * dz) || 1;
            dx /= dist; dz /= dist;
            const obs = near[cx * H + cz];
            for (let q = 0; q < obs.length; q++) {
              const o = obs[q], ox = px - o.x, oz = pz - o.z, od = Math.sqrt(ox * ox + oz * oz) || 0.01, rr = o.r + 0.6 * S;
              if (od < rr + 2.5) {
                let sx = -oz / od, sz = ox / od;
                if (sx * dx + sz * dz < 0) { sx = -sx; sz = -sz; }
                const w = (rr + 2.5 - od) / 2.5;
                // only steer when the obstacle is ahead
                if ((-ox) * dx + (-oz) * dz > -0.5) { dx += (sx + ox / od * 0.5) * w * 1.4; dz += (sz + oz / od * 0.5) * w * 1.4; }
                if (od < rr) { px = o.x + ox / od * rr; pz = o.z + oz / od * rr; }
              }
            }
            // keep a little room from the infected nearby
            const ca = col(px), cb = row(pz), reach = S > BIG ? 2 : 1, id = this.nextStamp();
            const b0 = Math.max(0, cb - reach), b1 = Math.min(H - 1, cb + reach) + 1;
            for (let a = Math.max(0, ca - reach), a1 = Math.min(W - 1, ca + reach); a <= a1; a++) {
              const start = from[a * H + b0], m = from[a * H + b1] - start, most = m > ROOM ? ROOM : m;
              let q = m > ROOM ? (id * 7) % m : 0;
              for (let j = 0; j < most; j++) {
                const e = start + q;
                if (++q === m) q = 0;
                const ox = px - lx[e], oz = pz - lz[e], od = ox * ox + oz * oz, min = 0.35 * (S + ls[e]);
                if (od >= min * min || od <= 0.0001 || list[e] === i) continue;
                if (ls[e] > BIG) { const o = list[e]; if (seenBy[o] === id) continue; seenBy[o] = id; }
                const l = Math.sqrt(od), k = (min - l) * 0.5;
                px += ox / l * k; pz += oz / l * k;
              }
            }
            const h = heading[i] = lerpAngle(heading[i], Math.atan2(dx, dz), k4), spd = speed[i] * (1 - react[i] * 0.85);
            px += Math.sin(h) * spd * dt;
            pz += Math.cos(h) * spd * dt;
            x[i] = px; z[i] = pz > wallZ ? wallZ : pz;
            if (S > BIG) this.moved(i, px, z[i]); else { lx[at[i]] = px; lz[at[i]] = z[i]; }
            turn[i] = h; pace[i] = spd;
            phase[i] += dt * (1.8 + spd * 1.7);
          }
        }
      }
      seen[i] = t;
      ex[i] = wx - x[i]; ez[i] = wz - z[i];
      wait[i] = x[i] * x[i] + z[i] * z[i] > FAR * FAR ? 4 : 2;
    }
    this.sorted = false;
    this.clearBodies(t, lying);
  }

  // seconds a body that has to go takes to shrink away
  get leaving() { return LEAVE * this.hurry; }

  // Too many bodies on the field? Then the ones that fell first go, until BODIES are left. Finds the moment they fell
  // before; the next step sends them off.
  clearBodies(t, lying) {
    const { tally } = this;
    this.cut = null; this.hurry = Math.max(0.15, Math.min(1, HEAPS / Math.max(1, lying)));
    let extra = lying - BODIES;
    for (let k = 63; k >= 0 && extra > 0; k--) {
      if (tally[k] >= extra) this.cut = { all: k < 63 ? t - (k + 1) / 8 : -Infinity, some: t - k / 8, share: extra / tally[k] };
      extra -= tally[k];
    }
    tally.fill(0);
  }
}

// Lets the rest of the game use an infected of the crowd like any other: its facts are read from and written to its row.
// `slot` is its row, or -1 once a full model has taken over.
const FACTS = { phase: 'phase', heading: 'heading', speed: 'speed', react: 'react', scale: 'scale', seenAt: 'seen', diedAt: 'died',
  spd: 'pace', groanT: 'groan', attackT: 'attack', ex: 'ex', ez: 'ez', wait: 'wait', look: 'look', off: 'off', fx: 'fx', fz: 'fz', seed: 'seed' };

class RowPlace extends THREE.Vector3 {
  constructor(c, i) { super(); this.c = c; this.i = i; }
  get x() { return this.c.x[this.i]; } set x(v) { if (this.c) { this.c.x[this.i] = v; if (this.c.live[this.i]) this.c.sorted = false; } }
  get y() { return this.c.y[this.i]; } set y(v) { if (this.c) this.c.y[this.i] = v; }
  get z() { return this.c.z[this.i]; } set z(v) { if (this.c) { this.c.z[this.i] = v; if (this.c.live[this.i]) this.c.sorted = false; } }
  clone() { return new THREE.Vector3(this.x, this.y, this.z); }
}

export function useRows(Class) {
  const P = Class.prototype, own = (k, get, set) => Object.defineProperty(P, k, {
    get() { return this.slot >= 0 ? get(this.c, this.slot, this) : this['_' + k]; },
    set(v) { if (this.slot >= 0) set(this.c, this.slot, v); else this['_' + k] = v; },
  });
  for (const k in FACTS) { const list = FACTS[k]; own(k, (c, i) => c[list][i], (c, i, v) => { c[list][i] = v; }); }
  own('state', (c, i) => STATES[c.state[i]], (c, i, v) => { c.state[i] = ST[v]; });
  own('alive', (c, i) => c.live[i] === 1, (c, i, v) => c.setLive(i, v));
  own('helmet', (c, i) => c.helmet[i] === 1, (c, i, v) => { c.helmet[i] = v ? 1 : 0; });
  // a stand-in for the model's root: only its place and turn
  own('root', (c, i) => ({ position: new RowPlace(c, i), rotation: { get y() { return c.turn[i]; }, set y(v) { c.turn[i] = v; } } }), () => {});
  Object.defineProperty(P, 'pos', { get() { return this.slot >= 0 ? new RowPlace(this.c, this.slot) : this._root.position; } });
  own('target', (c, i) => new THREE.Vector3(c.tx[i], 0, c.tz[i]), (c, i, v) => { c.tx[i] = v.x; c.tz[i] = v.z; });

  // A full model takes over: take the facts along and leave the row.
  P.leaveRow = function (root) {
    const facts = {};
    for (const k of [...Object.keys(FACTS), 'state', 'alive', 'helmet', 'target']) facts[k] = this[k];
    this.c.drop(this.slot);
    this.slot = -1;
    Object.assign(this, facts); this.root = root;
  };
}
