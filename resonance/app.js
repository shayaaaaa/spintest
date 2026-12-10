// Resonance finder: tone generator, swept sine with a microphone response curve, live spectrum and tap test.
{
'use strict';

const $ = id => document.getElementById(id);
const $$ = sel => [...document.querySelectorAll(sel)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const FMIN = 1, FMAX = 20000;        // what the generator plays
const VMIN = 10, VMAX = 20000;       // what the scale shows at full range
const PER = 48;                      // response buckets per octave
const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const TRIM = { sine: 1, triangle: 0.9, square: 0.45, sawtooth: 0.55 }; // roughly equal loudness
const PAN = { left: -1, both: 0, right: 1 };
const SOUND = { m: 343, ft: 1125 };  // speed of sound at about 20 °C
const PLAY_D = 'M7 4.5v15l13-7.5z', STOP_D = 'M6 6h12v12H6z';
const BANDS = [[20, 60, 'Sub-bass'], [60, 250, 'Bass'], [250, 500, 'Low mids'], [500, 2000, 'Mids'], [2000, 4000, 'Upper mids'], [4000, 6000, 'Presence'], [6000, 20000, 'Brilliance']];
const PRESETS = [[20, '', 'Bottom of human hearing'], [50, 'mains', 'Mains hum in most of the world'], [60, 'mains', 'Mains hum in the Americas and parts of Asia'], [100], [250], [440, 'A4', 'Concert pitch'], [1000, 'test tone', 'The standard reference tone'], [4000], [10000], [15000, '', 'Many adults stop hearing around here']];
const SWEEPS = [['Room modes', 20, 300, 40], ['Bass', 20, 250, 30], ['Speech', 100, 4000, 30], ['Full range', 20, 20000, 60]];

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const inFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
const policy = document.permissionsPolicy || document.featurePolicy;
const micBlocked = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) ||
  (policy && policy.allowsFeature ? !policy.allowsFeature('microphone') : inFrame);

// ---------- saved settings ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('resonance.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('resonance.' + k, JSON.stringify(v)); } catch {} },
};
const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const sv = store.get('sweep', {}) || {}, rv = store.get('room', {}) || {};
const S = {
  freq: clamp(num(store.get('freq'), 440), FMIN, FMAX),
  vol: clamp(num(store.get('vol'), 35), 0, 100),
  wave: TRIM[store.get('wave')] ? store.get('wave') : 'sine',
  chan: PAN[store.get('chan')] !== undefined ? store.get('chan') : 'both',
  mode: ['tone', 'sweep', 'listen'].includes(store.get('mode')) ? store.get('mode') : 'tone',
  sweep: { from: clamp(num(sv.from, 20), FMIN, FMAX), to: clamp(num(sv.to, 300), FMIN, FMAX), dur: clamp(num(sv.dur, 40), 2, 600), curve: sv.curve === 'lin' ? 'lin' : 'log', mic: sv.mic !== false },
  room: { l: num(rv.l, 5), w: num(rv.w, 4), h: num(rv.h, 2.5), unit: rv.unit === 'ft' ? 'ft' : 'm' },
  zoom: store.get('zoom') === true,
  hold: store.get('hold') !== false,
  marks: (Array.isArray(store.get('marks')) ? store.get('marks') : []).filter(m => m && isFinite(m.f) && m.f > 0)
    .map(m => ({ id: String(m.id || Math.random().toString(36).slice(2)), f: +m.f, src: String(m.src || ''), note: String(m.note || ''), t: num(m.t, Date.now()) })),
  playing: false,
  response: null, ghost: null, peaks: [],
  listening: false, spec: null, held: null, lpeaks: [], specN: 16384, specRate: 48000, specSrc: '',
};
const save = k => store.set(k, S[k]);
let freqTimer = 0, noteTimer = 0;
const saveFreq = () => { clearTimeout(freqTimer); freqTimer = setTimeout(() => save('freq'), 300); };

// ---------- formatting ----------
function fmtHz(f) {
  const d = f < 1000 ? 2 : f < 10000 ? 1 : 0;
  return f.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function fmtShort(f) {
  if (f >= 1000) return +(f / 1000).toFixed(f >= 10000 ? 0 : 1) + 'k';
  return String(f < 100 ? +f.toFixed(1) : Math.round(f));
}
const plain = f => String(+f.toFixed(2));
function noteOf(f) {
  const m = 69 + 12 * Math.log2(f / 440), n = Math.round(m), c = Math.round((m - n) * 100);
  return `${NOTES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1} ${c < 0 ? '−' : '+'}${Math.abs(c)}¢`;
}
function parseFreq(s) {
  s = String(s).trim().replace(/,/g, '').replace(/\s*hz$/i, '');
  const nt = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(s);
  if (nt) {
    const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[nt[1].toLowerCase()];
    const midi = base + (/[#♯]/.test(nt[2]) ? 1 : nt[2] ? -1 : 0) + (+nt[3] + 1) * 12;
    return 440 * 2 ** ((midi - 69) / 12);
  }
  const m = /^(\d*\.?\d+)\s*(k?)$/i.exec(s);
  return m ? +m[1] * (m[2] ? 1000 : 1) : NaN;
}
const parseLen = s => { const v = parseFloat(String(s).replace(',', '.')); return isFinite(v) && v > 0 ? v : NaN; };

// ---------- status and toast ----------
const status = msg => { $('status').textContent = msg; };
let toastTimer = 0, undoFn = null;
function toast(msg, undo) {
  $('toastTx').textContent = msg; undoFn = undo || null; $('toastUndo').hidden = !undo; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; undoFn = null; }, 6000);
}

// ---------- audio engine ----------
const A = { ctx: null, master: null, pan: null, scope: null, osc: null, env: null, sw: null };
function setSession(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }
const volGain = () => (S.vol <= 0 ? 0 : 10 ** (-48 * (1 - S.vol / 100) / 20));
function audio() {
  if (!A.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('This browser cannot make sound with Web Audio.');
    setSession('playback'); // iPhone: play even with the ringer switch on silent
    const c = A.ctx = new AC({ latencyHint: 'interactive' });
    A.master = c.createGain(); A.master.gain.value = volGain();
    A.scope = c.createAnalyser(); A.scope.fftSize = 8192;
    A.pan = c.createStereoPanner ? c.createStereoPanner() : null;
    if (A.pan) { A.pan.pan.value = PAN[S.chan]; A.master.connect(A.pan); A.pan.connect(c.destination); }
    else A.master.connect(c.destination);
    A.master.connect(A.scope);
  }
  if (A.ctx.state !== 'running') A.ctx.resume().catch(() => {});
  return A.ctx;
}
function glide(param, v, tc) {
  const t = A.ctx.currentTime;
  param.cancelScheduledValues(t); param.setValueAtTime(param.value, t); param.setTargetAtTime(v, t, tc);
}
function startTone() {
  const c = audio();
  stopSweep(); killOsc(true);
  const osc = c.createOscillator(), env = c.createGain();
  osc.type = S.wave; osc.frequency.value = S.freq; env.gain.value = 0;
  osc.connect(env); env.connect(A.master);
  osc.start(); glide(env.gain, TRIM[S.wave], 0.012);
  A.osc = osc; A.env = env; S.playing = true;
  syncPlay(); kick();
  status(`Playing ${fmtHz(S.freq)} Hz.`);
}
function killOsc(quiet) {
  if (!A.osc) return;
  const { osc, env } = A;
  glide(env.gain, 0, 0.015); osc.stop(A.ctx.currentTime + 0.15);
  A.osc = A.env = null; S.playing = false; syncPlay();
  if (!quiet) status('Stopped.');
}
function togglePlay() {
  try { if (S.playing) killOsc(); else startTone(); } catch (e) { status(e.message || 'Sound could not start.'); }
}
function setFreq(f) {
  if (!isFinite(f)) return;
  S.freq = Math.round(clamp(f, FMIN, FMAX) * 100) / 100;
  if (A.osc) A.osc.frequency.setTargetAtTime(S.freq, A.ctx.currentTime, 0.006);
  if (!A.sw) showFreq(S.freq);
  if (document.activeElement !== $('freqIn')) $('freqIn').value = plain(S.freq);
  saveFreq(); kick();
}

// ---------- sweep ----------
const sweepAt = (sw, t) => {
  const p = clamp((t - sw.t0) / sw.dur, 0, 1);
  return sw.curve === 'log' ? sw.from * (sw.to / sw.from) ** p : sw.from + (sw.to - sw.from) * p;
};
let sweepStarting = false;
async function startSweep() {
  if (sweepStarting) return;
  let c;
  try { c = audio(); } catch (e) { status(e.message); return; }
  if (!readSweep()) return;
  killOsc(true); stopSweep();
  const sw = { ...S.sweep, pf: [], pd: [], now: S.sweep.from };
  sw.mic = sw.mic && !micBlocked;
  if (sw.mic) {
    sweepStarting = true;
    try { await startMic(); micMsg(''); } catch (e) { micError(e); sw.mic = false; }
    sweepStarting = false;
  }
  const osc = c.createOscillator(), env = c.createGain(), g = TRIM[S.wave];
  osc.type = S.wave; env.gain.value = 0; osc.connect(env); env.connect(A.master);
  // Hold steady for a moment at each end so the fades never land inside the measured range.
  const pre = 0.12, post = 0.2, t0 = c.currentTime + 0.05 + pre, t1 = t0 + sw.dur;
  osc.frequency.setValueAtTime(sw.from, t0 - pre); osc.frequency.setValueAtTime(sw.from, t0);
  if (sw.curve === 'log') osc.frequency.exponentialRampToValueAtTime(sw.to, t1);
  else osc.frequency.linearRampToValueAtTime(sw.to, t1);
  env.gain.setValueAtTime(0, t0 - pre); env.gain.linearRampToValueAtTime(g, t0 - pre + 0.04);
  env.gain.setValueAtTime(g, t1 + post - 0.04); env.gain.linearRampToValueAtTime(0, t1 + post);
  osc.start(t0 - pre); osc.stop(t1 + post + 0.02);
  Object.assign(sw, { osc, env, t0, t1 });
  osc.onended = () => setTimeout(() => { if (A.sw === sw) finishSweep(false); }, 400); // let the mic catch the last of it
  A.sw = sw;
  if (sw.mic && !S.zoom && zoomable()) { S.zoom = true; save('zoom'); }
  syncSweep(); legend(); kick();
  status(`Sweeping ${fmtHz(sw.from)} to ${fmtHz(sw.to)} Hz${sw.mic ? ' and measuring' : ''}.`);
}
function stopSweep() { if (A.sw) finishSweep(true); }
function finishSweep(stopped) {
  const sw = A.sw; if (!sw) return;
  A.sw = null;
  if (stopped) { try { glide(sw.env.gain, 0, 0.01); sw.osc.stop(A.ctx.currentTime + 0.08); } catch {} }
  let msg = stopped ? 'Sweep stopped.' : 'Sweep done.';
  if (sw.mic) {
    const r = buildResponse(sw);
    if (r) {
      S.ghost = S.response; S.response = r;
      S.peaks = findPeaks(r.f, r.db, PER, 3).sort((a, b) => b.prom - a.prom).slice(0, 6).sort((a, b) => a.f - b.f);
      msg += S.peaks.length ? ` Found ${plural(S.peaks.length, 'peak')}.` : ' No clear peaks.';
    } else msg += ' The microphone heard too little to draw a curve.';
    if (!S.listening) stopMic();
  }
  showFreq(S.freq); syncSweep(); renderPeaks(); legend(); kick();
  status(msg);
}
function readSweep() {
  const from = parseFreq($('swFrom').value), to = parseFreq($('swTo').value), dur = parseFloat($('swDur').value);
  const ok = from >= FMIN && from <= FMAX && to >= FMIN && to <= FMAX && Math.abs(to - from) >= 1 && dur >= 2 && dur <= 600;
  if (!ok) { status('Sweep needs two different frequencies from 1 to 20,000 Hz and 2 to 600 seconds.'); return false; }
  Object.assign(S.sweep, { from, to, dur }); save('sweep'); legend();
  return true;
}
function measure(sw, t) {
  const c = A.ctx, sr = c.sampleRate, lat = (c.outputLatency || 0) + (c.baseLatency || 0);
  const f = sweepAt(sw, t - lat);
  // Window short enough that the tone stays within about one FFT bin while it glides.
  const rate = sw.curve === 'log' ? f * Math.LN2 * Math.abs(Math.log2(sw.to / sw.from)) / sw.dur : Math.abs(sw.to - sw.from) / sw.dur;
  const n = clamp(2 ** Math.round(Math.log2(sr / Math.sqrt(Math.max(rate, 0.01)))), 1024, M.buf.length);
  if (t - (sw.t0 - 0.1) < (n / sr) * 0.5) return;
  M.an.getFloatTimeDomainData(M.buf);
  const db = spectrumDb(M.buf, n), kf = n / sr;
  const fa = sweepAt(sw, t - lat - 0.35 - n / sr), fb = sweepAt(sw, t + 0.03);
  const lo = clamp(Math.floor(Math.min(fa, fb) * kf) - 2, 2, n / 2 - 3);
  const hi = clamp(Math.ceil(Math.max(fa, fb) * kf) + 2, lo, n / 2 - 2);
  let k = lo;
  for (let i = lo + 1; i <= hi; i++) if (db[i] > db[k]) k = i;
  const p = interp(db, k);
  if (p.db > -140) { sw.pf.push(p.i / kf); sw.pd.push(p.db); }
}
function buildResponse(sw) {
  const lo = Math.min(sw.from, sw.to), hi = Math.max(sw.from, sw.to);
  const nb = Math.max(4, Math.ceil(Math.log2(hi / lo) * PER));
  const bf = new Float64Array(nb), bd = new Float64Array(nb).fill(-Infinity);
  for (let i = 0; i < sw.pf.length; i++) {
    const f = sw.pf[i], d = sw.pd[i];
    if (!(f >= lo && f <= hi)) continue;
    const b = Math.min(nb - 1, Math.floor(Math.log2(f / lo) * PER));
    if (d > bd[b]) { bd[b] = d; bf[b] = f; }
  }
  const idx = [];
  for (let i = 0; i < nb; i++) if (isFinite(bd[i])) idx.push(i);
  if (idx.length < 6) return null;
  const f = [], db = [];
  idx.forEach((i, k) => {
    f.push(bf[i]); db.push(bd[i]);
    const j = idx[k + 1];
    if (j !== undefined) for (let g = i + 1; g < j; g++) { f.push(lo * 2 ** ((g + 0.5) / PER)); db.push(bd[i] + (bd[j] - bd[i]) * (g - i) / (j - i)); }
  });
  return { f, db, max: Math.max(...db) };
}

// ---------- DSP ----------
const fftTables = {};
function fft(re, im) {
  const n = re.length;
  let t = fftTables[n];
  if (!t) {
    const bits = Math.log2(n), rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    t = fftTables[n] = { rev, cos, sin };
  }
  const { rev, cos, sin } = t;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (i < j) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}
const scratch = {};
// Level of each bin in dB of full scale (a full-scale sine reads 0), Hann window, from the n samples ending at `end`.
function spectrumDb(src, n, end = src.length) {
  let s = scratch[n];
  if (!s) s = scratch[n] = { re: new Float64Array(n), im: new Float64Array(n), out: new Float32Array(n / 2), w: Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)) };
  const { re, im, out, w } = s, start = end - n;
  for (let i = 0; i < n; i++) { re[i] = (src[start + i] || 0) * w[i]; im[i] = 0; }
  fft(re, im);
  const k = 16 / (n * n);
  for (let i = 0; i < n / 2; i++) out[i] = 10 * Math.log10((re[i] * re[i] + im[i] * im[i]) * k + 1e-20);
  return out;
}
function interp(db, i) {
  const a = db[i - 1], b = db[i], c = db[i + 1], d = a - 2 * b + c;
  const p = d < 0 ? clamp(0.5 * (a - c) / d, -0.5, 0.5) : 0;
  return { i: i + p, db: b - 0.25 * (a - c) * p };
}
function movAvg(a, r) {
  const n = a.length, ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + a[i];
  return Array.from({ length: n }, (_, i) => { const lo = Math.max(0, i - r), hi = Math.min(n - 1, i + r); return (ps[hi + 1] - ps[lo]) / (hi - lo + 1); });
}
// Local maxima that stand at least minProm dB above the average of the third of an octave either side.
function findPeaks(f, db, per, minProm) {
  const n = db.length, sm = movAvg(db, 1), base = movAvg(db, Math.round(per / 3)), w = Math.max(2, Math.round(per / 12)), out = [];
  for (let i = 1; i < n - 1; i++) {
    let top = true;
    for (let j = Math.max(0, i - w); j <= Math.min(n - 1, i + w) && top; j++) if (sm[j] > sm[i] || (j < i && sm[j] === sm[i])) top = false;
    if (!top) continue;
    const prom = sm[i] - base[i];
    if (prom < minProm) continue;
    let k = i;
    for (let j = i - 1; j <= i + 1; j++) if (db[j] > db[k]) k = j;
    out.push({ f: f[k], db: db[k], prom });
  }
  return out;
}
function logResample(arr, n, sr, lo, hi) {
  const kf = n / sr, nb = Math.ceil(Math.log2(hi / lo) * PER), f = [], db = [];
  for (let b = 0; b < nb; b++) {
    const fa = lo * 2 ** (b / PER), fb = lo * 2 ** ((b + 1) / PER);
    const ia = Math.ceil(fa * kf), ib = Math.floor(fb * kf);
    let m = -Infinity;
    if (ib >= ia) for (let i = ia; i <= ib; i++) m = Math.max(m, arr[i]);
    else m = arr[Math.round(Math.sqrt(fa * fb) * kf)];
    f.push(Math.sqrt(fa * fb)); db.push(m);
  }
  return { f, db };
}

// ---------- microphone ----------
const M = { stream: null };
async function startMic() {
  if (M.stream) return;
  if (micBlocked) throw Object.assign(new Error('blocked'), { name: 'NotAllowedError' });
  const c = audio();
  setSession('play-and-record');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const src = c.createMediaStreamSource(stream), an = c.createAnalyser(), sink = c.createGain();
  an.fftSize = 32768; an.smoothingTimeConstant = 0; sink.gain.value = 0;
  src.connect(an); an.connect(sink); sink.connect(c.destination);
  Object.assign(M, { stream, src, an, sink, buf: new Float32Array(an.fftSize) });
}
function stopMic() {
  if (!M.stream) return;
  if (M.stream.getTracks) M.stream.getTracks().forEach(t => t.stop());
  try { M.src.disconnect(); M.sink.disconnect(); } catch {}
  M.stream = null; setSession('playback');
}
const blockedText = 'This viewer blocks the microphone. Open the app in its own browser tab to measure, or analyze a recording on the Listen tab.';
function micMsg(text) { for (const el of $$('.micmsg')) { el.textContent = text; el.hidden = !text; } }
function micError(e) {
  const n = e && e.name;
  const msg = n === 'NotAllowedError' || n === 'SecurityError'
    ? (micBlocked || inFrame ? blockedText : 'Microphone access was refused. Allow it in the browser’s site settings, or analyze a recording on the Listen tab.')
    : n === 'NotFoundError' ? 'No microphone was found.' : `The microphone could not start${e && e.message ? ': ' + e.message : '.'}`;
  micMsg(msg); status(msg);
}

// ---------- listen ----------
async function startListen() {
  try { audio(); await startMic(); } catch (e) { micError(e); return; }
  micMsg('');
  S.listening = true; S.spec = S.held = null; S.lpeaks = []; S.specSrc = ''; S.specN = 16384; S.specRate = A.ctx.sampleRate; yTop = null;
  syncListen(); renderListen(); legend(); kick();
  status('Listening. Tap the object near the microphone.');
}
function stopListen() {
  S.listening = false;
  if (!(A.sw && A.sw.mic)) stopMic();
  syncListen(); renderListen(); kick();
  status('Stopped listening.');
}
function listenFrame() {
  M.an.getFloatTimeDomainData(M.buf);
  const x = spectrumDb(M.buf, S.specN);
  if (!S.spec || S.spec.length !== x.length) { S.spec = Float32Array.from(x); S.held = Float32Array.from(x); legend(); }
  else for (let i = 0; i < x.length; i++) {
    S.spec[i] = S.spec[i] * 0.55 + x[i] * 0.45;
    S.held[i] = S.hold ? Math.max(S.held[i], x[i]) : Math.max(x[i], S.held[i] - 0.6);
  }
  if (frame % 6 === 0) updateListenPeaks();
}
function updateListenPeaks() {
  if (!S.held) { S.lpeaks = []; renderListen(); return; }
  const n = S.specN, sr = S.specRate, kf = n / sr, r = logResample(S.held, n, sr, 25, Math.min(20000, sr / 2 - 200));
  S.lpeaks = findPeaks(r.f, r.db, PER, 6).sort((a, b) => b.db - a.db).slice(0, 4).map(p => {
    const c = Math.round(p.f * kf);
    let k = clamp(c, 2, n / 2 - 2);
    for (let i = Math.max(2, c - 3); i <= Math.min(n / 2 - 2, c + 3); i++) if (S.held[i] > S.held[k]) k = i;
    const q = interp(S.held, k);
    return { f: q.i / kf, db: q.db, prom: p.prom };
  });
  renderListen();
}
async function analyzeFile(file) {
  let c;
  try { c = audio(); } catch (e) { status(e.message); return; }
  status(`Reading ${file.name}…`);
  try {
    const data = await file.arrayBuffer();
    const buf = await new Promise((res, rej) => { const p = c.decodeAudioData(data, res, rej); if (p && p.then) p.then(res, rej); });
    const sr = buf.sampleRate, n = 16384, hop = 8192, len = Math.min(buf.length, sr * 60);
    const mono = new Float32Array(Math.max(len, n));
    for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < len; i++) mono[i] += d[i] / buf.numberOfChannels; }
    const held = new Float32Array(n / 2).fill(-200), pow = new Float64Array(n / 2);
    let frames = 0;
    for (let end = n; end <= mono.length; end += hop) {
      const x = spectrumDb(mono, n, end);
      for (let i = 0; i < x.length; i++) { if (x[i] > held[i]) held[i] = x[i]; pow[i] += 10 ** (x[i] / 10); }
      frames++;
    }
    if (S.listening) { S.listening = false; if (!(A.sw && A.sw.mic)) stopMic(); syncListen(); }
    S.spec = Float32Array.from(pow, v => 10 * Math.log10(v / frames + 1e-20)); S.held = held;
    S.specN = n; S.specRate = sr; S.specSrc = file.name; yTop = null;
    updateListenPeaks(); setMode('listen');
    const top = S.lpeaks[0];
    status(top ? `${file.name}: strongest peak ${fmtHz(top.f)} Hz.` : `${file.name}: no clear peak.`);
  } catch (e) {
    status('That file could not be read as audio. WAV and MP3 work everywhere.');
  }
}

// ---------- marks ----------
function addMark(f, src) {
  f = Math.round(f * 100) / 100;
  if (S.marks.some(m => Math.abs(m.f - f) / f < 0.0005)) { status(`${fmtHz(f)} Hz is already saved.`); return; }
  S.marks.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), f, src, note: '', t: Date.now() });
  save('marks'); renderMarks(); kick();
  status(`Saved ${fmtHz(f)} Hz.`);
}
function markNow() {
  if (A.sw) addMark(A.sw.now, 'Sweep');
  else if (S.mode === 'listen' && S.lpeaks[0]) addMark(S.lpeaks[0].f, 'Listen');
  else addMark(S.freq, 'Tone');
}
function renderMarks() {
  const list = [...S.marks].sort((a, b) => a.f - b.f);
  $('marks').innerHTML = list.map(m => `<li class="mk"><button class="mk-f" type="button" data-id="${esc(m.id)}"><b>${fmtHz(m.f)} Hz</b><span>${esc(noteOf(m.f))}${m.src ? ' · ' + esc(m.src) : ''}</span></button><input class="mk-n" data-id="${esc(m.id)}" value="${esc(m.note)}" placeholder="Add a note" maxlength="80" aria-label="Note for ${fmtHz(m.f)} Hz"><button class="x" type="button" data-del="${esc(m.id)}" aria-label="Remove ${fmtHz(m.f)} Hz">×</button></li>`).join('');
  $('mkEmpty').hidden = list.length > 0; $('mkCopy').hidden = !list.length;
}

// ---------- panels ----------
function peakRows(list, kind) {
  return list.map(p => `<li><span class="pf">${fmtHz(p.f)} Hz</span><span class="pn">${esc(noteOf(p.f))} · ${kind === 'prom' ? '+' + p.prom.toFixed(1) + ' dB over nearby' : Math.round(p.db).toString().replace('-', '−') + ' dBFS'}</span><span class="pa"><button class="btn" type="button" data-play="${p.f}">Play</button><button class="btn" type="button" data-save="${p.f}" data-src="${kind === 'prom' ? 'Sweep peak' : 'Listen'}">Save</button></span></li>`).join('');
}
function renderPeaks() {
  const mic = S.sweep.mic && !micBlocked;
  $('peaks').innerHTML = S.response
    ? (S.peaks.length ? peakRows(S.peaks, 'prom') : '<li class="empty">No clear peaks. Try a slower sweep, a little more volume, or the microphone closer.</li>')
    : `<li class="empty">${mic ? 'Run a sweep with the microphone on. Resonant peaks in the curve are listed here.' : 'Without the microphone, listen and feel for buzzing and press Mark now. Your marks land in Saved frequencies.'}</li>`;
  $('clearResp').hidden = !S.response;
}
let listenKey = '';
function renderListen() {
  const top = S.lpeaks[0];
  $('lsPeak').textContent = top ? `${fmtHz(top.f)} Hz` : '—';
  $('lsNote').textContent = top ? `${noteOf(top.f)} · ${Math.round(top.db).toString().replace('-', '−')} dBFS` : (S.listening ? 'Listening…' : 'Nothing measured yet');
  $('lsPlay').disabled = $('lsSave').disabled = !top;
  $('lsSrc').textContent = S.specSrc ? 'Strongest peak in the recording' : 'Strongest peak';
  const rest = S.lpeaks.slice(1), key = rest.map(p => p.f.toFixed(0)).join();
  if (key !== listenKey) { listenKey = key; $('lsPeaks').innerHTML = peakRows(rest, 'db'); }
}
function renderModes() {
  const { l, w, h, unit } = S.room, c = SOUND[unit], list = [];
  [['L', l, 'Length'], ['W', w, 'Width'], ['H', h, 'Height']].forEach(([k, d, name]) => {
    if (d > 0) for (let n = 1; n <= 4; n++) { const f = n * c / (2 * d); if (f <= 300) list.push({ f, k: k + n, name, n }); }
  });
  list.sort((a, b) => a.f - b.f);
  $('modes').innerHTML = list.length
    ? list.map(m => `<button class="chip" type="button" data-f="${m.f.toFixed(2)}" title="${m.name}, mode ${m.n}"><b>${m.f.toFixed(1)}</b><span>${m.k}</span></button>`).join('')
    : '<p class="hint">Enter the room size to list its modes.</p>';
}
function setSeg(id, v) { for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.v === v); }
function syncPlay() {
  const on = S.playing;
  $('play').setAttribute('aria-pressed', on); $('miniPlay').setAttribute('aria-pressed', on);
  $('playTx').textContent = on ? 'Stop' : 'Play';
  $('miniPlay').setAttribute('aria-label', on ? 'Stop' : 'Play');
  for (const p of $$('.playIc')) p.setAttribute('d', on ? STOP_D : PLAY_D);
}
function syncSweep() {
  const on = !!A.sw;
  $('swGo').textContent = on ? 'Stop sweep' : 'Start sweep';
  $('swGo').classList.toggle('on', on);
  $('swMark').disabled = !on;
  for (const id of ['swFrom', 'swTo', 'swDur', 'swMic']) $(id).disabled = on;
  if (!on) { $('swFill').style.width = '0'; $('swNow').textContent = ''; }
}
function syncListen() {
  $('lsGo').textContent = S.listening ? 'Stop listening' : 'Start listening';
  $('lsGo').setAttribute('aria-pressed', S.listening);
  $('lsGo').classList.toggle('on', S.listening);
}
function setMode(m) {
  S.mode = m; save('mode');
  for (const t of $$('[role=tab]')) { const on = t.dataset.m === m; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; }
  for (const k of ['tone', 'sweep', 'listen']) $('p-' + k).hidden = k !== m;
  legend(); kick();
}
function zoomable() {
  const lo = Math.min(S.sweep.from, S.sweep.to), hi = Math.max(S.sweep.from, S.sweep.to);
  return hi / lo > 1.2 && (lo > VMIN * 1.5 || hi < VMAX / 1.5);
}
function legend() {
  const sw = (cls, txt) => `<span><i class="sw ${cls}"></i>${txt}</span>`;
  const sweeping = A.sw && A.sw.mic;
  let html;
  if (sweeping) html = sw('fill', 'This sweep') + (S.response ? sw('dash', 'Previous sweep') : '') + '<span>dB below the loudest point</span>';
  else if (S.mode === 'listen') html = S.held
    ? sw('fill', S.specSrc ? 'Recording, average' : 'Live') + sw('line', S.hold ? 'Peak hold' : 'Recent peaks') + sw('dot', 'Peaks') + '<span>dBFS</span>'
    : '<span class="long">Start listening or open a recording to see its spectrum here.</span>';
  else if (S.response) html = sw('fill', 'Last sweep') + (S.ghost ? sw('dash', 'Previous sweep') : '') + sw('dot', 'Peaks') + '<span>dB below the loudest point</span>';
  else html = '<span class="long">Drag along the scale to set the frequency. A sweep with the microphone draws the response here.</span>';
  $('legend').innerHTML = html;
  const z = $('zoom'), lo = Math.min(S.sweep.from, S.sweep.to), hi = Math.max(S.sweep.from, S.sweep.to);
  z.hidden = !zoomable() || !(S.mode === 'sweep' || S.response || sweeping);
  z.textContent = S.zoom ? 'Show 10 Hz – 20 kHz' : `Zoom to ${fmtShort(lo)}–${fmtShort(hi)} Hz`;
  z.setAttribute('aria-pressed', S.zoom);
}
function showFreq(f) {
  $('hz').textContent = fmtHz(f);
  $('note').textContent = noteOf(f);
  const p = 1000 / f;
  $('period').textContent = p >= 1000 ? (p / 1000).toFixed(2) + ' s' : p >= 100 ? p.toFixed(0) + ' ms' : p >= 10 ? p.toFixed(1) + ' ms' : p.toFixed(2) + ' ms';
  const ft = S.room.unit === 'ft', l = SOUND[S.room.unit] / f;
  $('lambda').textContent = ft
    ? (l >= 1 ? l.toFixed(l >= 100 ? 0 : 2) + ' ft' : (l * 12).toFixed(1) + ' in')
    : (l >= 1 ? l.toFixed(l >= 100 ? 0 : 2) + ' m' : (l * 100).toFixed(l >= 0.1 ? 1 : 2) + ' cm');
  $('miniHz').textContent = fmtHz(f) + ' Hz'; $('miniNote').textContent = noteOf(f);
}
function volUI() {
  const el = $('vol'), r = Math.round(-48 * (1 - S.vol / 100));
  const txt = S.vol === 0 ? 'Muted' : r === 0 ? '0 dB' : `−${-r} dB`;
  el.style.setProperty('--p', S.vol + '%'); el.setAttribute('aria-valuetext', txt); $('volOut').textContent = txt;
}

// ---------- drawing ----------
const cv = $('plot'), g = cv.getContext('2d');
const sc = $('scope'), sg = sc.getContext('2d');
const SANS = 'Geist, system-ui, -apple-system, "Segoe UI", sans-serif';
let C = {}, geom = null, yTop = null, sbuf = null, raf = 0, frame = 0, drag = null;
function readColors() {
  const cs = getComputedStyle(document.documentElement), v = k => cs.getPropertyValue(k).trim();
  C = { ink: v('--ink'), muted: v('--muted'), line: v('--line'), soft: v('--soft'), plate: v('--plate'), acc: v('--acc') };
}
function view() {
  if (S.zoom && zoomable()) {
    const lo = Math.min(S.sweep.from, S.sweep.to), hi = Math.max(S.sweep.from, S.sweep.to), m = 2 ** (1 / 6);
    return [Math.max(FMIN, lo / m), Math.min(24000, hi * m)];
  }
  return [VMIN, VMAX];
}
function fitCanvas(el, ctx) {
  const W = el.clientWidth, H = el.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (!W || !H) return null;
  if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) { el.width = Math.round(W * dpr); el.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  return [W, H];
}
function linePath(fs, ds, X, Y) {
  g.beginPath();
  for (let i = 0; i < fs.length; i++) { const x = X(fs[i]), y = Y(ds[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); }
}
function render() {
  const size = fitCanvas(cv, g); if (!size) return;
  const [W, H] = size, [v0, v1] = view(), narrow = W < 520;
  const sweeping = A.sw && A.sw.mic;
  const spec = !sweeping && S.mode === 'listen' && S.held;
  const main = sweeping ? (A.sw.pf.length > 1 ? { f: A.sw.pf, db: A.sw.pd } : null) : S.mode !== 'listen' ? S.response : null;
  const ghost = sweeping ? S.response : S.mode !== 'listen' ? S.ghost : null;
  const curve = spec || main;
  const L = curve ? (narrow ? 38 : 46) : 14, R = 14, T = 26, B = 28, pw = W - L - R, ph = H - T - B, lv = Math.log(v1 / v0);
  const X = f => L + Math.log(f / v0) / lv * pw, F = x => v0 * Math.exp((x - L) / pw * lv);
  geom = { L, pw, X, F };
  g.font = `13px ${SANS}`; g.lineWidth = 1; g.lineJoin = 'round';

  // frequency bands across the top
  g.textAlign = 'center'; g.textBaseline = 'middle';
  BANDS.forEach(([a, b, name], i) => {
    const xa = clamp(X(a), L, L + pw), xb = clamp(X(b), L, L + pw);
    if (xb - xa < 1) return;
    if (i % 2 === 0) { g.fillStyle = C.soft; g.fillRect(xa, T, xb - xa, ph); }
    if (g.measureText(name).width + 10 < xb - xa) { g.fillStyle = C.muted; g.fillText(name, (xa + xb) / 2, T / 2); }
  });

  // level axis
  let Y = null;
  const yTicks = [];
  if (spec) {
    let mx = -200;
    for (let i = 2, e = Math.min(S.held.length, Math.ceil(20000 * S.specN / S.specRate)); i < e; i++) if (S.held[i] > mx) mx = S.held[i];
    const target = Math.ceil((mx + 8) / 10) * 10;
    yTop = yTop == null || !S.listening ? target : yTop + (target - yTop) * 0.15;
    const top = yTop, bot = top - 80;
    Y = v => T + clamp((top - v) / (top - bot), 0, 1) * ph;
    for (let v = Math.floor(top / 20) * 20; v > bot + 4; v -= 20) yTicks.push([v, String(v).replace('-', '−')]);
  } else if (main) {
    const mx = sweeping ? Math.max(...main.db) : main.max, top = mx + 7, bot = mx - 45;
    Y = v => T + clamp((top - v) / (top - bot), 0, 1) * ph;
    for (let k = 0; k <= 40; k += 10) yTicks.push([mx - k, k ? '−' + k : '0']);
  }
  g.textAlign = 'right'; g.fillStyle = C.muted; g.strokeStyle = C.line;
  for (const [v, lab] of yTicks) {
    const y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    g.fillText(lab, L - 6, y);
  }

  // frequency grid and labels
  const ppd = pw / Math.log10(v1 / v0), ticks = [];
  for (let dec = 1; dec <= 10000; dec *= 10) for (let m = 1; m <= 9; m++) {
    const f = dec * m;
    if (f >= v0 && f <= v1) ticks.push({ f, x: Math.round(X(f)) + 0.5, major: m === 1, mid: m === 2 || m === 5 });
  }
  for (const t of ticks) {
    // full-height lines for decades (and 2s and 5s when there is room); short ticks for the rest
    const full = t.major || (t.mid && ppd > 150) || ppd > 430;
    g.strokeStyle = t.major ? C.muted : C.line; g.globalAlpha = t.major ? 0.55 : 1;
    g.beginPath(); g.moveTo(t.x, full ? T : T + ph - 5); g.lineTo(t.x, T + ph + (t.major ? 6 : 3)); g.stroke(); g.globalAlpha = 1;
  }
  const labelled = ticks.filter(t => t.major || (ppd > 150 && t.mid) || ppd > 430);
  const unitAt = Math.max(0, labelled.findIndex(t => t.major));
  let lastR = -Infinity;
  g.textAlign = 'center'; g.textBaseline = 'top';
  labelled.forEach((t, i) => {
    const lab = fmtShort(t.f) + (i === unitAt ? ' Hz' : ''), tw = g.measureText(lab).width;
    if (t.x - tw / 2 < Math.max(lastR + 8, 2) || t.x + tw / 2 > W - 2) return;
    g.fillStyle = t.major ? C.ink : C.muted; g.fillText(lab, t.x, T + ph + 9);
    lastR = t.x + tw / 2;
  });

  // curves
  g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
  if (main) {
    if (ghost) { g.setLineDash([5, 4]); g.strokeStyle = C.muted; g.lineWidth = 1.5; linePath(ghost.f, ghost.db, X, Y); g.stroke(); g.setLineDash([]); }
    linePath(main.f, main.db, X, Y);
    g.lineTo(X(main.f[main.f.length - 1]), T + ph); g.lineTo(X(main.f[0]), T + ph); g.closePath();
    g.globalAlpha = 0.16; g.fillStyle = C.ink; g.fill(); g.globalAlpha = 1;
    linePath(main.f, main.db, X, Y); g.strokeStyle = C.ink; g.lineWidth = 2; g.stroke();
  }
  if (spec) {
    const kf = S.specN / S.specRate, top = S.held.length - 2;
    const col = (arr, x) => {
      const a = F(x) * kf, b = F(x + 1) * kf;
      if (b - a < 1) { const cc = (a + b) / 2, i = clamp(Math.floor(cc), 1, top), fr = clamp(cc - i, 0, 1); return arr[i] + (arr[i + 1] - arr[i]) * fr; }
      let mm = -Infinity;
      for (let i = clamp(Math.floor(a), 1, top), e = clamp(Math.ceil(b), 1, top); i <= e; i++) if (arr[i] > mm) mm = arr[i];
      return mm;
    };
    if (S.spec) {
      g.beginPath(); g.moveTo(L, T + ph);
      for (let x = L; x <= L + pw; x++) g.lineTo(x, Y(col(S.spec, x)));
      g.lineTo(L + pw, T + ph); g.closePath(); g.globalAlpha = 0.2; g.fillStyle = C.ink; g.fill(); g.globalAlpha = 1;
    }
    g.beginPath();
    for (let x = L; x <= L + pw; x++) { const y = Y(col(S.held, x)); x === L ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.strokeStyle = C.ink; g.lineWidth = 1.5; g.stroke();
  }
  g.restore();

  // saved marks
  g.setLineDash([3, 3]); g.strokeStyle = C.muted; g.lineWidth = 1;
  for (const m of S.marks) { if (m.f < v0 || m.f > v1) continue; const x = Math.round(X(m.f)) + 0.5; g.beginPath(); g.moveTo(x, T + 6); g.lineTo(x, T + ph); g.stroke(); }
  g.setLineDash([]); g.fillStyle = C.ink;
  for (const m of S.marks) { if (m.f < v0 || m.f > v1) continue; const x = X(m.f); g.beginPath(); g.moveTo(x - 5, T); g.lineTo(x + 5, T); g.lineTo(x, T + 7); g.closePath(); g.fill(); }

  // peaks
  const pk = spec ? S.lpeaks : (!sweeping && main ? S.peaks : []);
  g.font = `600 13px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'bottom';
  let lastLab = -Infinity;
  for (const p of [...pk].sort((a, b) => a.f - b.f)) {
    if (p.f < v0 || p.f > v1) continue;
    const x = X(p.f), y = Y(p.db);
    g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fillStyle = C.acc; g.fill(); g.lineWidth = 2; g.strokeStyle = C.plate; g.stroke();
    const lab = fmtShort(p.f) + ' Hz', tw = g.measureText(lab).width, above = y - 8 >= T + 15;
    // above the dot when there is room, otherwise beside it
    const lx = above ? x - tw / 2 : x + 9, ly = above ? y - 8 : y + 6;
    if (lx < lastLab + 6 || lx < 2 || lx + tw > W - 2) continue;
    g.textAlign = 'left'; g.lineWidth = 4; g.strokeStyle = C.plate; g.strokeText(lab, lx, ly); g.fillStyle = C.ink; g.fillText(lab, lx, ly);
    lastLab = lx + tw;
  }

  // pointer
  const pf = A.sw ? A.sw.now : S.freq, px = X(pf);
  g.fillStyle = C.acc; g.strokeStyle = C.acc;
  if (px < L - 1 || px > L + pw + 1) {
    const left = px < L, ex = left ? L : L + pw, d = left ? -1 : 1, my = T + ph / 2;
    g.beginPath(); g.moveTo(ex + d * 10, my); g.lineTo(ex, my - 8); g.lineTo(ex, my + 8); g.closePath(); g.fill();
  } else {
    if (S.playing || A.sw) { g.globalAlpha = 0.18; g.fillRect(px - 5, T, 10, ph); g.globalAlpha = 1; }
    g.lineWidth = 2; g.beginPath(); g.moveTo(px, T); g.lineTo(px, T + ph); g.stroke();
    g.beginPath(); g.moveTo(px - 7, T - 7); g.lineTo(px + 7, T - 7); g.lineTo(px, T + 2); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(px - 7, T + ph + 1); g.lineTo(px + 7, T + ph + 1); g.lineTo(px, T + ph - 8); g.closePath(); g.fill();
  }
}
function shape(w, p) {
  p %= 1;
  if (w === 'square') return p < 0.5 ? 1 : -1;
  if (w === 'triangle') return 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5);
  if (w === 'sawtooth') return 2 * ((p + 0.5) % 1) - 1;
  return Math.sin(2 * Math.PI * p);
}
function drawScope() {
  const size = fitCanvas(sc, sg); if (!size) return;
  const [W, H] = size, amp = H / 2 - 4;
  sg.strokeStyle = 'rgba(255,255,255,.14)'; sg.lineWidth = 1;
  sg.beginPath(); sg.moveTo(0, Math.round(H / 2) + 0.5); sg.lineTo(W, Math.round(H / 2) + 0.5); sg.stroke();
  sg.strokeStyle = '#f3f3f3'; sg.lineWidth = 1.75; sg.lineJoin = 'round'; sg.beginPath();
  if ((S.playing || A.sw) && A.scope && !reduce.matches) {
    const n = A.scope.fftSize;
    if (!sbuf) sbuf = new Float32Array(n);
    A.scope.getFloatTimeDomainData(sbuf);
    const f = A.sw ? A.sw.now : S.freq, span = clamp(Math.round(A.ctx.sampleRate * 3 / f), 24, n / 2);
    let s0 = 0, mx = 1e-4;
    for (let i = 1; i < n - span; i++) if (sbuf[i - 1] < 0 && sbuf[i] >= 0) { s0 = i; break; }
    for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(sbuf[i]));
    for (let i = 0; i < span; i++) { const x = i / (span - 1) * W, y = H / 2 - sbuf[s0 + i] / mx * amp; i ? sg.lineTo(x, y) : sg.moveTo(x, y); }
  } else {
    for (let i = 0; i <= 200; i++) { const y = H / 2 - shape(S.wave, i / 100) * amp * 0.9; i ? sg.lineTo(i / 200 * W, y) : sg.moveTo(0, y); }
  }
  sg.stroke();
}
const busy = () => S.playing || !!A.sw || S.listening || !!drag;
function kick() { if (!raf) raf = requestAnimationFrame(tick); }
function tick() {
  raf = 0; frame++;
  const sw = A.sw;
  if (sw) {
    const c = A.ctx, t = c.currentTime, ta = t - (c.outputLatency || 0) - (c.baseLatency || 0);
    sw.now = sweepAt(sw, ta);
    $('swFill').style.width = (clamp((ta - sw.t0) / sw.dur, 0, 1) * 100).toFixed(1) + '%';
    $('swNow').textContent = `${fmtHz(sw.now)} Hz`;
    showFreq(sw.now);
    if (sw.mic && M.stream && t > sw.t0) measure(sw, t);
  }
  if (S.listening && M.stream) listenFrame();
  render(); drawScope();
  if (busy()) kick();
}

// ---------- events ----------
$('play').onclick = togglePlay;
$('miniPlay').onclick = togglePlay;
$('vol').oninput = e => {
  S.vol = +e.target.value; volUI(); store.set('vol', S.vol);
  if (A.ctx) glide(A.master.gain, volGain(), 0.03);
};
$('wave').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  S.wave = b.dataset.v; save('wave'); setSeg('wave', S.wave);
  if (A.osc) { A.osc.type = S.wave; glide(A.env.gain, TRIM[S.wave], 0.01); }
  if (A.sw) A.sw.osc.type = S.wave;
  kick();
};
$('chan').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  S.chan = b.dataset.v; save('chan'); setSeg('chan', S.chan);
  if (A.pan) glide(A.pan.pan, PAN[S.chan], 0.02);
};
$('zoom').onclick = () => { S.zoom = !S.zoom; save('zoom'); legend(); kick(); };
for (const t of $$('[role=tab]')) t.onclick = () => setMode(t.dataset.m);
document.querySelector('[role=tablist]').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const tabs = $$('[role=tab]'), i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  next.focus(); setMode(next.dataset.m); e.preventDefault();
});

// tone panel
function applyFreqInput() {
  const f = parseFreq($('freqIn').value);
  if (isFinite(f) && f >= FMIN && f <= FMAX) setFreq(f);
  else { status('Type a frequency from 1 to 20,000 Hz, like 440, 1.5k or A4.'); $('freqIn').value = plain(S.freq); }
}
$('freqIn').addEventListener('change', applyFreqInput);
$('freqIn').addEventListener('keydown', e => { if (e.key === 'Enter') { applyFreqInput(); e.target.blur(); } });
$('saveTone').onclick = () => addMark(S.freq, 'Tone');
$('nudge').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const op = b.dataset.op;
  setFreq(op === 'half' ? S.freq / 2 : op === 'double' ? S.freq * 2 : S.freq + parseFloat(op));
};
const fine = $('fine');
let fd = null, fineOff = 0, fineTimer = 0;
function fineShow(cents, dx) {
  fine.style.backgroundPosition = `${fineOff + dx}px 100%, ${fineOff + dx}px 0`;
  fine.setAttribute('aria-valuenow', Math.round(cents));
  $('fineOut').textContent = `${cents < 0 ? '−' : '+'}${Math.abs(cents).toFixed(1)}¢`;
  clearTimeout(fineTimer); fineTimer = setTimeout(() => { $('fineOut').textContent = ''; }, 1500);
}
fine.addEventListener('pointerdown', e => { fd = { x: e.clientX, f: S.freq, id: e.pointerId }; fine.setPointerCapture(e.pointerId); });
fine.addEventListener('pointermove', e => {
  if (!fd || e.pointerId !== fd.id) return;
  const dx = e.clientX - fd.x, cents = dx * 0.5;
  setFreq(fd.f * 2 ** (cents / 1200)); fineShow(cents, dx);
});
const fineEnd = e => { if (fd && e.pointerId === fd.id) { fineOff += e.clientX - fd.x; fd = null; } };
fine.addEventListener('pointerup', fineEnd);
fine.addEventListener('pointercancel', e => { fd = null; });
fine.addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault(); e.stopPropagation();
  const d = e.key === 'ArrowRight' ? 1 : -1;
  setFreq(S.freq * 2 ** (d / 1200)); fineOff += d * 2; fineShow(d, 0);
});
$('presets').innerHTML = PRESETS.map(([f, tag, tip]) => `<button class="chip" type="button" data-f="${f}"${tip ? ` title="${tip}"` : ''}><b>${fmtShort(f)}</b>${tag ? `<span>${tag}</span>` : ''}</button>`).join('');
const chipPlay = e => {
  const b = e.target.closest('[data-f]'); if (!b) return;
  setFreq(+b.dataset.f);
  if (!S.playing) togglePlay();
};
$('presets').onclick = chipPlay;
$('modes').onclick = chipPlay;
function roomInput() {
  const l = parseLen($('rL').value), w = parseLen($('rW').value), h = parseLen($('rH').value);
  S.room.l = isFinite(l) ? l : 0; S.room.w = isFinite(w) ? w : 0; S.room.h = isFinite(h) ? h : 0;
  save('room'); renderModes();
}
for (const id of ['rL', 'rW', 'rH']) $(id).addEventListener('input', roomInput);
$('rUnit').onclick = e => {
  const b = e.target.closest('button'); if (!b || b.dataset.v === S.room.unit) return;
  const k = b.dataset.v === 'ft' ? 3.28084 : 1 / 3.28084;
  S.room.unit = b.dataset.v;
  for (const [id, key] of [['rL', 'l'], ['rW', 'w'], ['rH', 'h']]) { S.room[key] = +(S.room[key] * k).toFixed(2); $(id).value = S.room[key] || ''; }
  setSeg('rUnit', S.room.unit); save('room'); renderModes(); showFreq(A.sw ? A.sw.now : S.freq);
};

// sweep panel
for (const id of ['swFrom', 'swTo', 'swDur']) $(id).addEventListener('change', () => { if (readSweep()) { renderPeaks(); kick(); } });
$('swCurve').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.sweep.curve = b.dataset.v; setSeg('swCurve', b.dataset.v); save('sweep'); };
$('swPresets').innerHTML = SWEEPS.map(([name, a, b, d]) => `<button class="chip" type="button" data-a="${a}" data-b="${b}" data-d="${d}"><b>${fmtShort(a)}–${fmtShort(b)}</b><span>${name}</span></button>`).join('')
  + '<button class="chip" type="button" data-around="1"><b>±½ oct</b><span>around the tone</span></button>';
$('swPresets').onclick = e => {
  const b = e.target.closest('button'); if (!b || A.sw) return;
  let a, z, d;
  if (b.dataset.around) { a = +(S.freq / Math.SQRT2).toPrecision(3); z = +(S.freq * Math.SQRT2).toPrecision(3); d = 20; }
  else { a = +b.dataset.a; z = +b.dataset.b; d = +b.dataset.d; }
  $('swFrom').value = clamp(a, FMIN, FMAX); $('swTo').value = clamp(z, FMIN, FMAX); $('swDur').value = d;
  if (readSweep()) kick();
};
$('swMic').onchange = e => { S.sweep.mic = e.target.checked; save('sweep'); renderPeaks(); };
$('swGo').onclick = () => (A.sw ? stopSweep() : startSweep());
$('swMark').onclick = () => { if (A.sw) addMark(A.sw.now, 'Sweep'); };
$('clearResp').onclick = () => { S.response = S.ghost = null; S.peaks = []; renderPeaks(); legend(); kick(); status('Cleared the curves.'); };
const peakClick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.play) { setFreq(+b.dataset.play); if (!S.playing) togglePlay(); }
  if (b.dataset.save) addMark(+b.dataset.save, b.dataset.src);
};
$('peaks').onclick = peakClick;
$('lsPeaks').onclick = peakClick;

// listen panel
$('lsGo').onclick = () => (S.listening ? stopListen() : startListen());
$('lsClear').onclick = () => {
  if (S.listening && S.spec) S.held = Float32Array.from(S.spec);
  else { S.spec = S.held = null; S.specSrc = ''; }
  S.lpeaks = []; renderListen(); legend(); kick();
};
$('lsHold').onchange = e => { S.hold = e.target.checked; save('hold'); legend(); };
$('lsPlay').onclick = () => { const p = S.lpeaks[0]; if (p) { setFreq(p.f); if (!S.playing) togglePlay(); } };
$('lsSave').onclick = () => { const p = S.lpeaks[0]; if (p) addMark(p.f, S.specSrc ? 'Recording' : 'Listen'); };
$('lsFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) analyzeFile(f); e.target.value = ''; };

// saved list
$('marks').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.del) {
    const i = S.marks.findIndex(m => m.id === b.dataset.del); if (i < 0) return;
    const [gone] = S.marks.splice(i, 1);
    save('marks'); renderMarks(); kick();
    toast(`Removed ${fmtHz(gone.f)} Hz`, () => { S.marks.push(gone); save('marks'); renderMarks(); kick(); });
  } else if (b.dataset.id) {
    const m = S.marks.find(x => x.id === b.dataset.id); if (!m) return;
    setFreq(m.f); if (!S.playing) togglePlay();
  }
});
$('marks').addEventListener('input', e => {
  const m = e.target.dataset.id && S.marks.find(x => x.id === e.target.dataset.id); if (!m) return;
  m.note = e.target.value; clearTimeout(noteTimer); noteTimer = setTimeout(() => save('marks'), 400);
});
$('mkCopy').onclick = async () => {
  const txt = [...S.marks].sort((a, b) => a.f - b.f).map(m => [`${fmtHz(m.f)} Hz`, noteOf(m.f), m.src, m.note].filter(Boolean).join('\t')).join('\n');
  try { await navigator.clipboard.writeText(txt); status(`Copied ${S.marks.length === 1 ? '1 frequency' : S.marks.length + ' frequencies'}.`); }
  catch { status('Copying is blocked here. Select the list and copy it by hand.'); }
};
$('toastUndo').onclick = () => { if (undoFn) undoFn(); undoFn = null; $('toast').hidden = true; };

// dragging along the scale
function freqAtX(x) {
  if (!geom) return NaN;
  for (const p of [...S.marks, ...(S.mode === 'listen' ? S.lpeaks : S.peaks)]) if (Math.abs(geom.X(p.f) - x) <= 8) return p.f;
  return +geom.F(clamp(x, geom.L, geom.L + geom.pw)).toPrecision(3);
}
cv.addEventListener('pointerdown', e => {
  if (A.sw || !geom) return;
  const x = e.clientX - cv.getBoundingClientRect().left;
  if (x < geom.L - 8 || x > geom.L + geom.pw + 8) return;
  drag = { id: e.pointerId, x0: e.clientX, live: e.pointerType === 'mouse' };
  cv.setPointerCapture(e.pointerId);
  if (drag.live) setFreq(freqAtX(x));
});
cv.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.live && Math.abs(e.clientX - drag.x0) < 4) return;
  drag.live = true;
  setFreq(freqAtX(e.clientX - cv.getBoundingClientRect().left));
});
cv.addEventListener('pointerup', e => {
  if (!drag || e.pointerId !== drag.id) return;
  setFreq(freqAtX(e.clientX - cv.getBoundingClientRect().left)); drag = null;
});
cv.addEventListener('pointercancel', () => { drag = null; });

// keyboard
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target, k = e.key;
  if (t.closest && t.closest('input, textarea, select, [contenteditable]')) return;
  if (k === ' ') {
    if (t.closest && t.closest('button, label, [role=slider]')) return;
    e.preventDefault();
    if (S.mode === 'sweep') { A.sw ? stopSweep() : startSweep(); } else togglePlay();
  } else if (k === 'ArrowRight' || k === 'ArrowLeft') {
    if (t.closest && t.closest('[role=tablist]')) return;
    e.preventDefault(); setFreq(S.freq + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1));
  } else if (k === 'ArrowUp' || k === 'ArrowDown') {
    e.preventDefault(); setFreq(S.freq * 2 ** ((k === 'ArrowUp' ? 1 : -1) / 12));
  } else if (k === '.' || k === ',') setFreq(S.freq + (k === '.' ? 0.1 : -0.1));
  else if (k === 'm' || k === 'M') markNow();
});

// slim readout once the big one scrolls away
const lcdWatch = new IntersectionObserver(([en]) => { $('mini').hidden = en.isIntersecting || en.boundingClientRect.top > 0; });
lcdWatch.observe($('lcd'));
const sizeWatch = new ResizeObserver(() => kick());
sizeWatch.observe($('fig')); sizeWatch.observe(sc);
const themeWatch = new MutationObserver(() => { readColors(); kick(); });
themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
if (darkQuery.addEventListener) darkQuery.addEventListener('change', () => { readColors(); kick(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && A.ctx && A.ctx.state !== 'running' && (S.playing || A.sw)) A.ctx.resume().catch(() => {});
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(kick);

// ---------- start ----------
readColors();
$('vol').value = S.vol; volUI();
setSeg('wave', S.wave); setSeg('chan', S.chan); setSeg('swCurve', S.sweep.curve); setSeg('rUnit', S.room.unit);
if (!(window.AudioContext && AudioContext.prototype.createStereoPanner)) $('chan').hidden = true;
$('swFrom').value = S.sweep.from; $('swTo').value = S.sweep.to; $('swDur').value = S.sweep.dur;
$('swMic').checked = S.sweep.mic; $('lsHold').checked = S.hold;
$('rL').value = S.room.l || ''; $('rW').value = S.room.w || ''; $('rH').value = S.room.h || '';
if (micBlocked) {
  $('swMicRow').hidden = true; $('swMicHint').hidden = true; $('lsGo').disabled = true;
  micMsg(inFrame ? blockedText : 'This browser cannot use a microphone here. You can still analyze a recording.');
}
showFreq(S.freq); $('freqIn').value = plain(S.freq);
renderModes(); renderMarks(); renderPeaks(); renderListen();
setMode(S.mode); syncPlay(); syncSweep(); syncListen();

// ---------- offline ----------
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function offState(kind, text, note) {
  $('offState').className = 'pill ' + kind; $('offTx').textContent = text;
  if (note) $('offNote').textContent = note;
}
if (installed) $('offHow').hidden = true;
if (inFrame) {
  offState('', 'Not in this preview', 'Claude’s viewer cannot keep apps offline. Open the hosted copy in Safari or Chrome and add it to your home screen.');
} else if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) {
  offState('', 'Needs HTTPS', 'Offline use needs the page served over HTTPS, as on GitHub Pages.');
} else {
  const hadController = !!navigator.serviceWorker.controller;
  offState(hadController ? 'ok' : 'wait', hadController ? 'Ready offline' : 'Saving for offline use…');
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready)
    .then(() => offState('ok', installed ? 'Installed and ready offline' : 'Ready offline'))
    .catch(() => offState('', 'Could not save for offline use', 'Reload once while online to try again.'));
  // When an update finishes installing, reload into it, but never while a tone, sweep or listen is running.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const tryReload = () => { if (!busy() && !sweepStarting) { reloaded = true; location.reload(); } else setTimeout(tryReload, 2000); };
    tryReload();
  });
}
}
