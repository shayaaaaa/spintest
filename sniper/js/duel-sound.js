// The sound of a PvP match: what comes over the field and from which side, drums that rise with the danger, and a cue for
// everything the other player does. Each phone makes its own; nothing about sound is sent between them.
import { TRICKS, FLAG } from './duel.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const CALL = { walker: 1, runner: 1, soldier: 1, bloater: 1, brute: 1, boss: 1 };
const STEPS = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];   // kills in a row climb this scale

export class DuelSound {
  constructor(g) {
    this.g = g; this.a = g.audio; this.danger = 0; this.beat = 0; this.next = 0; this.wall = 1; this.row = 0; this.rowT = -9; this.held = false;
    this.ready = {}; this.flags = 0; this.boxes = new Map(); this.flew = -99; this.alarmAt = 0; this.stompT = 0; this.windT = 0; this.boughtT = 0;
  }
  get host() { return this.g.duel.role === 'sniper'; }
  // where on the field: left or right, and how near
  pan(x, z) { return this.host ? this.g.panOf({ x, z }) * 0.85 : clamp((x - this.g.rig.x) / 34, -0.85, 0.85); }
  at(x, z, vol = 1) {
    const d = this.host ? Math.hypot(x, z) : 45, k = clamp(1 - d / 130, 0.3, 1);
    return { pan: this.pan(x, z), gain: vol * k, lp: 1600 + 9000 * k * k, echo: 0.12 + 0.35 * (1 - k) };
  }

  // Everything that goes on by itself (drums, the moon, a burning flare) hangs on one tap, so a pause can shut it.
  tap() {
    const a = this.a;
    if (!a.ctx) return null;
    if (!this.out) { this.out = a.ctx.createGain(); this.out.gain.value = this.held ? 0 : 1; this.out.connect(a.master); }
    return this.out;
  }
  hold(on) { this.held = on; if (this.out) this.out.gain.setTargetAtTime(on ? 0 : 1, this.a.ctx.currentTime, 0.04); if (on) this.a.quietHands(); }
  stop() {
    this.over = true; this.a.quietHands(); this.moonStop(); this.fizz?.stop(0.1); this.fizz = null;
    const out = this.out; this.out = null;
    if (out) { out.gain.setTargetAtTime(0, this.a.ctx.currentTime, 0.08); setTimeout(() => out.disconnect(), 600); }
  }

  // ---------------------------------------------------------- every frame of the match
  frame(dt) {
    const g = this.g, a = this.a, D = g.duel, out = a.ok && this.tap();
    if (!out || this.over) return;
    if (this.held) this.hold(false);
    const done = !!g.ending || g.state === 'over' || D.t < 0;
    // how bad it looks for the wall
    let n = 0, near = 0, biting = 0, boss = null;
    for (const z of g.zombies) { if (!z.alive || z.decoy && !this.host) continue; n++; const d = -z.pos.z; if (z.state === 'attack') biting++; else if (d < 26) near++; if (z.type === 'boss') boss = z; }
    const wall = g.wallHp / g.wallMax, want = done ? 0 : clamp(0.3 * Math.min(1, n / 35) + 0.3 * Math.min(1, near / 8) + 0.35 * Math.min(1, biting / 5) + (boss ? 0.15 : 0) + (wall < 0.35 ? 0.35 * (1 - wall / 0.35) : 0) + (n && D.moon ? 0.12 : 0), 0, 1);
    this.danger += (want - this.danger) * (1 - Math.exp(-dt * (want > this.danger ? 1.1 : 0.45)));
    if (!done) this.drums(wall);
    this.wallMoved(wall, done);
    if (g.duelAlarm()) this.alarm(); else this.alarmAt = 0;
    if (boss && !done && (this.stompT -= dt) <= 0 && boss.state === 'walk') { this.stompT = 0.72; a.play('land', { ...this.at(boss.pos.x, boss.pos.z, 0.6), rate: 0.62, vary: 0.1 }); }
    // supplies
    let fly = null;
    for (const C of D.boxes) { const y = this.boxes.get(C.id); if (y === undefined) fly ??= C; else if (y > 0 && C.y <= 0) a.play('land', { ...this.at(C.x, C.z, 1.1) }); this.boxes.set(C.id, C.y); }
    if (fly && D.t - this.flew > 20) { this.flew = D.t; this.plane(fly); }   // one plane, however many it drops
    else if (!D.boxes.length && this.boxes.size) this.boxes.clear();
    // things that burn or blow for a while
    if (D.flareT > 0 && !done) this.fizz ??= a.play('fizz', { loop: true, out, gain: this.host ? 0.7 : 0.4, vary: 0 }); else if (this.fizz) { this.fizz.stop(0.5); this.fizz = null; }
    if (g.fogT > 0 && !done) { if ((this.windT -= dt) <= 0) { this.windT = 2.3; a.play('wind', { out, gain: this.host ? 0.9 : 0.5, vary: 0.2, pan: Math.random() - 0.5 }); } } else this.windT = 0;
    if (D.moon && !done) this.moonStart(); else this.moonStop();
    if (!this.host && !done) this.rival();
  }

  // Eighth notes, set a little ahead of time so they never stumble. Nothing to fear: no drums.
  drums(wall) {
    const a = this.a, t = a.now, k = this.danger, eighth = 30 / (78 + 62 * k);
    if (this.next < t - 0.3) this.next = t + 0.05;
    while (this.next < t + 0.14) {
      const i = this.beat++ % 8, o = { out: this.out, delay: Math.max(0, this.next - t), vary: 0.02 }, v = 0.3 + 0.75 * k;
      this.next += eighth;
      if (k > 0.13) {
        if (i === 0) a.play('drum', { ...o, gain: v });
        else if (i === 4 || (i === 3 && k > 0.35)) a.play('drum', { ...o, gain: v * 0.75, rate: 1.08 });
        else if (i === 6 && k > 0.35) a.play('tom', { ...o, gain: v * 0.55 });
        else if (k > 0.6) a.play('tom', { ...o, gain: v * (i % 2 ? 0.35 : 0.5), rate: 1.15 });
        if (k > 0.8 && i % 2) a.play('tom', { ...o, delay: o.delay + eighth / 2, gain: v * 0.35, rate: 1.3 });
      }
      if (this.host && wall < 0.25 && (i === 0 || i === 4)) a.play('heart', { ...o, gain: 0.8 + 0.5 * (1 - wall * 4), rate: 1.05 });
    }
  }

  // Two tones a second, high and low, in step with the red flash; louder for the first few so it is noticed, then it stays in the back.
  alarm() {
    const ctx = this.a.ctx, t = ctx.currentTime;
    if (!this.alarmAt) { this.alarmAt = t + 0.02; this.alarmN = 0; }
    if (this.alarmAt > t + 0.1) return;
    const at = Math.max(t, this.alarmAt), o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain(), v = this.alarmN++ < 5 ? 0.2 : 0.11;
    this.alarmAt = at + 1;
    o.type = 'square'; o.frequency.setValueAtTime(740, at); o.frequency.setValueAtTime(555, at + 0.28); f.type = 'lowpass'; f.frequency.value = 2100;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + 0.02); g.gain.setValueAtTime(v, at + 0.5); g.gain.linearRampToValueAtTime(0, at + 0.58);
    o.connect(f).connect(g).connect(this.out); o.start(at); o.stop(at + 0.6);
  }

  wallMoved(wall, done) {
    const a = this.a, was = this.wall; this.wall = wall;
    if (done || wall >= was) return;
    for (const mark of [0.1, 0.25, 0.5, 0.75]) {
      if (!(was > mark && wall <= mark)) continue;
      a.play('split', { gain: mark < 0.5 ? 1.2 : 0.9, echo: 0.2 });
      if (this.host && mark <= 0.25) for (let i = 0; i < 4; i++) a.play('bell', { delay: 0.35 + i * 0.32, gain: 0.8, vary: 0, out: this.out });
      if (!this.host && mark <= 0.5) a.play('pack', { delay: 0.25, gain: mark < 0.2 ? 1 : 0.75, echo: 0.3 });
      break;
    }
  }

  moonStart() {
    if (this.pad) return;
    const ctx = this.a.ctx, t = ctx.currentTime, g = ctx.createGain(), f = ctx.createBiquadFilter(), sway = ctx.createOscillator(), depth = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.055, t + 3);
    f.type = 'lowpass'; f.frequency.value = 720; sway.frequency.value = 0.23; depth.gain.value = 260; sway.connect(depth).connect(f.frequency);
    const all = [146.8, 147.7, 207.7, 220.4, 293].map(hz => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz; o.connect(f); o.start(); return o; });   // an uneasy chord
    sway.start(); f.connect(g).connect(this.out);
    this.pad = { g, all: [...all, sway] };
  }
  moonStop() { const P = this.pad; if (!P) return; this.pad = null; const t = this.a.ctx.currentTime; P.g.gain.cancelScheduledValues(t); P.g.gain.setTargetAtTime(0, t, 0.5); for (const o of P.all) o.stop(t + 3); }

  plane(C) {
    const h = this.a.play('plane', { out: this.tap(), gain: 0.9, vary: 0.04, echo: 0.1 }), ctx = this.a.ctx;
    if (h && ctx.createStereoPanner) { const p = ctx.createStereoPanner(), t = ctx.currentTime, s = C.x > 0 ? 1 : -1; h.g.disconnect(); h.g.connect(p).connect(this.out); p.pan.setValueAtTime(-0.9 * s, t); p.pan.linearRampToValueAtTime(0.9 * s, t + 4.4); }
  }

  // On the horde's phone: the sniper is reloading or shopping, so now is the time; and which of my tricks are ready again.
  rival() {
    const a = this.a, D = this.g.duel, f = D.flags, up = b => (f & b) && !(this.flags & b), down = b => !(f & b) && (this.flags & b), far = { lp: 3800, gain: 1.1, echo: 0.4 };
    if (up(FLAG.reloading) && a.soon('rival', 1.5)) { a.play('magout', far); a.play('magin', { ...far, delay: 0.35 }); }
    if (down(FLAG.reloading) && a.soon('rival2', 1.5)) a.play('rack', { ...far, gain: 0.8 });
    if (up(FLAG.shopping) && a.soon('rival3', 3)) a.play('coins', { ...far, gain: 1.4 });
    this.flags = f;
    for (const T of [...TRICKS.map(t => [t.key, D.wait[t.key], t.key !== 'roar' || D.lv.horde.roar]), ['boss', D.cardCD.boss || 0, D.lv.horde.breed > 3]]) {
      const [key, wait, mine] = T;
      if (wait > 0.5) this.ready[key] = true; else if (this.ready[key] && wait <= 0) { this.ready[key] = false; if (mine) { a.play('tom', { gain: 0.6, rate: 1.4 }); a.play('tom', { gain: 0.8, rate: 1.75, delay: 0.09 }); } }
    }
  }

  // ---------------------------------------------------------- what happens in the match
  count(n) { this.a.play('drum', { gain: 1, rate: 0.95 + 0.1 * (3 - n), vary: 0, echo: 0.2 }); this.a.click(0, 1500, 0.2); }
  go() { this.a.play('hit', { echo: 0.3 }); this.a.play(this.host ? 'siren' : 'horn', { gain: this.host ? 0.75 : 1.1, delay: 0.08, echo: 0.3, vary: 0 }); }
  // Zombies climb out of the ground. Fakes sound just like the real ones: that is the point of them.
  arrive(key, x, z, n) {
    const a = this.a;
    if (!CALL[key]) return;
    const o = this.at(x, z, 1.8);   // which side they come from must be plain, even under gunfire
    if (a.soon('dig', 0.12)) a.play('dig', { ...o, gain: o.gain * 0.7, vary: 0.2 });
    if (key === 'boss') { a.play('boss', { ...o, gain: 1.05, lp: 9000, echo: 0.5, delay: 0.1 }); a.play('gong', { gain: 0.6 }); return; }
    if (a.soon('call', n > 4 ? 0.25 : 0.4)) { a.play(key, { ...o, delay: 0.08 }); if (n > 4) a.play('pack', { ...o, gain: o.gain * 0.6, delay: 0.2, vary: 0.2 }); }
  }
  groan(z) { const o = this.at(z.pos.x, z.pos.z, 0.75); if (this.a.soon('groan', 1.1)) this.a.play(z.type, o); }
  died(z, mine) {
    const a = this.a, o = this.at(z.pos.x, z.pos.z, mine ? 0.9 : 0.75), p = { walker: 1, runner: 1.35, soldier: 0.9, bloater: 0.7, brute: 0.65, boss: 0.5 }[z.type] || 1;
    if (z.decoy) { a.play('poof', { ...o, gain: 1 }); return; }
    if (z.type === 'boss') a.play('boss', { ...o, gain: 0.9, rate: 0.8 });
    else if (a.soon('die', 0.09)) a.play('die', { ...o, rate: p, vary: 0.16 });
  }
  // one coin for each kill; kills in a row climb the scale
  kill(head) {
    const a = this.a, t = this.g.time;
    this.row = t - this.rowT < 2.6 ? this.row + 1 : 0; this.rowT = t;
    if (!a.soon('coin', 0.05)) return;
    const step = STEPS[Math.min(this.row, STEPS.length - 1)];
    a.play('coin', { rate: 0.75 * 2 ** (step / 12), vary: 0, gain: head ? 1.5 : 1, delay: 0.05 });
    if (head) a.play('coin', { rate: 0.75 * 2 ** ((step + 7) / 12), vary: 0, gain: 1.1, delay: 0.12 });
  }
  bite() { if (this.a.soon('munch', 0.55)) this.a.play('munch', { gain: 0.45, vary: 0.25, pan: Math.random() * 0.6 - 0.3 }); }
  loot(side, x, z) {
    const a = this.a, o = this.at(x, z), mine = (side === 'sniper') === this.host;
    a.play('smash', { ...o, gain: 1, lp: 9000 });
    if (side === 'horde') a.play('munch', { ...o, gain: 1.2, delay: 0.2 });
    if (mine) a.play(this.host ? 'coins' : 'pack', { delay: 0.3, gain: this.host ? 1.5 : 0.7 }); else a.play('drum', { delay: 0.25, rate: 0.7, gain: 0.9 });
  }
  moon(on) { const a = this.a; if (on) { a.play('gong', { echo: 0.4 }); const out = this.tap(); a.play('howl', { delay: 0.5, echo: 0.5, pan: -0.3, out }); a.play('howl', { delay: 2.1, gain: 0.55, rate: 1.18, echo: 0.7, pan: 0.5, lp: 2500, out }); } else a.play('gong', { gain: 0.5, rate: 1.3 }); }
  trick(key) {
    const a = this.a;
    if (key === 'roar') { a.play('pack', { gain: 1.1, echo: 0.5 }); a.play('boss', { gain: 0.6, rate: 1.25, delay: 0.1 }); a.play('steps', { gain: 1.3, delay: 0.7 }); }
    else if (key === 'decoy') a.play('laugh', { gain: 1, echo: 0.5 });   // only the one who sent them hears this
    else a.play('wind', { gain: 1.1, rate: 1.2, vary: 0 });
  }
  flare() { this.a.play('flare', { gain: this.host ? 1 : 0.7, echo: 0.4 }); }
  mortar() { this.a.play('mortar', { gain: this.host ? 1 : 0.8, echo: 0.5 }); if (!this.host) this.a.whistle(); }
  bought(key) {
    const a = this.a, p = (n, o) => a.play(n, o);
    if (this.host) {
      p('cash', { gain: 0.9, vary: 0 });
      if (key === 'rifle' || key === 'auto' || key === 'rocket') p(key === 'rocket' ? 'tube' : 'rack', { delay: 0.18, rate: key === 'rifle' ? 0.9 : 1, gain: 1.2 });
      else if (key === 'repair' || key === 'wall') for (let i = 0; i < 4; i++) p('hammer', { delay: 0.12 + i * 0.17, gain: 0.9, pan: i % 2 ? 0.25 : -0.25 });
      else if (key === 'flare' || key === 'strike') p('latch', { delay: 0.15 }); else p(key === 'mag' ? 'magin' : 'slide', { delay: 0.12 });
      return;
    }
    const lv = this.g.duel.lv.horde;
    if (key === 'breed') { p(['soldier', 'bloater', 'brute', 'boss'][lv.breed - 1], { gain: 1.2, echo: 0.3 }); p('hit', { gain: 0.6 }); }   // meet the new one
    else if (key === 'hunger') p('munch', { gain: 1.3 }); else if (key === 'claws') p('claws', { gain: 1.2 }); else if (key === 'legs') p('steps', { gain: 1.4, rate: 1.2 });
    else if (key === 'fog') p('wind', { gain: 0.9, rate: 1.5 }); else if (key === 'decoy') p('laugh', { gain: 0.7, rate: 1.2 }); else if (key === 'roar') p('brute', { gain: 1.2, echo: 0.4 });
    p('squish', { gain: key === 'hp' ? 1.5 : 0.8 });
  }
  // On the sniper's phone: something new growls far away when the horde has bought a new breed.
  omen(breed) { const key = ['soldier', 'bloater', 'brute', 'boss'][breed - 1]; if (key) this.a.play(key, { gain: 0.6, lp: 1500, echo: 0.9, rate: 0.9, pan: Math.random() - 0.5 }); }
  deny() { const a = this.a; if (a.ok) { a._tone(190, 0.1, { gain: 0.14, type: 'square', lp: 900 }); a._tone(150, 0.14, { gain: 0.14, type: 'square', lp: 900, delay: 0.1 }); } }
  shot(e, x, z) { this.a.gunFar(e.w, e.c, this.pan(x * 0.3, z), 1); }
  fallen() {
    const a = this.a;
    a.play('fall', { gain: 1.1, echo: 0.35 });
    if (this.host) { a.play('pack', { delay: 0.9, gain: 0.8, echo: 0.4 }); setTimeout(() => this.over || a.lose(), 1300); }
    else { a.play('pack', { delay: 0.5, gain: 1.1, echo: 0.4 }); a.play('horn', { delay: 1.1, gain: 1.1, echo: 0.4, vary: 0 }); }
  }
  result(won, best) { const a = this.a; if (won) { a.play('cheer', { gain: 1 }); a.win(); } else if (won === false) a.lose(); else if (best) a.chime(); }
}
