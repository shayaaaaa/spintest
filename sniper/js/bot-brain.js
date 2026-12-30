// The practice bot's memory and the way it learns from it.
// Every decision the bot takes in a match is written down with what it looked like and what came of it (its reward). The
// memory is the source of all it knows: before each match it reads its past matches again, newest weighing most, and after
// each match it learns from what it just did.

// Learns how much each part of a situation adds to the reward (Bayesian linear regression). It also knows how sure it is of
// each number, and `draw` picks numbers within that doubt: things it has hardly tried get tried, things that failed often
// are left alone (Thompson sampling).
export class Learner {
  // names: the parts; prior: what a beginner thinks, {name: value or [value, doubt]}
  constructor(names, prior = {}, { doubt = 0.3, noise = 0.5 } = {}) {
    this.names = names; this.at = Object.fromEntries(names.map((n, i) => [n, i])); this.noise = noise;
    const n = this.n = names.length;
    this.P = new Float64Array(n * n); this.q = new Float64Array(n); this.mean = new Float64Array(n); this.C = new Float64Array(n * n);
    names.forEach((name, i) => { const [m, d] = [].concat(prior[name] ?? 0, doubt), k = 1 / (d * d); this.P[i * n + i] = k; this.q[i] = k * m; });
    this.solve();
  }
  // x: [[index, value], ...]; r: the reward; w: how much it counts
  see(x, r, w = 1) {
    const k = w / (this.noise * this.noise), { P, q, n } = this;
    for (const [i, a] of x) { q[i] += k * a * r; for (const [j, b] of x) P[i * n + j] += k * a * b; }
    this.stale = true;
  }
  solve() {
    const { P, q, C, mean, n } = this;
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let s = P[i * n + j];
      for (let k = 0; k < j; k++) s -= C[i * n + k] * C[j * n + k];
      C[i * n + j] = i === j ? Math.sqrt(Math.max(1e-9, s)) : s / C[j * n + j];
    }
    for (let i = 0; i < n; i++) { let s = q[i]; for (let k = 0; k < i; k++) s -= C[i * n + k] * mean[k]; mean[i] = s / C[i * n + i]; }
    this.back(mean);
    this.stale = false;
  }
  back(v) { const { C, n } = this; for (let i = n - 1; i >= 0; i--) { let s = v[i]; for (let k = i + 1; k < n; k++) s -= C[k * n + i] * v[k]; v[i] = s / C[i * n + i]; } return v; }
  draw(bold = 1) {
    if (this.stale) this.solve();
    const v = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) v[i] = bold * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
    this.back(v);
    for (let i = 0; i < this.n; i++) v[i] += this.mean[i];
    return v;
  }
  // how unsure it is of a difference, c: [[index, share], ...]
  unsure(c) { const { C, n } = this, y = new Float64Array(n); for (const [i, a] of c) y[i] += a; let s = 0; for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) y[i] -= C[i * n + k] * y[k]; y[i] /= C[i * n + i]; s += y[i] * y[i]; } return Math.sqrt(s); }
  know(name) { if (this.stale) this.solve(); return this.mean[this.at[name]]; }
  // names of parts, or {name: value} -> the form `see` wants
  mix(...parts) { const x = []; for (const p of parts) if (typeof p === 'string') x.push([this.at[p], 1]); else for (const k in p) if (p[k]) x.push([this.at[k], p[k]]); return x; }
}
export const sum = (w, x) => { let s = 0; for (const [i, a] of x) s += w[i] * a; return s; };

// ---------------------------------------------------------------- the memory, apart from the player's own save
// {sniper, horde}: matches against the player. {self, seen}: matches it played alone against itself, and what it saw the
// player do. Those two count for less, and only the newest are kept.
const KEY = 'deadeye-outpost-bot-v1', KEEP = 40, EXTRA = 24, FADE = 0.96, WORTH = { self: 0.4, seen: 0.5 };
const SIDES = ['sniper', 'horde'], store = typeof localStorage === 'undefined' ? null : localStorage;
let mem = null;
function tidy(m) {
  for (const kind in WORTH) { const o = m[kind] = Object(m[kind]), n = Object(o.n); o.n = {}; for (const s of SIDES) { if (!Array.isArray(o[s])) o[s] = []; o.n[s] = +n[s] || 0; } }
  m.due = +m.due || 0;
  if (!(Number.isFinite(m.hand?.swing) && Number.isFinite(m.hand?.pull))) delete m.hand;
  return m;
}
export function brain() {
  if (mem) return mem;
  try { const m = JSON.parse(store.getItem(KEY)); if (m?.v === 1 && Array.isArray(m.sniper) && Array.isArray(m.horde)) return mem = tidy(m); } catch (e) { /* none yet, or unreadable */ }
  return mem = tidy({ v: 1, sniper: [], horde: [] });
}
function write() {
  for (let k = 1; k > 0.06; k /= 2) {   // no room left: the oldest matches go first
    for (const side of SIDES) {
      const l = mem[side]; let extra = l.length - Math.floor(KEEP * k);
      for (const m of l) if (extra-- > 0) delete m.rows;
      for (const kind in WORTH) mem[kind][side].splice(0, mem[kind][side].length - Math.floor(EXTRA * k));
    }
    try { store.setItem(KEY, JSON.stringify(mem)); return; } catch (e) { /* storage full or unavailable */ }
  }
}
export const matches = side => brain()[side];
// kind: nothing for a match against the player, or 'self' or 'seen'
export function remember(side, match, kind) {
  const m = brain(), l = kind ? m[kind][side] : m[side];
  if (!l.includes(match)) { l.push(match); if (kind) m[kind].n[side]++; }
  while (l.length > 200) l.shift();
  write();
}
export function forgetAll() { mem = tidy({ v: 1, sniper: [], horde: [] }); try { store.removeItem(KEY); } catch (e) { /* unavailable */ } }
// how much it has been through, in matches
export const practice = side => { const m = brain(); return m[side].length + 0.4 * m.self.n[side] + 0.5 * m.seen.n[side]; };

// A row of a match: [which learner, reward, how many times, index or [index, value], ...]. Equal situations share a row.
export function note(rows, k, x, r) {
  const parts = x.map(([i, a]) => a === 1 ? i : [i, +a.toFixed(1)]), key = k + ':' + JSON.stringify(parts);
  rows.seen ||= new Map();
  const old = rows.seen.get(key);
  if (old) { old[1] = +((old[1] * old[2] + r) / (old[2] + 1)).toFixed(3); old[2]++; return; }
  const row = [k, +r.toFixed(3), 1, ...parts];
  rows.seen.set(key, row); rows.push(row);
}
export function study(learners, rows, w = 1) { for (const [k, r, n, ...parts] of rows) learners[k]?.see(parts.map(p => Array.isArray(p) ? p : [p, 1]), r, w * n); }
// Go through all it remembers again. A memory fades with every match against the player that came after it.
export function relive(side, learners) {
  const m = brain(), real = m[side];
  for (const [l, worth] of [[real, 1], [m.self[side], WORTH.self], [m.seen[side], WORTH.seen]]) for (const r of l) if (Array.isArray(r.rows)) study(learners, r.rows, worth * FADE ** real.filter(o => o.at > r.at).length);
  for (const l of learners) l.solve();
}
