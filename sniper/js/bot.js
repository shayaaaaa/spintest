// The practice bot for PvP. It plays by the players' rules, through the same orders and the same guns: it sees what a player
// would see, needs time to react, and its hand shakes. What it does is up to bot-brain.js: it scores what came of every
// decision, keeps that, and plays by it from then on. It learns in three ways: from its matches against the player, from
// matches against itself (gym.js), and from watching what the player does with the side it does not play (its `eye`).
import * as THREE from './three.module.min.js';
import { EYE, WALL_Z, WALL_HALF } from './data.js';
import { DEPLOY } from './horde.js';
import { hungrier, DUEL, SHOP, TRICKS, FLAG, duelPrice, duelUnit, duelUnits } from './duel.js';
import { Learner, sum, note, study, relive, remember, matches, brain, practice } from './bot-brain.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), rand = (a, b) => a + Math.random() * (b - a), pick = l => l[Math.floor(Math.random() * l.length)];
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const tag = (group, list) => list.map(v => group + ':' + v);
const V = new THREE.Vector3();

// what both sides share: the match's record, and habits that only the end of a match can judge
class Bot {
  // kind: nothing for the player's opponent, 'self' for a match against itself, 'seen' for the eye that only watches
  constructor(side, learners, habits, kind) {
    this.side = side; this.habits = habits; this.kind = kind; this.plan = null;
    const names = Object.entries(habits).flatMap(([k, l]) => tag(k, l));
    this.L = [...learners, new Learner(names, {}, { doubt: 0.35, noise: 1 })];
    this.last = this.L.length - 1;
    if (kind === 'seen') return;
    relive(side, this.L);
    this.bold = side === 'horde' ? Math.max(0.3, 1 - 0.09 * practice(side)) : 1;   // with the zombies it tries fewer new things the more it knows; with the rifle that made it worse
    this.before = this.L.map(l => l.mean.slice());
    this.par = usual(side, kind);
    const w = this.L[this.last].draw(this.bold);   // this match's habits
    this.way = Object.fromEntries(Object.entries(habits).map(([k, l]) => [k, l.reduce((a, b) => w[this.L[this.last].at[k + ':' + a]] >= w[this.L[this.last].at[k + ':' + b]] ? a : b)]));
  }
  start(g) { this.g = g; this.D = g.duel; this.rec = { at: Date.now(), map: this.D.map, t: 0, end: 0, rows: [] }; this.wait = 0.6; this.begin();
    if (!this.kind) { this.eye = this.side === 'sniper' ? new HordeBot('seen') : new SniperBot('seen'); this.eye.start(g); this.eye.owner = this; }
  }
  learn(k, x, r) { note(this.rec.rows, k, x, clamp(r, -3, 4)); }   // written down now, learned from after the match
  // Written down at the end, and whenever the app is hidden or the match is left: what was learned counts even then.
  save() {
    if (!this.rec || this.rec.end || this.D.t < 20) return;
    this.rec.t = Math.floor(this.D.t);
    if (this.kind !== 'seen' || this.rec.rows.length) remember(this.side, this.rec, this.kind);
    this.eye?.save();
  }
  finish() {
    if (this.rec.end) return;
    this.close();
    if (this.kind === 'seen') { this.save(); this.rec.end = 1; delete this.rec.rows.seen; return; }
    const T = Math.max(20, this.D.t), good = Math.log(T / this.par) / 0.22 * (this.side === 'sniper' ? 1 : -1), l = this.L[this.last];
    this.learn(this.last, l.mix(...Object.entries(this.way).map(([k, v]) => k + ':' + v)), good);
    this.eye?.finish();
    Object.assign(this.rec, { way: Object.values(this.way).join(' '), sent: this.D.sent, kills: this.g.stats.kills });
    this.save(); this.rec.end = 1; this.rec.t = Math.floor(this.D.t); this.grow();
    if (!this.kind) brain().due = Math.min(6, brain().due + 2);   // matches against itself, as soon as there is time
    else if (this.side === 'horde') brain().due = Math.max(0, brain().due - 1);
    remember(this.side, this.rec, this.kind);
    study(this.L, this.rec.rows); this.L.forEach(l => l.solve());
    delete this.rec.rows.seen;
  }
  grow() {}   // what practice does to its body
  // what happens on the field, for the side that cares
  bitten(n, z) { this.eye?.bitten(n, z); }
  fell(z) { this.eye?.fell(z); }
  boomed(...a) { this.eye?.boomed(...a); }
  saw() {}
  // How far the best of a group stands out from the rest of it, and how much of that is new since the match began.
  leader(k, names) {
    const l = this.L[k], at = names.map(n => l.at[n]), top = v => { const best = at.reduce((a, b) => v[a] >= v[b] ? a : b); return [best, v[best] - at.reduce((s, i) => s + v[i], 0) / at.length]; };
    const [best, lead] = top(l.mean), was = this.before[k];
    const doubt = l.unsure([[best, 1], ...at.map(i => [i, -1 / at.length])]);   // too unsure to say so: nothing learned yet
    return { name: l.names[best].split(':')[1], lead, sure: lead / doubt, fresh: lead < doubt * 0.8 ? 0 : lead - (was[best] - at.reduce((s, i) => s + was[i], 0) / at.length) };
  }
  // The two or three clearest things this match taught it, in words.
  lessons() {
    const l = this.taught().filter(x => x && x.text && x.size > 0.012).sort((a, b) => b.size - a.size), out = [], had = new Set();
    for (const x of l) if (!had.has(x.kind) && out.length < 3) { had.add(x.kind); out.push(x.text); }
    return out.length ? out : ['Nothing certain yet. It noted what worked and keeps trying things.'];
  }
  // What it is surest of by now, for the ledger.
  knows() { const had = new Set(); return this.taught().filter(x => x.sure > 1).sort((a, b) => b.sure - a.sure).filter(x => !had.has(x.kind) && had.add(x.kind)).slice(0, 5).map(x => x.text); }
  stop() { if (this.rec && !this.rec.end && this.D.t >= 20) { this.grow(); this.save(); } }
}
// how long matches usually last, the latest counting most
export function usual(side, kind) { let s = 330 * 1.5, n = 1.5; for (const m of kind ? brain()[kind][side] : matches(side)) if (m.end) { s = s * 0.85 + m.t; n = n * 0.85 + 1; } return s / n; }

// ================================================================ the bot sends the horde
const LANES = { left: -34, midleft: -17, middle: 0, midright: 17, right: 34, both: 0 }, PACK = { one: 1, five: 5, ten: 10 };
const UNITS = ['walker', 'runner', 'soldier', 'bloater', 'brute', 'boss'];
const SEND = ['base', 'late', ...tag('unit', UNITS), ...tag('pack', Object.keys(PACK)), ...tag('lane', Object.keys(LANES)), ...[0, 1, 2].flatMap(m => tag('map' + m, Object.keys(LANES))),
  'busy', 'away', 'thin', 'thick', 'fog', 'roar', 'decoy', 'moon', 'hp', 'claws', 'legs'];
const TRICK = TRICKS.flatMap(t => tag(t.key, ['few', 'some', 'many']));

export class HordeBot extends Bot {
  constructor(kind) {
    super('horde', [
      new Learner(SEND, { base: [0.8, 0.5], hp: [0.05, 0.05], claws: [0.05, 0.05], legs: [0.03, 0.05], busy: [0, 0.15], away: [0, 0.15], ...Object.fromEntries([0, 1, 2].flatMap(m => tag('map' + m, Object.keys(LANES)).map(k => [k, [0, 0.12]]))) }, { doubt: 0.25, noise: 0.6 }),
      new Learner(TRICK, {}, { doubt: 0.4, noise: 0.9 }),
    ], { share: ['little', 'half', 'most'], calm: ['now', 'waits'], rhythm: ['steady', 'waves', 'flood'] }, kind);
  }
  begin() {
    Object.assign(this, { open: [], purse: 0, goal: null, goalT: 3, next: null, nextT: 0, seen: this.D.brains, tapT: 2, rate: 1, bites: 0, tries: [], spend: DUEL.brainRate, rush: false, scoutT: 2 });
  }
  order(m) { this.g.duelHear(m); }
  level(k) { return this.D.lv.horde[k]; }

  // the scores of what was sent, by the bot or by the player it watches
  look(dt) {
    const D = this.D;
    const bit = this.bites - (this.bitesWas || 0); this.bitesWas = this.bites;
    this.flow = (this.flow || 0) + (bit / dt - (this.flow || 0)) * Math.min(1, dt / 25);   // wall damage a second, lately
    for (const p of this.open) if ((p.left <= 0 && D.t > p.t + 3) || D.t > p.t + 60) this.score(p);
    this.open = this.open.filter(p => !p.done);
    for (const t of this.tries) if (D.t > t.t + 16) { t.done = true; this.learn(1, t.x, clamp((this.bites - t.bites) / 16 / Math.max(3, t.flow) - 1, -1, 3) * 0.7); }
    this.tries = this.tries.filter(t => !t.done);
  }
  step(dt) {
    const D = this.D;
    this.eye?.look(dt); this.look(dt);
    if (D.brains > this.seen) this.purse += this.goal ? (D.brains - this.seen) * { little: 0.3, half: 0.5, most: 0.7 }[this.way.share] : 0;
    this.seen = D.brains;
    if ((this.wait -= dt) > 0) return;
    this.wait = 0.2;
    this.tricks();
    this.fetch();
    this.shop();
    this.send();
  }

  // ------------------------------------------------- sending
  scene() {
    const g = this.g, D = this.D, n = g.aliveCount(), x = [];
    if (g.reloading > 0 || D.shopping) x.push('busy');
    if (n < 6) x.push('thin'); else if (n > 22) x.push('thick');
    if (g.fogT > 0) x.push('fog'); if (g.roarT > 0) x.push('roar'); if (g.zombies.some(z => z.decoy && z.alive)) x.push('decoy'); if (D.moon) x.push('moon');
    return x;
  }
  now(seen) { return this.L[0].mix('base', { late: this.D.t / 300, hp: this.level('hp'), claws: this.level('claws'), legs: this.level('legs') }, ...seen); }
  plans(w) {
    const D = this.D, L = this.L[0], base = sum(w, this.now(this.scene()));
    let best = null;
    for (const unit of duelUnits(D.lv.horde)) {
      if ((D.cardCD[unit] || 0) > 3) continue;
      for (const pack in PACK) {
        if (unit === 'boss' && pack !== 'one') continue;
        for (const lane in LANES) {
          if (unit === 'boss' && lane === 'both') continue;
          const away = lane !== 'both' && Math.abs(Math.atan2(-LANES[lane], 38) - this.g.yaw) > 0.5, x = L.mix('unit:' + unit, 'pack:' + pack, 'lane:' + lane, 'map' + D.map + ':' + lane, ...(away ? ['away'] : [])), v = base + sum(w, x);
          if (!best || v > best.v) best = { v, unit, pack, lane, x };
        }
      }
    }
    return best;
  }
  send() {
    const D = this.D, L = this.L[0];
    if (D.t < this.tapT) return;
    // some matches it saves up first and then sends all of it at once
    const hold = { steady: 0, waves: 25, flood: 55 }[this.way.rhythm];
    if (hold) {
      const pot = D.brains - (this.goal ? this.purse : 0), full = Math.max(60, D.income * hold);
      this.rush = this.rush ? pot > full * 0.15 : pot >= full;
      if (!this.rush) {   // in the opening a lone walker now and then, so the field is not empty
        if (D.t < 45 && !this.g.aliveCount() && D.t > this.scoutT) { this.order({ d: ['walker', rand(-30, 30), rand(-40, -33), 1] }); this.seen = D.brains; this.scoutT = D.t + rand(13, 18); }
        return;
      }
    }
    if (!this.next) { this.next = this.plans(L.draw(this.bold)); this.nextT = D.t; if (!this.next) return; }
    const N = this.next, U = duelUnit(N.unit), n = PACK[N.pack] * (N.lane === 'both' ? 2 : 1), free = D.brains - (this.goal ? this.purse : 0), room = DUEL.maxUnits - this.g.aliveCount();
    if (free < U.cost * n || room < Math.min(n, 5) || (D.cardCD[N.unit] || 0) > 0.1) { if (D.t - this.nextT > 45) this.next = null; return; }
    // a patient one waits a little for the sniper to reload or look away
    const seen = this.scene();
    if (this.way.calm === 'waits' && !seen.includes('busy') && D.t - this.nextT < 7 && this.nextT > 0 && L.know('busy') > -0.05) return;
    const p = this.group([...this.now(seen), ...N.x], () => {
      for (const lx of N.lane === 'both' ? [-34, 34] : [LANES[N.lane]]) {
        D.cardCD[N.unit] = 0;
        this.order({ d: [N.unit, clamp(lx + rand(-5, 5), -DEPLOY.xMax, DEPLOY.xMax), rand(-40, -33), PACK[N.pack]] });
      }
    });
    this.seen = D.brains;
    if (p.cost > 0) { this.spend += (p.cost / Math.max(1, D.t - (this.sentAt || 0)) - this.spend) * 0.2; this.sentAt = D.t; }
    this.next = null; this.tapT = D.t + rand(0.45, 1.1);
  }
  // send a group and keep an eye on what it does
  group(x, send) {
    const p = { t: this.D.t, x, left: 0, dmg: 0, cost: 0 }, was = this.D.brains, count = this.g.zombies.length, by = this.owner || this;
    by.plan = p; send(); by.plan = null;
    p.left = this.g.zombies.length - count; p.cost = was - this.D.brains;
    if (p.cost > 0) this.open.push(p);
    return p;
  }
  // the player sends some, or uses a trick: the bot learns from that too
  sends(key, x, n, send) {
    const D = this.D, pack = n >= 10 && key !== 'boss' ? 'ten' : n >= 5 && key !== 'boss' ? 'five' : 'one', lane = Object.keys(LANES).filter(k => k !== 'both').reduce((a, b) => Math.abs(LANES[a] - x) <= Math.abs(LANES[b] - x) ? a : b);
    this.group([...this.now(this.scene()), ...this.L[0].mix('unit:' + key, 'pack:' + pack, 'lane:' + lane, 'map' + D.map + ':' + lane)], send);
  }
  tricked(key) { const n = this.crowd(); this.tries.push({ t: this.D.t, x: this.L[1].mix(key + ':' + n[1]), bites: this.bites, flow: this.flow || 0 }); }
  count() { return this.rec.rows.reduce((s, r) => s + (r[0] === 0 ? r[2] : 0), 0); }
  crowd() { const n = this.g.zombies.filter(z => z.alive && !z.decoy && z.state !== 'rise').length; return [n, n < 6 ? 'few' : n < 16 ? 'some' : 'many']; }
  bitten(n, z) { this.bites += n; if (z.plan) z.plan.dmg += n; }
  fell(z) { if (z.plan) z.plan.left--; }
  score(p) {
    p.done = true;
    const min = p.t / 60, r = Math.sqrt(p.dmg / p.cost / (4 * (1 + 0.1 * min + 0.12 * min * min)));   // wall damage for each brain, against what is usual by then
    this.rate += (r - this.rate) * 0.1;
    this.learn(0, p.x, r);
  }

  // One zombie for each of the crates that open the match, once it is down; it takes a moment to notice, as a player does.
  fetch() {
    const D = this.D;
    for (const C of D.boxes) {
      if (D.t > 45 || C.y > 0 || C.asked) continue;
      C.see ??= D.t + rand(0.5, 3.5);
      if (D.t < C.see || D.brains < duelUnit('walker').cost) continue;
      C.asked = true;
      if (!this.g.zombies.some(z => z.alive && !z.decoy && Math.hypot(z.pos.x - C.x, z.pos.z - C.z) < 9)) { D.cardCD.walker = 0; this.order({ d: ['walker', C.x + rand(-3, 3), C.z - rand(1, 4), 1] }); this.seen = D.brains; }
    }
  }

  // ------------------------------------------------- tricks: when to use them, by how many are out there
  tricks() {
    const D = this.D, L = this.L[1], [n, size] = this.crowd();
    if (D.t < 12 || n < 2) return;
    for (const T of TRICKS) {
      if (D.wait[T.key] > 0 || (T.key === 'roar' && !this.level('roar')) || D.t < (this['held' + T.key] || 0)) continue;
      const w = L.draw(this.bold), v = s => w[L.at[T.key + ':' + s]], best = Math.max(v('few'), v('some'), v('many'));
      if (v(size) < best && D.t < (this['due' + T.key] ||= D.t + 40)) { this['held' + T.key] = D.t + 2; continue; }   // a better moment may come
      this['due' + T.key] = 0;
      this.tricked(T.key);
      this.order({ a: T.key });
      return;
    }
  }

  // ------------------------------------------------- upgrades: what each is worth over the time that is left, for its price
  shop() {
    const D = this.D, lv = D.lv.horde, L = this.L[0];
    if (this.goal) {
      const cost = duelPrice('horde', this.goal, lv);
      if (cost === null) this.goal = null;
      else if (this.purse >= cost && D.brains >= cost) { this.order({ b: this.goal }); this.purse -= cost; this.seen = D.brains; this.goal = null; this.goalT = D.t + rand(0.5, 1.5); }
      return;
    }
    if (D.t < this.goalT) return;
    const w = L.draw(this.bold), left = clamp(this.par * 1.1 - D.t, 50, 260), r = Math.max(0.35, this.rate), spend = Math.max(D.income, this.spend) * left, W = k => w[L.at[k]], gain = v => clamp(2 * v / r, -0.5, 0.8) * spend;
    const units = duelUnits(lv), top = Math.max(...units.map(u => W('unit:' + u))), fresh = ['soldier', 'bloater', 'brute', 'boss'][lv.breed];
    const worth = {
      hp: gain(W('hp')), claws: gain(W('claws')), legs: gain(W('legs')), hunger: D.income / (1 + 0.2 * lv.hunger) * 0.2 * left, breed: fresh ? gain(W('unit:' + fresh) - top) : 0,
      fog: gain(W('fog')) * 2 / 34, decoy: gain(W('decoy')) * 0.08, roar: gain(W('roar')) * (lv.roar ? 2 : 8) / 30,
    };
    let best = null;
    for (const { key } of SHOP.horde) { const cost = duelPrice('horde', key, lv); if (cost === null) continue; const v = worth[key] / cost; if (v > 1 && (!best || v > best.v)) best = { v, key }; }
    if (best) this.goal = best.key; else { this.goalT = D.t + 8; this.purse = 0; }
  }
  close() { for (const p of this.open) if (this.D.t - p.t > 12 || p.left <= 0) this.score(p); this.open = []; }
  taught() {
    const PLACE = { left: 'your far left', midleft: 'your left', middle: 'the middle', midright: 'your right', right: 'your far right', both: 'both sides at once' }, NAME = { walker: 'Walkers', runner: 'Runners', soldier: 'Soldiers', bloater: 'Bloaters', brute: 'Brutes', boss: 'Butchers' }, out = [];
    const u = this.leader(0, tag('unit', UNITS)), p = this.leader(0, tag('pack', Object.keys(PACK))), l = this.leader(0, tag('lane', Object.keys(LANES)));
    out.push({ kind: 'unit', sure: u.sure, size: u.fresh, text: `${NAME[u.name]} hurt your wall most. It will send more of them.` });
    out.push({ kind: 'pack', sure: p.sure, size: p.fresh, text: p.name === 'one' ? 'Single zombies work better on you than groups.' : `Groups of ${PACK[p.name]} work better on you than ${p.name === 'ten' ? 'small ones' : 'single zombies'}.` });
    out.push({ kind: 'lane', sure: l.sure, size: l.fresh * 1.2, text: l.name === 'both' ? 'You have trouble with both sides at once.' : `You are weakest on ${PLACE[l.name]}.`.replace('weakest on the', 'weakest in the') });
    const busy = this.L[0].know('busy'), bw = this.before[0][this.L[0].at.busy];
    const doubt = this.L[0].unsure([[this.L[0].at.busy, 1]]), r = this.leader(this.last, tag('rhythm', this.habits.rhythm));
    out.push({ kind: 'rhythm', sure: r.sure, size: r.fresh * 0.2, text: { steady: 'A steady stream works better on you than saving up for a rush.', waves: 'Saving up for short rushes works on you.', flood: 'Saving up for one huge rush works best on you.' }[r.name] });
    if (busy > 0.04 && busy > doubt * 0.8) out.push({ kind: 'busy', sure: busy / doubt, size: (busy - bw) * 1.5, text: 'It pays to attack while you reload or shop.' });
    for (const T of TRICKS) { const t = this.leader(1, tag(T.key, ['few', 'some', 'many'])); if (t.name !== 'few') out.push({ kind: 'trick' + T.key, sure: t.sure, size: t.fresh * 0.25, text: `${T.name} work${T.key === 'decoy' ? '' : 's'} best with ${t.name === 'many' ? 'a big horde' : 'a small group'} on the field.` }); }
    return out;
  }
}

// ================================================================ the bot holds the wall
const GUNS = ['sniper', 'auto', 'pistol', 'rocket'], FAR = ['near', 'mid', 'far', 'edge'], CARE = { quick: 0.12, steady: 0.38, careful: 0.8 };
const reach = d => d < 26 ? 'near' : d < 42 ? 'mid' : d < 60 ? 'far' : 'edge';
const SHOT = ['base', ...tag('gun', GUNS), 'head', ...tag('head', FAR), ...tag('care', Object.keys(CARE)), ...tag('headcare', Object.keys(CARE)), ...GUNS.flatMap(g => tag(g, FAR)), 'fast', 'big', 'helmet', 'crowd:few', 'crowd:some', 'crowd:many',
  // added later, so at the end: which gun is good at what
  ...['sniper', 'auto', 'pistol'].flatMap(g => [g + ':fast', g + ':big']), 'blast', ...tag('blast', FAR)];
const TIME = ['base', ...tag('gun', GUNS), ...tag('care', Object.keys(CARE)), 'fresh', 'turn', 'swap', 'bolt'];
const POWER = ['base', 'late', 'dmg', 'speed', 'mag', ...tag('rifle', [1, 2, 3, 4]), ...tag('auto', [1, 2, 3]), ...tag('rocket', [1, 2]), 'thin', 'thick', 'fog'];
const HARM = { walker: 6, runner: 5, soldier: 8, bloater: 16, brute: 16, boss: 45 };

// The hand. It swings too far (by HAND.over) and lets recoil climb, and does not know by how much. It sees where each swing
// and each shot ended up, and after every match corrects itself by a part of what it was off: it takes some matches to get steady.
export const HAND = { over: 0.9, rate: 0.14 };
export function hands() {
  const m = brain();
  if (!m.hand) { m.hand = { swing: 0, pull: 0 }; for (const r of matches('sniper')) steady(r.hand); }
  return { ...m.hand };   // how much shorter to swing, how much recoil to hold down
}
function steady(seen, part = 1) {
  const h = brain().hand;
  if (seen) for (const k of ['swing', 'pull']) { const [n, off] = seen[k]; if (n > 5) h[k] = clamp(h[k] + HAND.rate * part * off / n, 0, 1); }
}
// Practice also makes it quicker to react and steadier: up to 45% and 50%.
export function body() { const k = 1 - Math.exp(-practice('sniper') / 14); return { quick: 1 - 0.45 * k, still: 1 - 0.5 * k }; }

export class SniperBot extends Bot {
  constructor(kind) {
    super('sniper', [
      new Learner(SHOT, { base: [0.8, 0.4], head: [0.6, 0.6], blast: [0, 0.2] }, { doubt: 0.5, noise: 0.8 }),
      new Learner(POWER, { base: [0.9, 0.5], dmg: [0.06, 0.07], speed: [0.06, 0.07], mag: [0.06, 0.07], ...Object.fromEntries([1, 2, 3, 4].map(i => ['rifle:' + i, [0.12 * i, 0.3]])), ...Object.fromEntries([1, 2, 3].map(i => ['auto:' + i, [0.12 * i, 0.3]])), ...Object.fromEntries([1, 2].map(i => ['rocket:' + i, [0.12 * i, 0.3]])) }, { doubt: 0.2, noise: 0.35 }),
      new Learner(TIME, { base: [0.5, 0.3], fresh: [0.3, 0.2], turn: [0.4, 0.3], swap: [0.6, 0.3], bolt: [0.5, 0.3] }, { doubt: 0.25, noise: 0.4 }),
    ], { first: ['nearest', 'soon', 'any'], repair: ['late', 'half', 'early'], strike: ['small', 'crowd'] }, kind);
  }
  begin() {
    const g = this.g;
    if (this.kind === 'seen') { Object.assign(this, { targets: [], left: [], took: 0, workT: 0, burst: null }); return; }
    this.skill = body();
    Object.assign(this, { yaw: 0, pitch: -0.2, off: [0, 0], kick: 0, act: null, busy: 0.8, shopT: rand(4, 7), left: [], work: 0, workT: 0, took: 0, hand: hands(), lanes: matches('sniper').slice(-8).flatMap(m => m.lanes || []), rec: { ...this.rec, lanes: [], hand: { swing: [0, 0], pull: [0, 0] }, hits: 0 } });
    g.yaw = 0; g.pitch = -0.2;
  }
  // where the player sends from: the bot looks there when it is quiet
  saw(key, x) { this.rec.lanes.push(Math.round(x)); if (this.rec.lanes.length > 60) this.rec.lanes.splice(Math.floor(Math.random() * 60), 1); }
  boomed(p, radius, dmg) {   // just before a blast does its damage
    let done = 0;
    for (const z of this.g.zombies) if (z.alive) { const d = Math.hypot(z.pos.x - p.x, z.pos.z - p.z); if (d < radius) done += Math.min(z.hp, dmg * (1 - d / radius * 0.6)); }
    this.took += done;
    const S = this.left.shift(); if (S) this.learn(0, S.x, Math.min(2, done / S.plan));
  }
  grow() { hands(); steady(this.rec.hand, this.kind ? 0.5 : 1); }
  // The player shoots, just before the round does its damage. Shots at the same one within a moment are one action.
  shoots(from, dir, slot, shot) {
    const g = this.g, w = slot.w, yaw = Math.atan2(-dir.x, -dir.z), pitch = Math.asin(dir.y);
    if (shot) for (const h of shot.res) if (h.kind === 'z') this.took += Math.min(h.dmg.dmg, h.z.hp);
    let z = null, near = 1e9, high = 0;
    for (const o of this.targets) {
      const dx = o.pos.x - from.x, dz = o.pos.z - from.z, l = Math.hypot(dx, dz), up = o.pos.y + o.scale * 1.02 - from.y, off = Math.hypot(Math.atan2(-dx, -dz) - yaw, Math.atan2(up, l) - pitch) * l;
      if (o.alive && off < 1.6 + o.scale && off < near) { near = off; z = o; high = from.y + Math.tan(pitch) * l - o.pos.y; }
    }
    if (!z) return;
    const head = w.cls !== 'rocket' && high > z.scale * 1.27, B = this.burst, x = this.kinds(z, Math.hypot(z.pos.x, z.pos.z), w.cls, null, head);
    if (w.cls === 'rocket') { this.left.push({ x, plan: this.blast(z, w.blast, w.dmg).all }); return; }
    const land = shot.res.reduce((s, h) => s + (h.kind === 'z' ? h.dmg.dmg : 0), 0) / w.dmg;
    if (B && B.z === z && B.w === w && g.time - B.t < 0.7) { B.n++; B.land += land; return; }
    this.shot(); this.burst = { z, w, x, t: g.time, n: 1, land };
  }
  count() { return this.rec.rows.reduce((s, r) => s + (r[0] === 0 ? r[2] : 0), 0); }
  shot() { const B = this.burst; if (B) this.learn(0, B.x, B.land / B.n); this.burst = null; }
  look(dt) {
    const D = this.D;
    this.targets = this.g.zombies.filter(z => z.alive && z.state !== 'rise' && !z.decoy);
    if (this.targets.length && !D.shopping) this.workT += dt;
    if (this.workT > 10) this.review();
    if (this.burst && this.g.time - this.burst.t > 0.7) this.shot();
  }

  step(dt) {
    const g = this.g, D = this.D;
    this.eye?.look(dt);
    g.tickGuns(dt);
    this.kick *= Math.exp(-dt * 7);
    const see = g.fogT > 0 && D.flareT <= 0 ? 32 : 130;
    this.targets = g.zombies.filter(z => z.alive && z.state !== 'rise' && !z.ambient && !(z.decoy && D.flareT > 0) && Math.hypot(z.pos.x, z.pos.z) < see);
    if (this.targets.length && !D.shopping) this.workT += dt;
    if (this.workT > 10) this.review();
    this.busy -= dt;
    if (D.shopping) { if (this.busy <= 0) D.shopping = false; }
    else {
      this.items();
      if ((this.shopT -= dt) <= 0) this.shop();
      if (!D.shopping) this.aim(dt);
    }
    g.yaw = this.yaw; g.pitch = this.pitch;
    D.yaw = this.yaw; D.pitch = this.pitch;
    D.flags = (this.act && !D.shopping && g.cls === 'sniper' ? FLAG.scoped : 0) | (g.reloading > 0 ? FLAG.reloading : 0) | (D.shopping ? FLAG.shopping : 0) | (g.fogT > 0 ? FLAG.fog : 0) | (g.roarT > 0 ? FLAG.roar : 0) | (D.moon ? FLAG.moon : 0) | (D.flareT > 0 ? FLAG.flare : 0);
  }

  // ------------------------------------------------- whom to shoot, with what, where, and how carefully
  // how a shot at z is described; a rocket is judged by how much of what its blast should do it really does
  kinds(z, d, gun, care, head) {
    if (gun === 'rocket') return this.L[0].mix('base', 'blast', 'blast:' + reach(d), ...(care ? ['care:' + care] : []));
    return this.L[0].mix('base', 'gun:' + gun, gun + ':' + reach(d), ...(care ? ['care:' + care] : []), ...(head ? ['head', 'head:' + reach(d), ...(care ? ['headcare:' + care] : [])] : []), ...(z.def.lean ? ['fast', gun + ':fast'] : []), ...(z.scale > 1.3 ? ['big', gun + ':big'] : []), ...(head && z.helmet ? ['helmet'] : []));
  }
  // what a blast at z should do: the damage in all, and what it is worth
  blast(z, radius, dmg, worth) {
    let all = 0, gain = 0, n = 0;
    for (const o of this.targets) {
      const d = Math.hypot(o.pos.x - z.pos.x, o.pos.z - z.pos.z);
      if (d >= radius) continue;
      const does = Math.min(o.hp, dmg * (1 - d / radius * 0.6));
      n++; all += does; if (worth) gain += worth.get(o) * does / o.hp;
    }
    return { all: Math.max(1, all), gain, n };
  }
  // Each gun for what it does best: a rocket for a group, also at the wall (the damage to the wall is weighed against what the
  // group would bite off it), a heavy rifle for those in a line, and a bloater in a crowd is a bomb. How well each gun does
  // near and far, on the fast and on the big ones, it learns from its own shots.
  choose() {
    const g = this.g, L = this.L[0], w = L.draw(this.bold), clock = this.L[2], tw = clock.mean, rush = { nearest: 5, soon: 14, any: 40 }[this.way.first], ready = GUNS.filter(c => g.slots[c] && g.slots[c].reloading <= 0 && g.slots[c].ammo > 0);
    if (!ready.length) return null;
    const worth = new Map(this.targets.map(z => [z, HARM[z.type] * (Math.exp(-Math.max(0, (WALL_Z - z.pos.z) / Math.max(0.3, z.speed)) / rush) + 0.12)]));
    const list = this.targets.map(z => ({ z, d: Math.hypot(z.pos.x, z.pos.z), worth: worth.get(z) })).sort((a, b) => b.worth - a.worth).slice(0, 9);
    let best = null;
    for (const t of list) {
      const z = t.z, yaw = Math.atan2(-z.pos.x, -z.pos.z), turn = Math.abs(yaw - this.yaw), fresh = z !== this.held;
      const bomb = z.type === 'bloater' ? this.blast(z, 6, 340, worth).gain - t.worth : 0;
      for (const gun of ready) {
        const slot = g.slots[gun], r = slot.w, rocket = gun === 'rocket', shots = r.cls === 'auto' ? Math.max(1, 0.7 / r.bolt) : 1;
        const when = clock.mix('base', 'gun:' + gun, { fresh: +fresh, turn: Math.round(turn * 4) / 4, swap: g.cls === gun ? 0 : 1, bolt: Math.round(Math.max(0, slot.chamber) * 4) / 4 }), seconds = sum(tw, when) + (r.reload / r.mag) * shots * 0.4;
        let group = 0, cost = 0;
        if (rocket) {
          group = this.blast(z, r.blast, r.dmg, worth).gain;
          cost = r.dmg * 0.12 * Math.max(0, 1 - Math.hypot(Math.max(0, Math.abs(z.pos.x) - WALL_HALF), z.pos.z - WALL_Z) / r.blast) / (6 * hungrier(this.D.t / 60));   // the wall it costs, against six seconds of biting
        } else if (r.pen > 1) {
          let n = r.pen - 1;
          for (const o of this.targets) if (n > 0 && o !== z) { const d = Math.hypot(o.pos.x, o.pos.z); if (d > t.d && d < t.d * 1.1 && Math.abs(Math.atan2(-o.pos.x, -o.pos.z) - yaw) * d < 0.4) { group += worth.get(o) * Math.min(1, r.dmg / o.hp); n--; } }
        }
        for (const care in CARE) for (const head of rocket ? [0] : [0, 1]) {
          const x = this.kinds(z, t.d, gun, care, head), part = Math.max(0.02, sum(w, x));
          let value;
          if (rocket) value = group * Math.min(1.2, part) - cost;
          else {
            const most = head ? z.def.headMult * (r.hs || 1) : 1, down = Math.min(1, part * r.dmg * shots / z.hp, shots * part / most);   // a head shot that misses does nothing, however hard it would have hit
            value = (t.worth + bomb) * down + group * Math.min(1, part);
          }
          const v = value / Math.max(0.12, seconds + tw[clock.at['care:' + care]]);
          if (!best || v > best.v) best = { v, z, gun, care, head, x, when, fresh };
        }
      }
    }
    if (best) best.when = [...best.when, ...clock.mix('care:' + best.care)];
    return best;
  }
  aim(dt) {
    const g = this.g, D = this.D;
    let A = this.act;
    if (A && !(A.crate ? D.boxes.includes(A.crate) : A.z.alive && this.targets.includes(A.z))) { if (A.fired) this.done(A); A = this.act = null; }
    if (!A) {
      if (this.busy > 0) return this.settle(dt);
      const free = this.targets.filter(z => (WALL_Z - z.pos.z) / Math.max(0.3, z.speed) < 4).length < 2;   // one zombie at the wall can wait, a crate cannot
      const C = free && D.boxes.length ? D.boxes.reduce((a, b) => this.turn(a) + a.hp / a.max <= this.turn(b) + b.hp / b.max ? a : b) : null;   // one it has hit already, or the nearest to where it looks
      const ready = c => g.slots[c]?.ammo > 0 && g.slots[c].reloading <= 0, gun = ['auto', 'pistol', 'sniper'].find(ready);   // the fastest one that is loaded
      if (C && gun) { A = { crate: C, gun, care: gun === 'sniper' ? 'steady' : 'quick', fresh: this.box !== C }; this.box = C; }
      else A = this.targets.length ? this.choose() : null;
      if (!A) {
        for (const c of GUNS) { const s = g.slots[c]; if (s && s.ammo < s.w.mag * 0.6) g.startReload(s); }
        return this.settle(dt);
      }
      this.act = A; A.fired = 0; A.landed = 0; A.from = g.time;
      if (g.cls !== A.gun) g.switchWeapon(A.gun);
      if (A.fresh === false) { A.t = 0.05; return; }   // still on the same one
      this.held = A.z; A.t = rand(0.28, 0.52) * this.skill.quick;   // the time it takes to see and to decide
      const q = this.point(A), jx = Math.atan2(-q.x, -q.z) - this.yaw, jy = Math.asin((q.y - EYE.y) / Math.hypot(q.x, q.y - EYE.y, q.z)) - this.pitch;
      const far = (1 + HAND.over) * (1 - this.hand.swing) * (1 + gauss() * 0.12) - 1, S = this.rec.hand.swing;
      if (Math.hypot(jx, jy) > 0.05) { S[0]++; S[1] = +(S[1] + far).toFixed(3); }
      this.off = [jx * far + gauss() * 0.014, jy * far + gauss() * 0.01];
      return;
    }
    if (A.t > 0) { A.t -= dt; return; }
    const q = this.point(A), dx = q.x - EYE.x, dy = q.y - EYE.y, dz = q.z - EYE.z, l = Math.hypot(dx, dy, dz), yaw = Math.atan2(-dx, -dz), pitch = Math.asin(dy / l);
    // the hand closes in on the point, and never holds quite still
    const still = this.skill.still * (g.cls === 'sniper' ? 0.0026 : g.cls === 'rocket' ? 0.006 : 0.005), k = Math.exp(-dt / 0.2), s = still * Math.sqrt(1 - k * k);
    this.off = this.off.map(o => o * k + gauss() * s);
    const step = 1 - Math.exp(-dt * 11);
    this.yaw += (yaw + this.off[0] - this.yaw) * step; this.pitch += (pitch + this.off[1] - this.pitch) * step;
    const close = Math.hypot(this.yaw - yaw, this.pitch - pitch) < 0.02 + 1 / l;
    A.on = close ? (A.on || 0) + dt : 0;
    if (A.on < CARE[A.care] && !A.fired) return;
    const r = g.cur.w;
    for (let i = 0; i < 4 && this.act === A; i++) if (!this.shoot(A)) break;
    if (this.act !== A) return;
    if (A.fired && (r.cls !== 'auto' || A.fired * r.bolt > 0.7 || g.cur.ammo <= 0)) this.done(A);
    else if (!A.fired && g.cur.ammo <= 0) this.act = null;
  }
  turn(o) { return Math.abs(Math.atan2(-o.x, -o.z) - this.yaw); }
  point(A) {
    if (A.crate) return V.set(A.crate.x, A.crate.y + 0.65, A.crate.z);
    return A.head ? A.z.headWorld() : V.set(A.z.pos.x, A.z.pos.y + A.z.scale * 1.02, A.z.pos.z);
  }
  settle(dt) {   // nothing to shoot: look where they usually come from
    const x = this.lanes.length ? this.lanes[Math.floor(this.g.time / 3) % this.lanes.length] : 0, k = 1 - Math.exp(-dt * 1.6);
    this.yaw += (Math.atan2(-x, 44) - this.yaw) * k; this.pitch += (-0.19 - this.pitch) * k;
  }
  shoot(A) {
    const g = this.g, slot = g.cur, r = slot.w;
    if (g.switchT > 0 || slot.reloading > 0 || slot.chamber > 0) return false;
    if (slot.ammo <= 0) { g.startReload(slot); return false; }
    slot.ammo--; slot.chamber += r.bolt; g.stats.shots++; A.fired++;
    const sp = g.spread * 0.5, a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * sp, pitch = this.pitch + this.kick * (1 - this.hand.pull) + Math.sin(a) * d, yaw = this.yaw + Math.cos(a) * d;
    g.spread = Math.min(r.spreadMax || 0, g.spread + (r.heat || 0));
    if (this.kick > 0.003) { const P = this.rec.hand.pull; P[0]++; P[1] = +(P[1] + 1 - this.hand.pull + gauss() * 0.2).toFixed(3); }
    this.kick += { sniper: 0.028, auto: 0.011, pistol: 0.03, rocket: 0.05 }[r.cls] * r.recoil;
    if (slot.ammo === 0) g.later(r.bolt * 0.6, () => { if (g.duel === this.D) g.startReload(slot); }, true);
    const c = Math.cos(pitch), dir = new THREE.Vector3(-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c), from = new THREE.Vector3(EYE.x, EYE.y, EYE.z);
    if (r.cls === 'rocket') {
      g.duelShot(from.clone().addScaledVector(dir, 20));
      g.scene.updateMatrixWorld(); g.ray.set(from, dir); g.ray.far = 420;
      const hit = g.castRay()[0];
      g.spawnRocket(from.clone().addScaledVector(dir, 0.6), hit ? hit.point.clone() : from.clone().addScaledVector(dir, 420), r, !!hit);
      if (A.x) this.left.push({ x: A.x, plan: this.blast(A.z, r.blast, r.dmg).all });
      return true;
    }
    const shot = g.traceShot(from, dir);
    for (const h of shot.res) if (h.kind === 'z') { A.landed += h.dmg.dmg; this.took += Math.min(h.dmg.dmg, h.z.hp); }
    g.applyShot(shot, true);
    return true;
  }
  done(A) {
    const r = this.g.cur.w;
    if (A.x && r.cls !== 'rocket') this.learn(0, A.x, A.landed / A.fired / r.dmg);
    if (A.when) this.learn(2, A.when, Math.min(4, this.g.time - A.from));
    this.act = null; this.busy = 0;
  }

  // ------------------------------------------------- how much harder it hits since the last look
  review() {
    const D = this.D, lv = D.lv.sniper, min = D.t / 60, n = this.targets.length, L = this.L[1];
    const x = L.mix('base', { late: D.t / 300, dmg: lv.dmg, speed: lv.speed, mag: lv.mag }, ...(lv.rifle ? ['rifle:' + lv.rifle] : []), ...(lv.auto ? ['auto:' + lv.auto] : []), ...(lv.rocket ? ['rocket:' + lv.rocket] : []), ...(n < 4 ? ['thin'] : n > 18 ? ['thick'] : []), ...(this.g.fogT > 0 ? ['fog'] : []));
    this.learn(1, x, Math.sqrt(this.took / this.workT / (45 * (1 + 0.25 * min + 0.12 * min * min))));
    this.took = 0; this.workT = 0;
  }
  shop() {
    const g = this.g, D = this.D, lv = D.lv.sniper, L = this.L[1], w = L.draw(this.bold), W = k => w[L.at[k]] ?? 0, wall = g.wallHp / g.wallMax;
    this.shopT = rand(4, 7);
    const low = { late: 0.35, half: 0.55, early: 0.78 }[this.way.repair];
    let got = 0;
    for (let i = 0; i < 8; i++) {
      const price = k => duelPrice('sniper', k, lv) ?? 1e9, gain = { dmg: W('dmg'), speed: W('speed'), mag: W('mag'), rifle: W('rifle:' + (lv.rifle + 1)) - (lv.rifle ? W('rifle:' + lv.rifle) : 0), auto: W('auto:' + (lv.auto + 1)) - (lv.auto ? W('auto:' + lv.auto) : 0), rocket: W('rocket:' + (lv.rocket + 1)) - (lv.rocket ? W('rocket:' + lv.rocket) : 0) };
      let key;
      if (wall < low && g.wallHp / g.wallMax < low + 0.2) key = g.wallMax * 0.35 / price('repair') > DUEL.wallStep / price('wall') ? 'repair' : 'wall';
      else { key = Object.keys(gain).reduce((a, b) => gain[a] / price(a) >= gain[b] / price(b) ? a : b); if (gain[key] <= 0) key = 'wall'; }
      if (D.cash < price(key)) {
        if (key !== 'repair' && key !== 'wall' && price(key) > D.cash + 45 * DUEL.cashRate * (1 + D.t / 60)) { const small = ['dmg', 'speed', 'mag'].filter(k => price(k) <= D.cash * 0.6 && gain[k] > 0); if (small.length) { key = pick(small); if (g.duelBuy(key, 'sniper')) { got++; continue; } } }
        break;
      }
      if (!g.duelBuy(key, 'sniper')) break;
      got++;
    }
    if (!D.bag.flare && this.fogged && D.cash > 200 && g.duelBuy('flare', 'sniper')) got++;
    if (!D.bag.strike && D.t > 150 && D.cash > price2(lv) * 2 && g.duelBuy('strike', 'sniper')) got++;
    if (got) { D.shopping = true; this.busy = 1.1 + 0.35 * got; this.act = null; }
  }
  items() {
    const g = this.g, D = this.D;
    if (g.fogT > 0) { if (!this.fogged) this.fogged = D.t; if (D.bag.flare && D.flareT <= 0 && g.fogT > 4 && g.aliveCount() > 3 && Math.random() < 0.02) g.duelItem('flare', 'sniper'); }
    if (D.bag.strike && this.targets.filter(z => z.pos.z > -40).length >= { small: 9, crowd: 18 }[this.way.strike]) g.duelItem('strike', 'sniper');
  }
  close() {
    if (this.workT > 4) this.review();
    if (this.kind === 'seen') { this.shot(); return; }
    this.rec.hits = Math.round(100 * this.g.stats.hits / Math.max(1, this.g.stats.shots));
  }
  taught() {
    const out = [], rec = this.rec, old = rec ? this.hand : hands(), now = hands(), past = matches('sniper').filter(m => m.hits && m !== rec).slice(-1)[0], off = h => Math.round(100 * Math.abs((1 + HAND.over) * (1 - h.swing) - 1));
    if (off(now) < off(old) - 1) out.push({ kind: 'hand', size: (off(old) - off(now)) * 0.03, text: `A steadier hand: it swung ${off(old)}% too far, next time ${off(now)}%.` });
    if (past && rec?.hits > past.hits + 2) out.push({ kind: 'hits', size: 0.2, text: `It hit ${rec.hits}% of its shots, up from ${past.hits}%.` });
    const NAME = { sniper: 'rifle', auto: 'machine gun', pistol: 'pistol', rocket: 'launcher' };
    for (const f of ['near', 'mid', 'far']) { const l = this.L[0], v = g => l.know('gun:' + g) + l.know(g + ':' + f), b = this.before[0], w = g => b[l.at['gun:' + g]] + b[l.at[g + ':' + f]], best = ['sniper', 'auto', 'pistol'].reduce((a, c) => v(a) >= v(c) ? a : c); if (v(best) > 0.05 + ['sniper', 'auto', 'pistol'].reduce((s, g) => s + v(g), 0) / 3) out.push({ kind: 'gun', sure: 1.01, size: (v(best) - w(best)) * 0.4, text: `The ${NAME[best]} hits best ${{ near: 'close to the wall', mid: 'halfway out', far: 'far out' }[f]}.` }); }
    const h = this.leader(0, tag('head', FAR)), c = this.leader(0, tag('care', Object.keys(CARE)));
    out.push({ kind: 'head', sure: h.sure, size: h.fresh * 0.4, text: `Head shots pay off most ${{ near: 'close to the wall', mid: 'halfway out', far: 'far out', edge: 'at the far edge' }[h.name]}.` });
    out.push({ kind: 'care', sure: c.sure, size: c.fresh * 0.4, text: { quick: 'Quick shots beat careful ones against your horde.', steady: 'A short pause before each shot pays off.', careful: 'Taking time to aim pays off.' }[c.name] });
    const lean = x => x.reduce((s, v) => s + Math.sign(Math.abs(v) > 8 ? v : 0), 0) / Math.max(1, x.length), older = matches('sniper').filter(m => m !== rec).slice(-8).flatMap(m => m.lanes || []), x = rec ? rec.lanes : older, side = lean(x), was = rec ? lean(older) : 0;
    if (x.length > 8 && Math.abs(side) > 0.3 && !(Math.abs(was) > 0.3 && was * side > 0)) out.push({ kind: 'lane', sure: Math.abs(side) * 5, size: 0.15 + Math.abs(side) * 0.2, text: `You send most zombies from the ${side < 0 ? 'left' : 'right'}. It will watch that side.` });
    return out;
  }
}
const price2 = lv => duelPrice('sniper', 'strike', lv);

// What a bot on this phone does with the messages meant for the other phone: the horde's screen needs shots and news.
export function botLink(game, side) {
  return { ready: true, quiet: 0, close() {}, wake() {}, blast() {}, send(m) { if (side === 'sniper' && m.e) for (const e of m.e) if (e.s || e.say) game.duelSee(e); } };
}
export const makeBot = (side, kind) => side === 'sniper' ? new SniperBot(kind) : new HordeBot(kind);
