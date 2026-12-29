// Sound. Guns, blasts, the infected and the PvP match are recordings (sounds/sounds.bin, made by sounds/build.py); the rest
// is synthesized with the Web Audio API. Until the recordings are in, guns fall back to synthesized shots.

// ---------------------------------------------------------------- the recordings: 4 bits a sample (IMA ADPCM)
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];
export function unpackSound(bytes, at, n, i, out) {
  let p = 0;
  for (let k = 0; k < n; k++) {
    const c = k & 1 ? bytes[at + (k >> 1)] >> 4 : bytes[at + (k >> 1)] & 15, s = STEP[i];
    let q = s >> 3; if (c & 4) q += s; if (c & 2) q += s >> 1; if (c & 1) q += s >> 2;
    p = c & 8 ? Math.max(-32768, p - q) : Math.min(32767, p + q);
    i += MOVE[c & 7]; if (i < 0) i = 0; else if (i > 88) i = 88;
    out[k] = p / 32768;
  }
  return out;
}

// How each gun is loaded: [when (part of the reload), sound, speed, loudness].
const BOX = (r, end = 'rack') => [[0.04, 'magout', r], [0.48, 'magin', r], [0.84, end, r]];
const BOLT = r => [[0.02, 'boltup', r], [0.09, 'boltback', r], [0.26, 'magout', r], [0.6, 'magin', r], [0.83, 'boltfwd', r], [0.92, 'boltdown', r]];
const LOAD = {
  ranger: [[0.02, 'boltup', 1.05], [0.09, 'boltback', 1.05], ...[0.24, 0.35, 0.46, 0.57, 0.68].map((t, i) => [t, 'round', 0.94 + 0.03 * i]), [0.82, 'boltfwd', 1.05], [0.91, 'boltdown', 1.05]],
  vulture: BOLT(1.1), longbow: BOLT(0.92), thunder: BOLT(0.74), hornet: BOX(1.05), phantom: BOX(0.95, 'slide'),
  viper: BOX(1.15), ironclad: BOX(0.86), wasp: BOX(1.5, 'slide'), service: BOX(1.3, 'slide'),
  grinder: [[0.03, 'magout', 0.75], [0.14, 'cover', 0.95], [0.27, 'belt', 1], [0.42, 'belt', 0.9], [0.66, 'cover', 0.8], [0.85, 'rack', 0.82]],
  bulldog: [[0.03, 'cylinder', 1], [0.17, 'casing', 0.8, 2], [0.21, 'casing', 0.9, 2], [0.26, 'casing', 0.75, 2], [0.5, 'round', 0.8], [0.56, 'magin', 1.35, 0.6], [0.8, 'cylinder', 1.2], [0.92, 'latch', 0.8]],
  thumper: [[0.3, 'tube', 0.95], [0.86, 'latch', 0.7]], hydra: [[0.12, 'tube', 1.12], [0.4, 'tube', 1.18], [0.68, 'tube', 1.24], [0.93, 'latch', 0.8]],
};
const DRAW = { sniper: ['boltup', 1], auto: ['rack', 1.15], pistol: ['slide', 1.2], rocket: ['cover', 0.8] };
const PLAIN = { sniper: 'ranger', auto: 'viper', pistol: 'service', rocket: 'thumper' };
const ECHO = { thunder: 0.75, longbow: 0.65, bulldog: 0.5, phantom: 0.22, wasp: 0.2, viper: 0.26, service: 0.3, grinder: 0.28, ironclad: 0.32 };   // how much of a gun comes back from the hills

export class Sound {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.lastGroan = 0;
    this.pack = null; this.takes = {}; this.voices = []; this.hands = []; this.place = 0; this.last = {};
    // fetched right away, so that the first shot already has its sound
    if (typeof fetch === 'function') fetch('./sounds/sounds.bin').then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status)).then(b => {
      const n = new DataView(b).getUint32(0, true), list = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n)));
      this.pack = { list, bytes: new Uint8Array(b, 4 + n) }; this.warm();
    }).catch(() => { /* synthesized guns only */ });
  }

  // Unpacks the recordings a few at a time, so the game never stops for it.
  warm() {
    if (!this.ctx || !this.pack || this.warming) return;
    this.warming = true;
    const names = Object.keys(this.pack.list), next = () => { const t = performance.now(); while (names.length && performance.now() - t < 4) this.take(names.shift()); if (names.length) setTimeout(next, 40); };
    next();
  }
  take(name) {
    let T = this.takes[name];
    if (T || !this.ctx || !this.pack || !this.pack.list[name]) return T;
    const [hz, gain, rows] = this.pack.list[name];
    T = this.takes[name] = { gain, turn: 0, bufs: rows.map(([at, n, i]) => { const b = this.ctx.createBuffer(1, n, hz); unpackSound(this.pack.bytes, at, n, i, b.getChannelData(0)); return b; }) };
    return T;
  }

  // Plays a recording, never the same take twice in a row. o: gain, pan, rate, delay, echo (0-1), lp (Hz), out (bus), vary, loop
  play(name, o = {}) {
    if (!this.ok) return null;
    const T = this.take(name);
    if (!T) return null;
    const ctx = this.ctx, t = this.now + (o.delay || 0), src = ctx.createBufferSource(), g = ctx.createGain();
    T.turn = (T.turn + 1 + (T.bufs.length > 2 ? Math.floor(Math.random() * (T.bufs.length - 1)) : 0)) % T.bufs.length;
    src.buffer = T.bufs[T.turn];
    src.playbackRate.value = (o.rate || 1) * (1 + (Math.random() - 0.5) * (o.vary ?? 0.06));
    g.gain.value = T.gain * (o.gain ?? 1);
    let node = src;
    if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; f.Q.value = 0.5; node = node.connect(f); }
    node = node.connect(g);
    if (o.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); node = node.connect(p); }
    node.connect(o.out || this.master);
    if (o.echo && this.hall) { const e = ctx.createGain(); e.gain.value = o.echo; node.connect(e).connect(this.hall); }
    if (o.loop) src.loop = true;
    src.start(t);
    return { src, g, stop: (fade = 0.03) => { try { const n = Math.max(ctx.currentTime, 0); g.gain.setTargetAtTime(0, n, fade / 3); src.stop(n + fade * 2); } catch (e) { /* over already */ } } };
  }
  // at most once every `gap` seconds
  soon(name, gap) { const t = this.ctx ? this.now : 0; if (t - (this.last[name] ?? -9) < gap) return false; this.last[name] = t; return true; }

  // What a bang sounds like coming back: open farmland with far hills, streets, or a harbour full of steel.
  setPlace(i) {
    this.place = i;
    if (!this.ctx || this.hallOf === i) return;
    this.hallOf = i;
    const ctx = this.ctx, hz = ctx.sampleRate, P = [
      { len: 1.9, fall: 0.42, dark: 1500, back: [[0.09, 0.3], [0.21, 0.22], [0.52, 0.5], [0.98, 0.28]], wash: 0.05 },
      { len: 1.2, fall: 0.2, dark: 3400, back: [[0.03, 0.7], [0.071, 0.6], [0.118, 0.5], [0.19, 0.42], [0.31, 0.3], [0.47, 0.18]], wash: 0.12 },
      { len: 2.2, fall: 0.5, dark: 2300, back: [[0.05, 0.5], [0.13, 0.42], [0.27, 0.35], [0.61, 0.3]], wash: 0.09, ring: [410, 655, 1180] },
    ][i] || {}, n = Math.floor(hz * (P.len || 1)), buf = ctx.createBuffer(2, n, hz);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c), k = 1 - Math.exp(-2 * Math.PI * P.dark / hz);
      let low = 0;
      for (let j = 0; j < n; j++) {
        const t = j / hz; let a = P.wash * Math.exp(-t / P.fall) * Math.min(1, t / 0.02);
        for (const [at, v] of P.back) { const u = t - at * (c ? 1.06 : 1); if (u > 0) a += v * Math.exp(-u / (0.012 + at * 0.09)); }
        const far = k * Math.exp(-t * 0.9);   // the longer it travels, the duller it gets
        low += far * ((Math.random() * 2 - 1) * a - low);
        d[j] = low;
        if (P.ring) for (const f of P.ring) d[j] += 0.012 * Math.sin(2 * Math.PI * f * (c ? 1.01 : 1) * t) * Math.exp(-t / 0.35) * Math.min(1, t / 0.03);
      }
    }
    const old = this.hall, hall = this.hall = ctx.createConvolver();
    hall.buffer = buf; hall.connect(this.wet);
    if (old) setTimeout(() => old.disconnect(), 2500);
  }

  // ---------------------------------------------------------------- guns
  // A shot from this phone's own gun. left: rounds still in it.
  gun(w, left = 99) {
    if (!this.ok) return;
    const own = this.take(w.id);
    if (!own) { this.plainGun(w); return; }
    while (this.voices.length > 5) this.voices.shift().stop(0.04);   // very fast guns cut their own tails short
    this.voices.push(this.play(w.id, { vary: w.auto ? 0.045 : 0.03, gain: 0.94 + Math.random() * 0.1, echo: ECHO[w.id] ?? 0.45 }));
    if (left > 0 && left <= Math.min(5, w.mag / 4) && w.mag > 5) this.play('last', { gain: 1.5 - left * 0.2, rate: 1.25 - left * 0.05, vary: 0 });   // it sounds emptier near the end
    const bolt = w.cls === 'sniper' && !w.semi && w.bolt > 0.45 && left > 0, r = { ranger: 1.05, vulture: 1.12, longbow: 0.92, thunder: 0.76 }[w.id] || 1;
    if (bolt) for (const [at, name] of [[0.3, 'boltup'], [0.4, 'boltback'], [0.62, 'boltfwd'], [0.74, 'boltdown']]) this.play(name, { delay: at * Math.min(1.3, w.bolt), rate: r, vary: 0.03, gain: 0.8 });
    if (w.cls !== 'rocket' && w.id !== 'bulldog' && this.soon('casing', 0.16)) this.play('casing', { delay: (bolt ? 0.42 * Math.min(1.3, w.bolt) : 0.05) + 0.38 + Math.random() * 0.1, rate: { sniper: 0.8, auto: 1, pistol: 1.3 }[w.cls] * (w.id === 'thunder' ? 0.7 : 1), pan: 0.45, gain: 0.8, vary: 0.15 });
  }
  // The same gun heard from the field: first the snap of the bullet, then the report from the tower.
  gunFar(id, cls, pan = 0, vol = 1) {
    if (!this.ok) return;
    if (!Object.prototype.hasOwnProperty.call(LOAD, id)) id = PLAIN[cls] || 'ranger';   // the other phone names it
    if (!this.take(id)) { this.plainGun({ cls, recoil: 0.7, dmg: 40 }); return; }
    if (!this.soon('far' + cls, 0.05)) return;
    const quick = id !== 'phantom' && (cls === 'sniper' || cls === 'auto');
    if (quick) this.play('crack', { gain: (cls === 'sniper' ? 0.8 : 0.4) * vol, pan, vary: 0.2 });
    this.play(id, { delay: quick ? 0.075 : 0, lp: cls === 'rocket' ? 3500 : 2600, gain: 0.72 * vol, pan, echo: 0.6 });
  }
  reload(w) {
    if (!this.ok) return;
    this.quietHands();
    const list = LOAD[w.id];
    if (!list || !this.take('magin')) { this.plainReload(w.reload); return; }
    const hurry = w.reload < 1.5 ? 1.15 : 1;
    for (const [at, name, r, v] of list) this.hands.push(this.play(name, { delay: at * w.reload, rate: r * hurry, vary: 0.04, gain: v || 1, echo: 0.03 }));
  }
  quietHands() { for (const h of this.hands) h?.stop(); this.hands = []; }   // the rest of a reload that was cut short
  draw(w) { this.quietHands(); const [name, r] = DRAW[w.cls]; if (!this.play(name, { rate: r, gain: 0.6 })) { this.click(0, 1700, 0.22); this.click(0.12, 2300, 0.18); } }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = this.ctx = new AC();
      this.master = ctx.createGain();
      this.master.gain.value = this.enabled ? 0.9 : 0;
      this.lp = ctx.createBiquadFilter();
      this.lp.type = 'lowpass';
      this.lp.frequency.value = 20000;
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -14;
      this.comp.ratio.value = 4;
      // a soft ceiling: many loud things at once get denser, never distorted
      const half = ctx.createGain(), ceil = ctx.createWaveShaper(), curve = new Float32Array(2049);
      for (let i = 0; i < 2049; i++) curve[i] = Math.tanh((i / 1024 - 1) * 2) * 0.98;
      half.gain.value = 0.5; ceil.curve = curve;
      this.master.connect(this.lp).connect(this.comp).connect(half).connect(ceil).connect(ctx.destination);
      this.end = ceil;
      // outdoor echo bus
      this.echo = ctx.createDelay(1.0);
      this.echo.delayTime.value = 0.32;
      const fb = ctx.createGain(); fb.gain.value = 0.28;
      const ef = ctx.createBiquadFilter(); ef.type = 'lowpass'; ef.frequency.value = 1400;
      this.echoIn = ctx.createGain(); this.echoIn.gain.value = 0.5;
      this.echoIn.connect(this.echo);
      this.echo.connect(ef).connect(fb).connect(this.echo);
      ef.connect(this.master);
      this.wet = ctx.createGain(); this.wet.gain.value = 0.9; this.wet.connect(this.master);
      this.setPlace(this.place);
      // white noise buffer
      const len = ctx.sampleRate * 2;
      this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.startAmbience();
      this.warm();
    }
    if (this.ctx.state !== 'running') this.ctx.resume();   // also 'interrupted', after a call or another app
    // iOS needs a sound started inside the gesture
    try {
      const b = this.ctx.createBuffer(1, 1, 22050);
      const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.ctx.destination); s.start(0);
    } catch (e) { /* ignore */ }
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.05);
  }

  get ok() { return !!this.ctx && this.enabled; }
  get now() { return this.ctx.currentTime; }

  _noise(dur, o = {}) {
    const ctx = this.ctx, t = this.now + (o.delay || 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = o.rate || 1;
    const f = ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(o.f0 || 1000, t);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + dur);
    f.Q.value = o.q || 1;
    const g = ctx.createGain();
    const peak = o.gain ?? 0.5;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = src.connect(f).connect(g);
    if (o.pan !== undefined && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = o.pan; node = node.connect(p);
    }
    node.connect(this.master);
    if (o.echo) node.connect(this.echoIn);
    src.start(t, Math.random() * Math.max(0, 1.9 - dur));
    src.stop(t + dur + 0.05);
  }

  _tone(freq, dur, o = {}) {
    const ctx = this.ctx, t = this.now + (o.delay || 0);
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(o.f1, t + dur);
    const g = ctx.createGain();
    const peak = o.gain ?? 0.3;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; node = node.connect(f); }
    node = node.connect(g);
    if (o.pan !== undefined && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = o.pan; node = node.connect(p);
    }
    node.connect(this.master);
    if (o.echo) node.connect(this.echoIn);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  // Synthesized guns, for when there are no recordings.
  plainGun(w) {
    if (w.cls === 'sniper') this.shot(w.recoil); else if (w.cls === 'auto') this.auto(w.dmg >= 45); else if (w.cls === 'pistol') this.pistol(w.dmg >= 80); else this.rocket();
  }

  shot(power = 1) {
    if (!this.ok) return;
    this._noise(0.5 + power * 0.15, { type: 'lowpass', f0: 5200, f1: 260, q: 0.7, gain: 0.95, echo: true });
    this._noise(0.09, { type: 'highpass', f0: 2500, q: 0.5, gain: 0.5 });
    this._tone(130 - power * 15, 0.32, { f1: 38, gain: 0.85, type: 'sine', echo: true });
    this._tone(70, 0.5, { f1: 30, gain: 0.5, type: 'triangle' });
  }

  auto(heavy = false) {
    if (!this.ok) return;
    this._noise(heavy ? 0.22 : 0.15, { type: 'lowpass', f0: 4200, f1: 450, q: 0.7, gain: heavy ? 0.55 : 0.42 });
    this._noise(0.035, { type: 'highpass', f0: 3000, gain: 0.22 });
    this._tone(heavy ? 115 : 150, 0.08, { f1: 55, gain: heavy ? 0.4 : 0.28 });
  }

  pistol(heavy = false) {
    if (!this.ok) return;
    this._noise(heavy ? 0.4 : 0.18, { type: 'lowpass', f0: heavy ? 4200 : 5200, f1: 380, q: 0.7, gain: heavy ? 0.75 : 0.5, echo: heavy });
    this._noise(0.045, { type: 'highpass', f0: 2800, gain: 0.32 });
    this._tone(heavy ? 120 : 185, 0.12, { f1: 60, gain: heavy ? 0.5 : 0.3 });
  }

  rocket() {
    if (!this.ok) return;
    this._noise(0.28, { type: 'lowpass', f0: 3200, f1: 300, q: 0.7, gain: 0.7 });
    this._tone(95, 0.45, { f1: 38, gain: 0.6 });
    this._noise(1.1, { type: 'bandpass', f0: 500, f1: 2200, q: 0.9, gain: 0.4, attack: 0.05 });
  }

  // Horde mode: a zombie clawing out of the ground
  deploy() {
    if (!this.ok) return;
    this._noise(0.22, { type: 'lowpass', f0: 900, f1: 220, q: 0.8, gain: 0.35 });
    this._tone(220, 0.16, { f1: 110, gain: 0.08, type: 'triangle' });
  }

  roar() {
    if (!this.ok) return;
    this.lastGroan = -99;
    this.groan(0, 0.5, 0.65);
    this._noise(1.0, { type: 'bandpass', f0: 300, f1: 140, q: 1.2, gain: 0.45, attack: 0.15 });
    this._tone(70, 1.0, { f1: 55, gain: 0.35, type: 'sawtooth', lp: 400, attack: 0.15 });
  }

  fog() {
    if (!this.ok) return;
    this._noise(1.6, { type: 'bandpass', f0: 300, f1: 900, q: 0.6, gain: 0.3, attack: 0.5 });
  }

  click(delay = 0, f = 2600, gain = 0.25) {
    if (!this.ok) return;
    this._noise(0.05, { type: 'bandpass', f0: f, q: 6, gain, delay });
  }

  plainReload(dur) { this.click(0.05, 1200, 0.3); this.click(dur * 0.35, 900, 0.35); this.click(dur * 0.62, 2200, 0.35); this.click(dur * 0.85, 1700, 0.4); }

  dry() { if (!this.play('dry')) this.click(0, 3200, 0.3); }

  hit(pan = 0) {
    if (!this.ok || !this.soon('hit', 0.04)) return;
    if (!this.play('flesh', { pan, vary: 0.2 })) this._noise(0.12, { type: 'lowpass', f0: 900, f1: 200, gain: 0.5, pan });
  }

  headshot() {
    if (!this.ok) return;
    if (!this.play('skull', { vary: 0.14 })) this._noise(0.18, { type: 'bandpass', f0: 700, f1: 180, q: 1.5, gain: 0.7 });
    this._tone(1400, 0.12, { f1: 700, gain: 0.07, type: 'square', lp: 3000 });
  }

  ping() {
    if (!this.ok) return;
    this._tone(2400, 0.4, { f1: 2100, gain: 0.18, type: 'triangle' });
    this._tone(3600, 0.25, { gain: 0.08, type: 'sine' });
  }

  ricochet(pan = 0) {
    if (!this.ok) return;
    this._tone(3000, 0.25, { f1: 900, gain: 0.07, type: 'sawtooth', lp: 4000, pan });
    this._noise(0.08, { type: 'highpass', f0: 1800, gain: 0.2, pan });
  }

  dirt(pan = 0) {
    if (!this.ok) return;
    this._noise(0.15, { type: 'lowpass', f0: 1500, f1: 300, gain: 0.25, pan });
  }

  wood(pan = 0, gain = 0.35) {
    if (!this.ok || this.play('timber', { pan, gain: gain * 2, vary: 0.25 })) return;
    this._noise(0.12, { type: 'bandpass', f0: 520, q: 3, gain, pan });
    this._tone(190, 0.1, { f1: 120, gain: gain * 0.6, type: 'triangle', pan });
  }

  // A soft, breathy moan: a few pure partials (no buzzy sawtooth) pitched where phone
  // speakers can reproduce them, a slow shallow wobble, and filtered breath noise.
  groan(pan = 0, vol = 0.3, pitch = 1) {
    if (!this.ok) return;
    const now = this.now;
    if (now - this.lastGroan < 2.8) return;
    this.lastGroan = now;
    const ctx = this.ctx, t = now;
    const dur = 1.3 + Math.random() * 0.8;
    const f0 = (118 + Math.random() * 34) * pitch;
    const peak = Math.min(0.15, vol * 0.45);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(peak, t + 0.35);
    env.gain.setValueAtTime(peak, t + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const soft = ctx.createBiquadFilter(); soft.type = 'lowpass'; soft.frequency.value = 1600; soft.Q.value = 0.5;
    let out = soft.connect(env);
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; out = out.connect(p); }
    out.connect(this.master);

    const wob = ctx.createOscillator(); wob.frequency.value = 2.2 + Math.random();
    const nodes = [wob];
    for (const [h, a] of [[1, 0.55], [2, 0.4], [3, 0.22], [4, 0.1]]) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f0 * h * 1.06, t);
      o.frequency.linearRampToValueAtTime(f0 * h, t + dur * 0.3);
      o.frequency.linearRampToValueAtTime(f0 * h * 0.82, t + dur);
      const wg = ctx.createGain(); wg.gain.value = f0 * h * 0.012;
      wob.connect(wg).connect(o.frequency);
      const ag = ctx.createGain(); ag.gain.value = a;
      o.connect(ag).connect(soft);
      nodes.push(o);
    }
    const br = ctx.createBufferSource(); br.buffer = this.noiseBuf;
    const bf = ctx.createBiquadFilter(); bf.type = 'bandpass'; bf.frequency.value = 750 + Math.random() * 250; bf.Q.value = 0.9;
    const bg = ctx.createGain(); bg.gain.value = 0.28;
    br.connect(bf).connect(bg).connect(soft);
    for (const n of nodes) { n.start(t); n.stop(t + dur + 0.05); }
    br.start(t, Math.random() * 0.5); br.stop(t + dur + 0.05);
  }

  explosion(vol = 1) {
    if (!this.ok || this.play('boom', { gain: vol, vary: 0.16, echo: 0.5 })) return;
    this._noise(1.6, { type: 'lowpass', f0: 1200, f1: 60, q: 0.6, gain: 0.9 * vol, echo: true });
    this._tone(60, 0.9, { f1: 22, gain: 0.9 * vol, type: 'sine' });
  }

  whistle() {
    if (!this.ok) return;
    this._tone(1800, 0.9, { f1: 500, gain: 0.08, type: 'sine' });
  }

  whoosh(dur) {
    if (!this.ok) return;
    this._noise(dur, { type: 'bandpass', f0: 400, f1: 2400, q: 1.2, gain: 0.35, attack: dur * 0.6 });
    this._tone(180, dur, { f1: 90, gain: 0.08, type: 'sine', attack: dur * 0.5 });
  }

  scream(pan = 0) {
    if (!this.ok) return;
    this._tone(900, 0.7, { f1: 380, gain: 0.12, type: 'sawtooth', lp: 2400, pan });
  }

  chime() {
    if (!this.ok) return;
    this._tone(880, 0.25, { gain: 0.15, type: 'triangle' });
    this._tone(1320, 0.35, { gain: 0.13, type: 'triangle', delay: 0.11 });
  }

  ui() {
    if (!this.ok) return;
    this._tone(620, 0.07, { gain: 0.12, type: 'square', lp: 2200 });
  }

  turn(up) { if (this.ok) [[520, 0], [up ? 780 : 350, 0.13]].forEach(([f, delay]) => this._tone(f, 0.22, { gain: 0.12, type: 'triangle', delay })); }   // the match stops for both, or goes on

  buy() {
    if (!this.ok) return;
    this._tone(1200, 0.08, { gain: 0.12, type: 'square', lp: 4000 });
    this._tone(1800, 0.18, { gain: 0.12, type: 'square', lp: 4000, delay: 0.07 });
  }

  horn() {
    if (!this.ok) return;
    this._tone(220, 1.2, { gain: 0.16, type: 'sawtooth', lp: 900, attack: 0.15 });
    this._tone(165, 1.2, { gain: 0.12, type: 'sawtooth', lp: 700, attack: 0.15 });
  }

  win() {
    if (!this.ok) return;
    [523, 659, 784, 1046].forEach((f, i) => this._tone(f, 0.5, { gain: 0.14, type: 'triangle', delay: i * 0.13 }));
  }

  lose() {
    if (!this.ok) return;
    [392, 330, 262, 196].forEach((f, i) => this._tone(f, 0.6, { gain: 0.14, type: 'sawtooth', lp: 1200, delay: i * 0.18 }));
  }

  setFocus(on) {
    if (!this.ctx) return;
    this.lp.frequency.setTargetAtTime(on ? 900 : 20000, this.ctx.currentTime, 0.12);
  }

  startAmbience() {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 380;
    const g = ctx.createGain(); g.gain.value = 0.05;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.08;
    const lg = ctx.createGain(); lg.gain.value = 0.025;
    lfo.connect(lg).connect(g.gain);
    src.connect(f).connect(g).connect(this.master);
    src.start(); lfo.start();
  }
}
