// The infected of a Survival crowd as plain lists of numbers: one row per infected, one list per fact.
// Walking and spacing run straight over the lists, which is many times faster than over thousands of objects.
// The rules are the same as in Zombie.update (game.js), which moves the full models of the other modes.
import * as THREE from './three.module.min.js';
import PRESS from './press.js';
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

// Squads: with more than PACK infected on the field, those buried in a heap share a row that counts for all of them (`w`).
// A square keeps about ROWS rows (more in a smaller crowd, see room()), and the tallest half are always on their own because
// they are the ones that can be seen. Rows split up again as soon as a square has room, and all of them once fewer than LOOSE infected are left.
const PACK = 20000, LOOSE = 15000, ROWS = 48, MANY = 300000, SLACK = 4;
// Then everyone thinks after this many seconds, near and far, however many pictures a second there are.
const THINK = 0.1, THINK_FAR = 0.2;
// A square with squads pushes a passer-by from random spots, as thick as its infected really stand in each of four strips.
// In a real crowd neighbours make way for each other, the big ones most, so they feel the press from the front less than
// random spots would push: SOFT evens that out by type (walker, runner, brute, soldier, bloater, boss), more in the
// thickest heaps. Measured against the full rules with 400,000 to 2,500,000 infected.
const STRIPS = 4, STRIP = CELL / STRIPS, SOFT = [0.55, 0, 0.95, 0.65, 0.7, 0, 0.8, 0.15], BIGS = 12;

const NUMBERS = ['x', 'y', 'z', 'turn', 'heading', 'phase', 'speed', 'tx', 'tz', 'scale', 'react', 'seen', 'ex', 'ez',
  'pace', 'groan', 'attack', 'died', 'leave', 'fx', 'fz', 'seed', 'w'];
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

const HITS = [];
const AT = new Float64Array(2);            // where the one that is thinking stands, while its neighbours push it
const DICE = new Int32Array([88675123]);   // quick random numbers
const REACH = new Float64Array(STRIPS), FROM = new Float64Array(STRIPS), DEEP = new Float64Array(STRIPS), COUNTS = new Float64Array(5);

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
    this.packed = false; this.folded = false;  // squads allowed? any there?
    this.full = new Float64Array(W * H);       // how many infected each square holds, and for squares with squads:
    this.strip = new Float32Array(W * H * STRIPS); this.mean = new Float32Array(W * H);   // where they stand, their size
    this.bigN = new Uint8Array(W * H); this.bigAt = new Int32Array(W * H * BIGS);         // and the Butchers among them
    this.beat = 0; this.last = 0;
    this.fast = null;                          // the compiled press() for a packed crowd, or false where that is not allowed
    this.out = AT;                             // where that leaves the new place
    this.grow(256);
  }

  grow(cap) {
    for (const k of NUMBERS) { const a = new Float64Array(cap); if (this[k]) a.set(this[k]); this[k] = a; }
    for (const k of FLAGS) { const a = new Int8Array(cap); if (this[k]) a.set(this[k]); this[k] = a; }
    this.cap = cap;
    if (this.fast) this.lists(Math.max(cap, this.list.length)); else { this.seenBy = new Int32Array(cap); this.stamp = 0; }
  }

  // Room in `list` for `size` infected. With press() in use the lists lie in its memory, so that it can read them.
  lists(size) {
    this.sorted = false;
    if (!this.fast) { this.list = new Int32Array(size); this.lx = new Float64Array(size); this.lz = new Float64Array(size); this.ls = new Float64Array(size); return; }
    const { memory, place } = this.fast, more = place(13, size) - memory.buffer.byteLength;
    if (more > 0) memory.grow(Math.ceil(more / 65536));
    const at = (what, List, n) => new List(memory.buffer, place(what, size), n);
    this.from = at(0, Int32Array, W * H + 1); this.full = at(1, Float64Array, W * H);
    this.strip = at(2, Float32Array, W * H * STRIPS); this.mean = at(3, Float32Array, W * H);
    this.bigN = at(4, Uint8Array, W * H); this.bigAt = at(5, Int32Array, W * H * BIGS);
    this.out = at(6, Float64Array, 2); at(7, Float64Array, SOFT.length).set(SOFT);
    this.list = at(8, Int32Array, size); this.seenBy = at(9, Int32Array, size); this.seenBy.fill(0); this.stamp = 0;
    this.lx = at(10, Float64Array, size); this.lz = at(11, Float64Array, size); this.ls = at(12, Float64Array, size);
  }
  speedUp() {
    this.fast = false;
    try {
      const memory = new WebAssembly.Memory({ initial: 32, maximum: 16384 }), code = Uint8Array.from(atob(PRESS), c => c.charCodeAt(0));
      this.fast = { memory, ...new WebAssembly.Instance(new WebAssembly.Module(code), { env: { memory } }).exports };
      this.lists(Math.max(this.cap, this.list.length));
    } catch (e) { this.fast = false; }   // then squeeze() and spots() do it, only slower
  }

  clear() { this.n = this.alive = this.goneN = 0; this.who.length = 0; this.sorted = false; this.cut = null; this.hurry = 1; this.packed = this.folded = false; }

  add(zombie) {
    if (this.n >= this.cap) this.grow(this.cap * 2);
    const i = this.n++;
    for (const k of NUMBERS) this[k][i] = 0;
    for (const k of FLAGS) this[k][i] = 0;
    this.w[i] = 1; this.who[i] = zombie; this.sorted = false;
    return i;
  }
  // The row is empty from now on; tidy() closes the gap.
  drop(i) { if (this.gone[i]) return; if (this.live[i]) { this.live[i] = 0; this.alive -= this.w[i]; } this.gone[i] = 1; this.goneN++; }
  setLive(i, v) { if (this.live[i] !== +v) { this.live[i] = +v; this.alive += v ? this.w[i] : -this.w[i]; } }

  tidy() {
    if (!this.goneN || this.goneN * (this.goneN < 64 ? 4 : 16) < this.n) return;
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
    const { live, scale, x, z, n } = this;
    let from = this.from;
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
    if (this.list.length < total) { this.lists(Math.max(total, this.cap)); from = this.from; }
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
    if (this.packed) this.weigh();
  }

  // How many infected each square holds, squads counted in full, and where they stand in it.
  weigh() {
    const { from, list, lx, lz, ls, w, full, strip, mean, bigN, bigAt } = this;
    this.folded = false; strip.fill(0);
    for (let c = 0; c < W * H; c++) {
      const s = from[c], e = from[c + 1];
      full[c] = e - s; bigN[c] = 0;
      if (s === e) continue;
      let sum = 0;
      for (let k = s; k < e; k++) sum += w[list[k]];
      full[c] = sum;
      if (sum === e - s) continue;
      this.folded = true;
      const z0 = (c % H - Z0) * CELL;
      let size = 0, all = 0;
      for (let k = s; k < e; k++) {
        if (ls[k] > BIG) { if (bigN[c] < BIGS) bigAt[c * BIGS + bigN[c]++] = k; continue; }
        const b = Math.floor((lz[k] - z0) / STRIP), m = w[list[k]];
        strip[c * STRIPS + (b < 0 ? 0 : b >= STRIPS ? STRIPS - 1 : b)] += m; size += ls[k] * m; all += m;
      }
      for (let b = 0; b < STRIPS; b++) strip[c * STRIPS + b] /= all;
      mean[c] = size / all;
    }
  }

  // The pushes of `n` neighbours in square `c`, which has squads, on one of size S.
  spots(c, n, S, soft) {
    const { strip, mean } = this, x0 = (Math.floor(c / H) - X0) * CELL, x1 = x0 + CELL, z0 = (c % H - Z0) * CELL, at = c * STRIPS;
    const min = 0.35 * (S + mean[c]), min2 = min * min, even = soft / STRIPS, own = 1 - soft;
    let px = AT[0], pz = AT[1], dice = DICE[0];
    while (n > 0) {
      const xa = px - min > x0 ? px - min : x0, wide = (px + min < x1 ? px + min : x1) - xa, za = pz - min, zb = pz + min;
      if (wide <= 0) break;
      let near = 0;
      for (let b = 0; b < STRIPS; b++) {   // how likely a neighbour stands in the part of each strip that is close enough
        const a = z0 + b * STRIP, lo = a > za ? a : za, deep = (a + STRIP < zb ? a + STRIP : zb) - lo, v = strip[at + b];
        const r = deep > 0 && v > 0 ? (v * own + even) * deep / STRIP : 0;
        REACH[b] = r; FROM[b] = lo; DEEP[b] = r > 0 ? deep / r : 0; near += r;
      }
      const share = near * wide / CELL;
      if (share < 1e-6) break;
      dice ^= dice << 13; dice ^= dice >>> 17; dice ^= dice << 5;
      const todo = Math.floor(n * share + (dice >>> 0) * 2.3283064365386963e-10), now = todo > 6 ? 6 : todo;   // after a few, look again from the new place
      const perX = wide / 65536, perZ = near / 65536;
      for (let j = 0; j < now; j++) {
        dice ^= dice << 13; dice ^= dice >>> 17; dice ^= dice << 5;   // one throw for both ways
        let r = (dice >>> 16) * perZ, b = 0;
        while (b < STRIPS - 1 && r >= REACH[b]) r -= REACH[b++];
        const ox = px - xa - (dice & 65535) * perX, oz = pz - FROM[b] - r * DEEP[b], od = ox * ox + oz * oz;
        if (od >= min2 || od <= 0.0001) continue;
        const k = min * 0.5 / Math.sqrt(od) - 0.5;
        px += ox * k; pz += oz * k;
      }
      if (todo <= 6) break;
      n -= 6 / share;
    }
    AT[0] = px; AT[1] = pz; DICE[0] = dice;
  }

  // The push of the infected at place `e` of the sorted list.
  shove(e, i, id, S) {
    const { lx, lz, ls, list, seenBy } = this, ox = AT[0] - lx[e], oz = AT[1] - lz[e], od = ox * ox + oz * oz, min = 0.35 * (S + ls[e]);
    if (od >= min * min || od <= 0.0001 || list[e] === i) return;
    if (ls[e] > BIG) { const o = list[e]; if (seenBy[o] === id) return; seenBy[o] = id; }
    const l = Math.sqrt(od), k = (min - l) * 0.5 / l;
    AT[0] += ox * k; AT[1] += oz * k;
  }

  // The same look around as in step(), at a row of squares some of which have squads: at most ROOM of all who really stand there.
  squeeze(a, b0, b1, i, id, S, type) {
    const { from, full, bigN, bigAt, lx, lz, ls, list, seenBy } = this, n = b1 - b0, c0 = a * H + b0;
    let all = 0, many = 0, sum = 0;
    for (let b = 0; b < n; b++) { const v = full[c0 + b]; COUNTS[b] = v; all += v; if (v > 40) { many++; sum += v; } }
    let soft = 0, more = 1;
    if (all > ROOM) {
      const crush = all / ROOM;
      more = crush > 4 ? 2 : 1 + (crush - 1) / 3;
      const l = Math.log2(crush);
      soft = type > 4 ? 0 : Math.min(0.95, SOFT[type] * Math.min(1, l * SOFT[6]) + Math.max(0, l - 3) * SOFT[7]);
    }
    if (many > 1) {
      const mid = sum / many;
      all = 0;
      for (let b = 0; b < n; b++) { const v = full[c0 + b]; if (v > 40) COUNTS[b] = v + (mid - v) * soft; all += COUNTS[b]; }
    }
    let left = all > ROOM ? ROOM : all, b = 0, skip = 0;
    if (all > ROOM) { skip = Math.random() * all; while (b < n - 1 && skip >= COUNTS[b]) skip -= COUNTS[b++]; }
    for (let q = 0; q <= n && left > 1e-9; q++) {
      const c = c0 + b, room = COUNTS[b] - skip, m = left < room ? left : room, s = from[c], rows = from[c + 1] - s, has = full[c];
      if (m > 0 && has > rows) {
        const bigs = bigN[c];
        if (bigs) {
          const share = m / has, half = bigs >> 1;
          for (let k = 0; k < half; k++) if (Math.random() < share) this.shove(bigAt[c * BIGS + k], i, id, S);
          this.spots(c, Math.max(0, m - bigs * share) * more, S, soft);
          for (let k = half; k < bigs; k++) if (Math.random() < share) this.shove(bigAt[c * BIGS + k], i, id, S);
        } else this.spots(c, m * more, S, soft);
      } else if (m > 0) {
        let k = m >= rows ? 0 : Math.floor(Math.random() * rows), px = AT[0], pz = AT[1];
        for (let j = Math.min(rows, Math.floor(m + Math.random())); j > 0; j--) {
          const e = s + k;
          if (++k === rows) k = 0;
          const ox = px - lx[e], oz = pz - lz[e], od = ox * ox + oz * oz, min = 0.35 * (S + ls[e]);
          if (od >= min * min || od <= 0.0001 || list[e] === i) continue;
          if (ls[e] > BIG) { const o = list[e]; if (seenBy[o] === id) continue; seenBy[o] = id; }
          const f = min * 0.5 / Math.sqrt(od) - 0.5;
          px += ox * f; pz += oz * f;
        }
        AT[0] = px; AT[1] = pz;
      }
      left -= m; skip = 0;
      if (++b === n) b = 0;
    }
  }

  // How many rows a square may have: ROWS from MANY infected on, more with fewer about.
  room() { return Math.round(ROWS * Math.max(1, MANY / this.alive)); }

  // Fold the buried into squads and unfold where there is room, a fifth of the field each time.
  regroup(g) {
    if (!this.folded && this.alive < PACK) return;
    if (this.cap < this.n + 4000) this.grow(this.cap * 2);
    const { from, list, live, cell, w, full } = this, room = this.room(), most = this.alive < LOOSE ? Infinity : room * 0.75;
    let left = 4000;   // new rows at most
    this.beat = (this.beat + 1) % 5;
    for (let a = this.beat; a < W; a += 5) for (let c = a * H; c < a * H + H; c++) {
      let rows = from[c + 1] - from[c];
      if (rows > room + SLACK && most < Infinity) this.fold(g, c, room);
      else if (full[c] > rows && rows < most) {
        for (let k = from[c], e = from[c + 1]; k < e && rows < most && left > 0; k++) {
          const i = list[k];
          if (!live[i] || cell[i] !== c) continue;
          while (w[i] > 1 && rows < most && left > 0) {
            const j = this.part(g, i, Math.floor(w[i] / 2));
            this.x[j] += rand(-0.6, 0.6); this.attack[j] = Math.random();
            if (this.state[j] !== ST.attack) this.z[j] = Math.min(WALL_Z - 0.6, this.z[j] + rand(-0.6, 0.6));
            rows++; left--;
            if (most < Infinity) break;
          }
        }
      }
    }
  }

  // Too many rows in square `c`: two of a kind and in about the same health become one that counts for both, those that count for
  // the least first. The tallest are left alone.
  fold(g, c, room) {
    const { from, list, live, cell, scale, type, state, helmet, w, who } = this, tall = [], some = [];
    for (let k = from[c], e = from[c + 1]; k < e; k++) {
      const i = list[k];
      if (live[i] && cell[i] === c && scale[i] <= BIG) { tall.push(scale[i] * (type[i] === 1 ? 0.9 : 1)); some.push(i); }
    }
    let over = tall.length - room;
    if (over <= 0) return;
    const line = Float64Array.from(tall).sort()[tall.length - (room >> 1)], kind = i => type[i] * 4 + (state[i] === ST.attack ? 2 : 0) + helmet[i];
    let row = some.filter((i, k) => tall[k] < line && state[i] !== ST.rise).sort((p, q) => kind(p) - kind(q) || who[p].hp - who[q].hp);
    for (let most = 2; over > 0 && most < 1e8; most *= 2) {
      const next = [];
      for (let k = 0; k < row.length; k++) {
        let i = row[k], j = row[k + 1];
        if (j === undefined || over <= 0 || w[i] + w[j] > most || kind(i) !== kind(j) || who[j].hp - who[i].hp > who[i].hp * 0.3) { next.push(i); continue; }
        k++; over--;
        const both = w[i] + w[j];
        if (Math.random() * both > w[i]) { const o = i; i = j; j = o; }   // which place the two take
        const p = who[i], q = who[j];
        p.hp = (p.hp * w[i] + q.hp * w[j]) / both; p.maxHp = (p.maxHp * w[i] + q.maxHp * w[j]) / both;
        w[i] = both; w[j] = 0; q.removeMe = true; g.crowdGone = true; this.drop(j);
        next.push(i);
      }
      row = next;
    }
  }

  // `n` of the squad in row `i` go their own way: a new row, standing in the same place.
  part(g, i, n) {
    const z = this.who[i].twin(), j = this.add(z);
    for (const k of NUMBERS) this[k][j] = this[k][i];
    for (const k of FLAGS) this[k][j] = this[k][i];
    z.slot = j; this.w[j] = n; this.w[i] -= n;
    g.zombies.push(z);
    return j;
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
  // Do more than a few stand in this spot's square, so that they hide the ground? (as of the last step)
  crowded(px, pz) { const c = col(px) * H + row(pz); return this.from[c + 1] - this.from[c] > 24; }
  nextStamp() { if (++this.stamp > 2e9) { this.seenBy.fill(0); this.stamp = 1; } return this.stamp; }

  // Many blasts of radius `r` at once: calls hurt(row, force, x, z) for everyone they reach, with their force there added up
  // (1 in the middle of one, 0.4 at its edge) and the way it blows. Those of one square count as one. `spots`: { x, z, n }.
  reached(spots, r, hurt) {
    if (!this.sorted) this.sort();
    const { from, list, live, cell, x, z } = this, by = new Map(), out = Math.ceil(r / CELL), squares = new Map();
    for (const s of spots) {
      const c = col(s.x) * H + row(s.z), b = by.get(c);
      if (b) { b.x += s.x * s.n; b.z += s.z * s.n; b.n += s.n; } else by.set(c, { x: s.x * s.n, z: s.z * s.n, n: s.n });
    }
    for (const [c, b] of by) {
      b.x /= b.n; b.z /= b.n;
      const cx = Math.floor(c / H), cz = c % H;
      for (let a = Math.max(0, cx - out); a <= Math.min(W - 1, cx + out); a++) for (let q = Math.max(0, cz - out); q <= Math.min(H - 1, cz + out); q++) {
        const k = a * H + q;
        if (from[k] === from[k + 1]) continue;
        const l = squares.get(k);
        if (l) l.push(b); else squares.set(k, [b]);
      }
    }
    for (const [c, near] of squares) for (let k = from[c], e = from[c + 1]; k < e; k++) {
      const i = list[k];
      if (!live[i] || cell[i] !== c) continue;
      let force = 0, fx = 0, fz = 0;
      for (const b of near) {
        const dx = x[i] - b.x, dz = z[i] - b.z, d = dx * dx + dz * dz;
        if (d > r * r) continue;
        const f = b.n * (1 - Math.sqrt(d) / r * 0.6);
        force += f; fx += dx * f; fz += dz * f;
      }
      if (force > 0) hurt(i, force, fx / force, fz / force);
    }
  }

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
    if (!this.packed && this.alive > PACK) { this.packed = true; if (this.fast === null) this.speedUp(); }
    else if (this.packed && this.alive < LOOSE && !this.folded) this.packed = false;
    this.sort();
    const { packed, full, w, x, y, z, turn, heading, phase, speed, tx, tz, scale, react, seen, ex, ez, pace, groan, attack, died, leave, off,
      state, wait, type, live, gone, from, list, lx, lz, ls, at, seenBy, who, near, out } = this, press = this.fast && packed ? this.fast.press : null;
    const n = this.n, wallZ = WALL_Z - 0.6;
    const { tally, cut } = this, settle = SETTLE * this.hurry, leaving = this.leaving;
    let lastDt = -1, k4 = 0, k5 = 0, lying = 0, hits = 0, blows = 0, near2 = 2, near4 = 4;
    if (packed) { const d = Math.max(0.001, t - this.last); near2 = Math.max(2, Math.min(6, Math.round(THINK / d))); near4 = Math.max(4, Math.min(12, Math.round(THINK_FAR / d))); }
    this.last = t;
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
            if (attack[i] <= 0) {
              attack[i] = 1;
              if (!packed || who[i].def.boss) g.damageWall(who[i].def.dps, who[i]);
              else { hits++; blows += who[i].def.dps * w[i]; if (HITS.length < 8) HITS.push(who[i]); else if (Math.random() * hits < 8) HITS[Math.floor(Math.random() * 8)] = who[i]; }
            }
          } else if (z[i] >= tz[i] - 0.05) {
            state[i] = ST.attack;
            if (who[i].def.explode) { const b = who[i], many = w[i]; b.hp = 0; b.die(new THREE.Vector3(0, 0, -1), {}, 0); g.damageWall(100 * many, b); this.moved(i, 1e9, 1e9); if (gone[i]) continue; }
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
                const v = (rr + 2.5 - od) / 2.5;
                // only steer when the obstacle is ahead
                if ((-ox) * dx + (-oz) * dz > -0.5) { dx += (sx + ox / od * 0.5) * v * 1.4; dz += (sz + oz / od * 0.5) * v * 1.4; }
                if (od < rr) { px = o.x + ox / od * rr; pz = o.z + oz / od * rr; }
              }
            }
            // keep a little room from the infected nearby
            const ca = col(px), cb = row(pz), reach = S > BIG ? 2 : 1, id = this.nextStamp();
            const b0 = Math.max(0, cb - reach), b1 = Math.min(H - 1, cb + reach) + 1;
            if (press) { press(i, id, px, pz, S, type[i], ca, cb); px = out[0]; pz = out[1]; }
            else for (let a = Math.max(0, ca - reach), a1 = Math.min(W - 1, ca + reach); a <= a1; a++) {
              const start = from[a * H + b0], m = from[a * H + b1] - start, most = m > ROOM ? ROOM : m;
              if (packed) {
                let all = 0;
                for (let c = a * H + b0; c < a * H + b1; c++) all += full[c];
                if (all > m) { AT[0] = px; AT[1] = pz; this.squeeze(a, b0, b1, i, id, S, type[i]); px = AT[0]; pz = AT[1]; continue; }
              }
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
      wait[i] = x[i] * x[i] + z[i] * z[i] > FAR * FAR ? near4 : near2;
    }
    // in a packed crowd the blows on the wall land together
    if (hits) { for (const b of HITS) g.damageWall(blows / HITS.length, b); HITS.length = 0; }
    if (packed) this.regroup(g);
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
