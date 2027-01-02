import { City, clamp, lerp } from './engine.js';
import { FX, COL } from './fx.js';
import { $, esc, icon, toast, countTo, Tags, sheet, closeSheet } from './ui.js';
import { db, save } from './store.js';
import * as D from './data.js';
import { R, META } from './data.js';
import * as M from './model.js';
import * as G from './geo.js';
import * as A from './alerts.js';
import { makeSheets } from './sheets.js';

const mobile = matchMedia('(pointer: coarse)').matches || innerWidth < 700, wide = () => innerWidth >= 760;
const city = window.__city = new City($('#city'), { mobile }), fx = new FX(city), tags = new Tags(city);
const TOOLS = [['radar', 'Radar', 'radar'], ['filter', 'Filter', 'filter'], ['owner', 'Owner', 'owner'], ['capacity', 'Capacity', 'layers'], ['assemble', 'Assemble', 'join'], ['shortlist', 'Shortlist', 'star']];
const LC = ['#b9bec8', '#f0a83c', '#4fc686', '#8f68dd', '#4fc686', '#7cdcee', '#f2c450'];
// --- state ---
export const S = { tool: 'radar', lens: 0, sel: null, timing: false, why: false, f: { cap: 31, type: 0, acre: 0, scope: 'view' }, group: [], near: [], env: null, combined: false, concept: false, links: null, scen: null, list: false };
const CAPS = 31, capK = i => 400 * Math.pow(50000 / 400, i / (CAPS - 1));           // slider steps in $k: $0.4M to $50M, then no cap
const capText = i => i >= CAPS ? 'No cap' : G.money(nice(capK(i))); const nice = v => v >= 10000 ? Math.round(v / 500) * 500 : v >= 1000 ? Math.round(v / 100) * 100 : Math.round(v / 50) * 50;
const nid = id => /^\d+$/.test(id) ? +id : id, tid = (t, i) => t.d.pid[i] || `${t.key}:${i}`;
const sets = { saved: new Set(), links: new Set(), group: new Set() };

// --- matching ---
const timingIds = new Set(); const refreshTimed = () => { timingIds.clear(); for (const id of Object.keys(db.titles)) if (M.userTiming(id)) timingIds.add(nid(id)); };
const lensOf = (lens, id) => timingIds.size && timingIds.has(id) ? lens | 1 | (lens >> 4 ? 0 : 16) : lens;
const typeOk = (k, use, sig) => !k || M.types[k][1](use, sig);
function fits(f, lens, use, sig, mid, area) { return lens > 0 && (!S.lens || (lens >> (S.lens - 1)) & 1) && typeOk(f.type, use, sig) && area >= f.acre * G.AC && (f.cap >= CAPS || (mid > 0 && mid <= nice(capK(f.cap)))); }
function matchRow(f, i) { const s = f.scope; if (s !== 'view' && s !== 'all' && META.munis[R.muni[i]] !== s) return false; const keep = S.lens; S.lens = f.lens ?? keep; const ok = fits(f, lensOf(R.lens[i], R.pid[i]), R.use[i], R.sig[i], (R.lo[i] + R.hi[i]) / 2, R.area[i]); S.lens = keep; return ok; }
const inGroup = (s, t, i) => s.size && s.has(tid(t, i));
city.painter = (t, i) => {
  const d = t.d, lens = lensOf(d.lens[i], d.pid[i]), me = S.sel && tid(t, i) === nid(S.sel.id);
  if (S.concept && inGroup(sets.group, t, i)) return [7, 1, 0, 0];
  switch (S.tool) {
    case 'filter': return fits(S.f, lens, d.use[i], d.sig[i], (d.lo[i] + d.hi[i]) / 2, d.ar2[i]) ? [4, 1, 0, 0] : null;
    case 'owner': return inGroup(sets.links, t, i) || me ? [6, 1, 0, 0] : [0, 0, .45, 0];
    case 'capacity': case 'assemble': return null;
    case 'shortlist': return inGroup(sets.saved, t, i) ? [6, 1, 0, 0] : null;
  }
  if (S.sel && !S.timing) return me ? [5, 1, 0, 0] : null;
  const k = S.lens || lens >> 4; if (!lens || (S.lens && !((lens >> (S.lens - 1)) & 1))) return null; return [k, 1, 0, k === 1 && d.sig[i] & 30 ? 1 : 0];
};
function classes() { fx.classes(i => { const lens = lensOf(R.lens[i], R.pid[i]); if (S.tool === 'filter') return matchRow({ ...S.f, scope: S.f.scope }, i) ? 4 : 0; if (S.tool === 'shortlist') return sets.saved.has(R.pid[i]) ? 6 : 0; if (S.tool === 'owner') return 0; return S.lens ? ((lens >> (S.lens - 1)) & 1 ? S.lens : 0) : lens >> 4; }); }

// --- what is on screen ---
function viewPoly() { const h = city.h, w = city.w, lim = city.view.dist * 5, at = (x, y0) => { for (let y = y0; y < h; y += 24) { const g = city.ground(x, y); if (g && Math.hypot(g.x - city.view.x, g.z - city.view.z) < lim) return [g.x, -g.z]; } return [city.view.x, -city.view.z]; }; const top = S.tool === 'radar' || S.tool === 'filter' ? 90 : 70, b = h - ($('#dock').offsetHeight || 40); return [at(0, top), at(w / 2, top), at(w, top), at(w, b), at(0, b)]; }
function inView(poly) { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } const out = []; for (let i = 0; i < R.n; i++) { const x = R.x[i] * 2.5, y = R.y[i] * 2.5; if (x > x0 && x < x1 && y > y0 && y < y1 && G.inside(poly, x, y)) out.push(i); } return out; }
function lotsIn(poly) { let n = 0; for (const t of city.tiles.values()) if (t.group.visible) { const X = t.x * 1024, Y = -t.y * 1024; for (let i = 0; i < t.n; i++) if (G.inside(poly, X + t.ctr[i * 3], -(Y + t.ctr[i * 3 + 1]))) n++; } return n; }

// --- header, legend, disclosure ---
const COUNT = ['signal matches', 'timing signals', 'land signals', 'capacity signals'];
const LEG = () => { const t = S.tool, k = (c, x) => `<span><i style="background:${c}"></i>${x}</span>`, g = '#4b515c';
  if (t === 'filter') return k(LC[4], S.f.cap < CAPS ? 'Within cap' : 'Match') + k(g, S.f.cap < CAPS ? 'Outside cap' : 'No match'); if (t === 'owner') return k(LC[6], 'Same recorded owner'); if (t === 'shortlist') return k(LC[6], 'Saved');
  if (t === 'assemble' && S.concept) return k('#f2c450', 'Added area') + k('#c9733a', 'Concept'); if (t === 'assemble' && S.combined) return k(LC[3], 'Modeled envelope') + k('#f2c450', 'Added area'); if (t === 'capacity' || t === 'assemble') return k(LC[3], 'Modeled envelope') + k('#f0703c', 'Separation');
  if (S.sel && !S.timing) return k(LC[5], 'Selected parcel'); return [k(LC[1], 'Timing') + k(LC[2], 'Land') + k(LC[3], 'Capacity'), k(LC[1], 'Timing signal') + k(g, 'No signal'), k(LC[2], 'Unused surface') + k(g, 'Footprint'), k(LC[3], 'Modeled air space') + k(g, 'Existing')][S.lens]; };
const PILL = () => { const t = S.tool; if (t === 'filter') return S.f.scope === 'Vancouver' ? `From the ${META.roll} assessment roll` : 'Estimated range · not an appraisal'; if (t === 'owner') return 'Public land and your title records only'; if (t === 'shortlist') return 'Research leads · needs verification';
  if (t === 'assemble' && S.concept) return 'Illustrative massing · not approved'; if ((t === 'capacity' || t === 'assemble') && S.env) return `${S.env.floors} floors · ${S.env.inset} ft assumed setback · conceptual`; if (t === 'capacity' || t === 'assemble') return 'Conceptual · check zoning with the city'; return ['Signals, not seller intent', 'Potential pressure · signals only', 'Measured from map data · check the site', 'Screening signals · not approvals'][S.sel && !S.timing ? 0 : S.lens]; };
let lastCount = ''; function count(n, label, col) { const b = $('#count b'), s = $('#count span'); if (label !== lastCount) { s.textContent = label; lastCount = label; } b.style.color = col || ''; countTo(b, n, v => G.int(v), 500); }
function hud() {
  $('#legend .keys').innerHTML = LEG(); $('#pill').textContent = PILL(); for (const b of $('#lens').children) b.setAttribute('aria-pressed', S.tool === 'radar' || S.tool === 'filter' ? +b.dataset.k === S.lens : false);
  for (const b of $('#rail').children) b.setAttribute('aria-pressed', b.dataset.k === S.tool); $('#rail').classList.toggle('slim', !wide() && (S.concept || (!!S.sel && S.tool === 'radar')));
  const ns = Object.keys(db.saved).length + db.scenarios.length, q = $('#rail [data-k=shortlist] .badge'); q.hidden = !ns; q.textContent = ns; const un = A.unread(), bb = $('#bell .badge'); bb.hidden = !un; bb.textContent = un; measure(true);
}
let lastMeasure = 0, lastKey = '', tileRev = 0; city.on('tile', () => tileRev++);
function measure(force) {
  const v = city.view, key = [v.x | 0, v.z | 0, v.dist | 0, v.az.toFixed(2), v.tilt.toFixed(2), city.tiles.size, tileRev].join(); if (!force && key === lastKey) return; lastKey = key; const poly = viewPoly(), ids = inView(poly); S.inview = ids;
  const near = v.dist < 4600, n = near ? lotsIn(poly) : 0; $('#legend .n').textContent = near ? `${G.int(n)} in view` : `${(v.dist * .55 / 1000).toFixed(0)} km view`;
  const a = city.ground(city.w / 2 - 40, city.h * .62), b = city.ground(city.w / 2 + 40, city.h * .62); if (a && b) { const ftpx = Math.hypot(a.x - b.x, a.z - b.z) * G.FT / 80, target = ftpx * (wide() ? 74 : 50), steps = [10, 25, 50, 100, 200, 300, 500, 1000, 2000, 2640, 5280, 10560, 26400, 52800]; let s = steps[0]; for (const q of steps) if (q <= target) s = q; $('#legend .bar i').style.cssText = `display:block;width:${(s / ftpx).toFixed(0)}px`; $('#legend .u').textContent = s >= 2640 ? `${s / 5280 < 1 ? '½' : s / 5280} mi` : `${s} ft`; }
  if (S.scanning) return; const t = S.tool;
  if (t === 'filter') filterCounts(); else if (t === 'owner') count(S.links ? S.links.length + 1 : S.sel ? 1 : 0, S.links ? 'linked parcels' : 'selected', LC[6]); else if (t === 'capacity' || t === 'assemble') count(S.group.length, S.group.length === 1 ? 'parcel' : 'parcels', LC[5]); else if (t === 'shortlist') { const k = Object.keys(db.saved).length + db.scenarios.length; count(k, k === 1 ? 'saved item' : 'saved items', LC[6]); }
  else if (S.sel && !S.timing) count(1, 'selected', LC[5]); else { let c = 0; for (const i of ids) { const l = lensOf(R.lens[i], R.pid[i]); if (!S.lens || (l >> (S.lens - 1)) & 1) c++; } count(c, COUNT[S.lens], S.lens ? LC[S.lens] : LC[6]); }
}

// --- modes ---
const U = city.u;
function look({ mood = 0, dusk = 0, air = 0, hatch = 0, dim = 0, icon: ic = 0, lens = 0 } = {}, ms = 800) { fx.uni('uMood', mood, ms); fx.uni('uDusk', dusk, ms); fx.uni('uAir', air, ms * .7); fx.uni('uHatch', hatch, ms * .7); fx.uni('uDim', dim, ms * .7); U.uIcon.value = ic; U.uLens.value = lens; }
function pop(ms = 700) { U.uPop.value = .15; fx.uni('uPop', 1, ms); }
function frameOn(c, dist, o = {}) { return city.fly({ x: c[0], z: -c[1], dist, lift: 0, ...o }, o.ms || 1300); }
function offset() { const dock = $('#dock').offsetHeight || 60, c = $('#card'), cb = S.sel && S.tool === 'radar' && !c.hidden ? c.getBoundingClientRect().bottom : 0, y = wide() ? -dock * .18 : cb ? clamp((cb + city.h - dock) / 2 - city.h / 2, 40, city.h * .25) : -(dock - 60) * .42 + 24; const x = wide() && S.sel && S.tool === 'radar' ? -90 : 0; city.offTo = { x, y }; }
city.off = { x: 0, y: 0 }; city.on('frame', dt => { const o = city.offTo; if (o) { const k = 1 - Math.exp(-dt / 220); city.off.x = lerp(city.off.x, o.x, k); city.off.y = lerp(city.off.y, o.y, k); } });
const size = l => Math.sqrt(l.area);
function repaint(ms) { city.repaint(); classes(); if (ms !== 0) pop(ms); }

function setTool(k, keep) {
  if (S.tool === 'radar' && k === 'radar' && !S.sel && !keep) return scan();
  const was = S.tool; clearOwner(); S.tool = k; S.links = null; S.scen = null; S.combined = S.concept = false; sets.links.clear(); sets.group.clear(); fx.clearAll(); for (const n of ['price', 'owner', 'env', 'star', 'listed']) tags.clear(n); S.near = []; S.env = null; if (k !== 'capacity' && k !== 'assemble') S.group = [];
  if (k === 'radar') { if (was !== 'radar' && !keep) deselect(true); enterRadar(); } else { hideCard(); S.timing = false; if (k === 'filter') enterFilter(); if (k === 'owner') enterOwner(); if (k === 'capacity' || k === 'assemble') enterGroup(was); if (k === 'shortlist') enterShortlist(); }
  hud(); offset();
}
function setLens(k) { S.lens = k; if (S.tool !== 'radar' && S.tool !== 'filter') { S.tool = 'radar'; setTool('radar'); return; } if (S.tool === 'filter') { repaint(); panelFilter(); hud(); return; } deselect(true); enterRadar(); hud(); const few = k && (S.inview || []).filter(i => (lensOf(R.lens[i], R.pid[i]) >> (k - 1)) & 1).length < 6, d = few ? clamp(city.view.dist * 1.9, 900, 2600) : city.view.dist; if (k === 2 && city.view.tilt > .5) city.fly({ tilt: .32, dist: d }, 1200); else if (k !== 2 && (city.view.tilt < .45 || few)) city.fly({ tilt: Math.max(.9, city.view.tilt), dist: d }, 1000); }
function enterRadar() { const L = S.lens; panel(null); look({ air: L === 3 ? 1 : 0, hatch: L === 2 ? 1 : 0, icon: L === 1 ? 1 : 0, lens: L }); repaint(); if (L === 1) marketed(); offset(); }
async function scan(ms = 2600) {
  if (S.scanning) return; S.scanning = true; U.uPop.value = 1; repaint(0); measure(true); const ids = S.inview || [], pts = ids.filter(i => !S.lens || (lensOf(R.lens[i], R.pid[i]) >> (S.lens - 1)) & 1), b = $('#count b'); b.dataset.v = 0; $('#count span').textContent = lastCount = COUNT[S.lens]; b.style.color = S.lens ? LC[S.lens] : LC[6]; b.textContent = 0;
  await fx.scan(ms, (t, hit) => { let n = 0; for (const i of pts) if (hit(R.x[i] * 2.5, -R.y[i] * 2.5)) n++; b.textContent = G.int(n); b.dataset.v = n; }); S.scanning = false; measure(true);
}
function marketed() { const L = []; for (const t of city.tiles.values()) { const d = t.d; for (let i = 0; i < t.n; i++) if (M.has(d.sig[i], 'listed') && Math.hypot(t.x * 1024 + t.ctr[i * 3] - city.view.x, -t.y * 1024 + t.ctr[i * 3 + 1] - city.view.z) < city.view.dist * 1.2) L.push({ x: t.x * 1024 + t.ctr[i * 3], y: -(-t.y * 1024 + t.ctr[i * 3 + 1]), h: t.ctr[i * 3 + 2], cls: 'grey', html: 'Known marketed<small>Excluded from radar</small>' }); } city.view.dist < 1100 ? tags.set('listed', L.slice(0, 4)) : tags.clear('listed'); }

// --- selection ---
async function select(l, { fly = true, full = false } = {}) {
  S.sel = l; S.why = false; const t = S.tool; if (t === 'owner') return setTool('owner'); if (t === 'capacity' || t === 'assemble') { S.group = [l]; return setTool(t); } if (t !== 'radar') { S.tool = 'radar'; panel(null); for (const n of ['price', 'star', 'owner', 'env']) tags.clear(n); fx.clearAll(); }
  S.timing = S.lens === 1 && !full && (lensOf(l.lens, l.pid) & 1) > 0; show(); if (fly) { await frameOn(l.c, clamp(size(l) * 7.5, 190, 1100), { tilt: clamp(city.view.tilt, .86, 1.06), ms: 1200 }); if (S.sel === l) paintNames(l); } else paintNames(l); db.view = { ...city.view }; save();
}
function show() {
  const l = S.sel; fx.clearAll(); tags.clear('listed'); city.focus = { x: l.c[0], z: -l.c[1] }; if (S.timing) { look({ icon: 1, lens: 1 }); repaint(0); U.uPop.value = 1; } else { U.uFocusR.value = 60; look({ mood: 1, lens: -1 }); fx.to(() => 60, v => U.uFocusR.value = v, clamp(size(l) * 16, 700, 3000), 1500); repaint(0); U.uPop.value = 1; }
  fx.outline('lot', [l.poly], l.c, COL.cyan); if (!S.timing) fx.building('roof', l, COL.cyan); card(); hud(); offset();
}
function paintNames(l) { fx.groundText('name', l, `${l.short.toUpperCase()} · ${G.acres(l.area)} AC`); fx.groundText('dim', l, L => `${Math.round(L * G.FT)} FT`, { edge: 1, a: .8 }); }
function deselect(quiet) { if (!S.sel) return; S.sel = null; S.timing = false; hideCard(); fx.clearAll(); if (!quiet) { enterRadar(); hud(); } }
function hideCard() { $('#card').hidden = true; leader(null); }

let leadTo = null; function leader(l) { leadTo = l; $('#leader').style.display = l ? '' : 'none'; }
city.on('frame', () => { const l = leadTo; if (!l) return; const c = $('#card').getBoundingClientRect(), p = city.project(l.mc[0], l.top + .5, -l.mc[1]), x0 = clamp(p.x, c.left + 14, c.right - 14), y0 = c.bottom, ok = p.on && p.y > y0 + 6; const s = $('#leader'); s.style.visibility = ok ? '' : 'hidden'; if (ok) { s.firstChild.setAttribute('d', `M${x0} ${y0}L${p.x} ${p.y}`); s.lastChild.setAttribute('cx', p.x); s.lastChild.setAttribute('cy', p.y); } });

const LIST = { check: 'Check ›', clear: 'No listing found', listed: 'Listed for sale' };
async function card() {
  const l = S.sel, e = $('#card'), own = M.ownerOf(l), rs = await M.reasons(l); if (S.sel !== l || S.tool !== 'radar') return; const t = db.titles[l.id], ls = db.listing[l.id], saved = !!db.saved[l.id]; e.hidden = false; e.classList.toggle('amber', S.timing); leader(S.timing ? null : l);
  if (S.timing) {
    const h = M.held(t), m = M.maturity(t), tr = rs.filter(r => r[0] === 1);
    e.innerHTML = `<button class="hd" data-a="full"><b>${esc(l.name)}</b></button><div class="mu">${esc(l.muni)}</div>
      <div class="row"><span>Ownership</span><b>${t?.acquired ? `${Math.floor(h)} years` : 'Title needed'}</b></div><div class="row"><span>Loan maturity</span><b>${m ? `~${m.months} mo` : 'Title needed'}</b></div>
      ${tr.slice(0, 2).map(r => `<div class="row"><span style="text-align:left;color:var(--ink);font-weight:600">${esc(r[1])}</span></div>`).join('')}
      <button class="row btn" data-a="listing"><span>Listing status</span><b>${ls ? LIST[ls.s] : LIST.check}</b></button><div class="acts"><button data-a="title">${icon('file')}Title</button><button data-a="full">Open ›</button></div>`;
  } else {
    const bld = l.gfa > 30;
    e.innerHTML = `<div class="hd"><b>${esc(l.name)}</b><span>${G.acres(l.area)} AC SITE</span></div><div class="mu">${esc(l.muni)} · ${M.USE[l.use]}</div>
      <span class="lab">${bld ? 'Building area (est.)' : 'Site area'}</span><div class="big"><span id="ba"></span> SF</div><span class="lab">${l.vs === 1 ? `Range around ${META.roll} assessment` : 'Estimated range'}</span><div class="mid">${G.range(l.lo, l.hi)}</div>
      <button class="ent" data-a="owner"><span class="lab">Recorded owner ›</span>${own ? esc(own.name) : 'Title search needed'}</button>
      <button class="why" aria-expanded="${S.why}" data-a="why">${rs.length ? 'Why flagged?' : 'No signals'}${icon('down')}</button>
      <ul class="rs" ${S.why ? '' : 'hidden'}>${rs.map(r => `<li class="l${r[0]}">${esc(r[1])}</li>`).join('')}${M.notes(l).map(n => `<li class="l0" style="font-weight:600">${esc(n)}</li>`).join('')}${rs.length || M.notes(l).length ? '' : '<li class="l0">Nothing in the public records stands out.</li>'}</ul>
      <div class="acts"><button data-a="save" class="${saved ? 'on' : ''}" aria-pressed="${saved}">${icon('star')}${saved ? 'Saved' : 'Save'}</button><button data-a="more">${icon('file')}Full file</button></div>`;
    offset(); countTo($('#ba'), (bld ? l.gfa : l.area) * G.SF, v => G.int(Math.round(v / 10) * 10), 900);
  }
}
$('#card').onclick = ev => { const a = ev.target.closest('[data-a]')?.dataset.a, l = S.sel; if (!a || !l) return; if (a === 'why') { S.why = !S.why; $('.why').setAttribute('aria-expanded', S.why); $('.rs').hidden = !S.why; offset(); } if (a === 'full') { S.timing = false; show(); paintNames(l); } if (a === 'save') toggleSave(l); if (a === 'more') sh.property(l); if (a === 'owner') setTool('owner'); if (a === 'title') sh.title(l); if (a === 'listing') sh.listing(l); };

// --- shortlist actions ---
export function syncSaved() { sets.saved = new Set([...Object.keys(db.saved), ...db.scenarios.flatMap(s => s.lots.map(l => l.id))].map(nid)); }
export function toggleSave(l, on) { const id = l.id; if (db.saved[id] && on !== true) { delete db.saved[id]; toast('Removed from shortlist'); } else if (!db.saved[id]) { db.saved[id] = { name: l.name, muni: l.muni, key: l.key, i: l.i, c: l.c, area: l.area, lo: l.lo, hi: l.hi, lens: l.lens, at: Date.now(), status: 'Needs verification', snap: A.snap(l) }; toast('Saved to shortlist'); } save(); syncSaved(); if (S.sel && S.tool === 'radar') card(); if (S.tool === 'shortlist') enterShortlist(false); hud(); }

// --- panels ---
function panel(html) { const p = $('#panel'); p.hidden = html == null; if (html != null) p.innerHTML = html; $('#dock').style.zIndex = ''; offset(); return p; }

// Filter
let hist = [];
function enterFilter() { deselect(true); S.sel = null; look({ lens: 4 }); panelFilter(); repaint(); if (city.view.tilt < .6) city.fly({ tilt: .9 }, 900); }
function scopeIds() { return S.f.scope === 'view' ? S.inview || [] : S.f.scope === 'all' ? [...Array(R.n).keys()] : [...Array(R.n).keys()].filter(i => META.munis[R.muni[i]] === S.f.scope); }
function panelFilter() {
  const cities = [...new Set(R.muni)].map(m => META.munis[m]).filter(m => m !== 'Other').sort(), f = S.f;
  const p = panel(`<div class="fh"><div><span class="n" data-v="0">0</span> <span class="of"></span></div><div><span>Price cap</span><span class="cap"></span></div></div>
    <div class="hist" role="slider" tabindex="0" aria-label="Price cap" aria-valuemin="0" aria-valuemax="${CAPS}"><div class="bars">${'<i></i>'.repeat(CAPS)}</div><div class="track"><i></i></div><div class="knob"></div></div><div class="ends"><span>$0.4M</span><span>Estimated range · purchase only</span><span>$50M+</span></div>
    <div class="sel3"><select aria-label="Area"><option value="view">In view</option><option value="all">Whole region</option>${cities.map(c => `<option ${f.scope === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><select aria-label="Property type">${M.types.map((t, i) => `<option value="${i}" ${f.type === i ? 'selected' : ''}>${t[0]}</option>`).join('')}</select><select aria-label="Site size">${[[0, 'Any size'], [.15, '0.15+ ac'], [.25, '0.25+ ac'], [.5, '0.5+ ac'], [1, '1+ ac'], [2, '2+ ac'], [5, '5+ ac']].map(a => `<option value="${a[0]}" ${f.acre === a[0] ? 'selected' : ''}>${a[1]}</option>`).join('')}</select></div><div class="acts"><button style="background:var(--wine)" data-a="list">${icon('list')}Ranked list</button><button data-a="watch">${icon('bell')}Alert me</button></div>`);
  const [sc, ty, ac] = p.querySelectorAll('select'); sc.value = f.scope; sc.onchange = () => { f.scope = sc.value; changed(); if (f.scope !== 'view' && f.scope !== 'all') fitTo(scopeIds()); }; ty.onchange = () => { f.type = +ty.value; changed(); }; ac.onchange = () => { f.acre = +ac.value; changed(); };
  const h = $('.hist', p), at = e => { const r = h.getBoundingClientRect(); setCap(Math.round(clamp((e.clientX - r.left) / r.width, 0, 1) * CAPS)); }; h.onpointerdown = e => { h.setPointerCapture(e.pointerId); at(e); h.onpointermove = at; }; h.onpointerup = h.onpointercancel = () => { h.onpointermove = null; prices(); }; h.onkeydown = e => { const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); setCap(clamp(f.cap + d, 0, CAPS)); prices(); } };
  p.onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'list') sh.results(ranked(), f); if (a === 'watch') sh.watch(f); }; drawCap(); filterCounts(true);
}
function changed() { repaint(400); filterCounts(true); prices(); hud(); }
let capT; function setCap(c) { if (c === S.f.cap) return; S.f.cap = c; drawCap(); city.repaint(); U.uPop.value = 1; filterCounts(); clearTimeout(capT); capT = setTimeout(() => { classes(); $('#legend .keys').innerHTML = LEG(); }, 90); for (const t of tags.sets.get('price') || []) t.el.classList.toggle('off', c < CAPS && t.v > nice(capK(c))); }
function drawCap() { const p = $('#panel'), c = S.f.cap, k = c / CAPS * 100, h = $('.hist', p); if (!h) return; $('.cap', p).textContent = capText(c); $('.track i', p).style.width = k + '%'; $('.knob', p).style.left = k + '%'; h.setAttribute('aria-valuenow', c); h.setAttribute('aria-valuetext', capText(c)); [...$('.bars', p).children].forEach((b, i) => b.classList.toggle('o', i >= c)); }
function filterCounts(rebar) {
  const ids = scopeIds(), f = S.f, H = new Array(CAPS).fill(0); let n = 0, all = 0; for (const i of ids) { const lens = lensOf(R.lens[i], R.pid[i]), mid = (R.lo[i] + R.hi[i]) / 2; if (!fits({ ...f, cap: CAPS }, lens, R.use[i], R.sig[i], mid, R.area[i])) continue; all++; if (mid > 0) H[clamp(Math.round(Math.log(mid / 400) / Math.log(125) * (CAPS - 1)), 0, CAPS - 1)]++; if (f.cap >= CAPS || (mid > 0 && mid <= nice(capK(f.cap)))) n++; }
  const p = $('#panel'), e = $('.n', p); if (!e) return; countTo(e, n, v => G.int(v), 250); $('.of', p).textContent = `of ${G.int(all)} match`; count(n, n === 1 ? 'match' : 'matches', LC[4]); const mx = Math.max(1, ...H); void rebar; [...$('.bars', p).children].forEach((b, i) => b.style.height = (H[i] ? 8 + H[i] / mx * 92 : 3) + '%'); hist = H;
}
function ranked() { const ids = scopeIds().filter(i => matchRow({ ...S.f, scope: 'all' }, i)); return ids.sort((a, b) => R.sc[b] - R.sc[a]); }
function fitTo(ids) { if (!ids.length) return; let x = ids.map(i => R.x[i] * 2.5).sort((a, b) => a - b), y = ids.map(i => R.y[i] * 2.5).sort((a, b) => a - b); const q = (v, p) => v[Math.floor((v.length - 1) * p)], w = Math.max(q(x, .9) - q(x, .1), (q(y, .9) - q(y, .1)) * 1.1, 800); frameOn([q(x, .5), q(y, .5)], clamp(w * (wide() ? 1.3 : 2.2), 900, 24000), { tilt: .7 }); }
function prices() {
  if (S.tool !== 'filter') return tags.clear('price'); if (city.view.dist > 2600) return tags.clear('price'); const out = [], W = city.w, top = 120, bot = city.h - $('#dock').offsetHeight - 20, ids = (S.inview || []).filter(i => matchRow({ ...S.f, scope: 'all' }, i)).sort((a, b) => R.sc[b] - R.sc[a]);
  for (const i of ids) { const t = city.tiles.get(META.tiles[R.tile[i]]); if (!t) continue; const k = R.idx[i], x = t.x * 1024 + t.ctr[k * 3], z = -t.y * 1024 + t.ctr[k * 3 + 1], h = t.ctr[k * 3 + 2], p = city.project(x, h, z); if (!p.on || p.x < (p.y < 420 ? 92 : 34) || p.x > W - (p.y < 340 ? 92 : 34) || p.y < top || p.y > bot) continue; if (out.some(o => Math.abs(o.px - p.x) < 82 && Math.abs(o.py - p.y) < 42)) continue; const mid = (R.lo[i] + R.hi[i]) / 2; if (!mid) continue; out.push({ x, y: -z, h, html: G.money(mid), cls: 'price', px: p.x, py: p.y, v: mid, click: () => openAt(t, k) }); if (out.length >= (wide() ? 26 : 13)) break; }
  tags.set('price', out);
}

// Owner
async function enterOwner() {
  const l = S.sel; look({ dim: 1, lens: -1 }); sets.links.clear(); if (!l) { panel(`<div class="ph"><h3>Owner web</h3></div><p class="hint">Tap a property to trace its owner. Public land traces right away. For private land, add a title search result and every matching parcel lights up.</p><div class="opts"><button class="go" data-a="pub">Show public land here</button><button data-a="imp">Import title records</button></div>`).onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'imp') sh.importer(); if (a === 'pub') nearestPublic(); }; repaint(); hud(); return; }
  const own = M.ownerOf(l); city.focus = { x: l.c[0], z: -l.c[1] }; fx.outline('lot', [l.poly], l.c, COL.gold); fx.building('roof', l, COL.gold); repaint(); 
  if (!own) { panel(`<div class="ph"><h3>Title search needed</h3><button class="x" data-a="x" aria-label="Close">${icon('x')}</button></div><p class="hint">BC does not publish private owners. Order the title for <b>PID ${G.pidText(l.pid) || 'not published'}</b> from LTSA, then add what it says. Linked parcels, hold length and loan maturity light up from there.</p><div class="opts"><button class="go" data-a="add">${icon('plus')}Add title result</button><button data-a="pid">Copy PID</button><a href="${M.links(l).ltsa}" target="_blank" rel="noopener">Open LTSA</a></div>`).onclick = ownerClick; frameOn(l.c, clamp(size(l) * 9, 260, 1200)); hud(); return; }
  panel(`<div class="ph"><h3>${esc(own.name)}<small>${esc(own.src)}</small></h3><button class="x" data-a="x" aria-label="Close">${icon('x')}</button></div><div class="chips"><button class="chip sel">${nm(l)}<small>Selected</small></button><span class="chip ghost">Tracing…</span></div>`).onclick = ownerClick; hud();
  let L = []; if (own.mine) { const k = ownKey(own.name); for (const [id, t] of Object.entries(db.titles)) if (id !== l.id && ownKey(t.owner || '') === k) { const q = await M.byId(id).catch(() => null); if (q) L.push(q); } }
  else { const P = await D.publicLots(), mi = META.munis.indexOf(l.muni), c = []; for (let i = 0; i < P.own.length; i++) { if (P.own[i] !== l.own || (l.own === 1 && P.muni[i] !== mi) || P.area[i] < 90) continue; const dx = P.x[i] * 2.5 - l.c[0], dy = P.y[i] * 2.5 - l.c[1], d = Math.hypot(dx, dy); if (d > 3 && d < 6000) c.push([d, i]); } c.sort((a, b) => a[0] - b[0]); const names = new Set([l.name]); for (const [, i] of c.slice(0, 26)) { if (L.length >= 7) break; const q = await D.tile(META.tiles[P.tile[i]]).then(d => M.lotOf(META.tiles[P.tile[i]], d, P.idx[i])).catch(() => null); if (q && q.id !== l.id && !names.has(q.name)) { names.add(q.name); L.push(q); } } }
  if (S.tool !== 'owner' || S.sel !== l) return; for (const q of L) { q.d = Math.hypot(q.c[0] - l.c[0], q.c[1] - l.c[1]); q.next = G.shared(G.ccw(l.poly), G.ccw(q.poly)) > 2; } L.sort((a, b) => a.next - b.next || a.d - b.d); S.links = L; sets.links = new Set(L.map(q => nid(q.id)));
  const cap = S.f.cap < CAPS ? nice(capK(S.f.cap)) : 0, sub = q => q.next ? 'NEXT DOOR' : cap && q.mid ? (q.mid <= cap ? 'Within cap' : 'Outside cap') : q.d > 1000 ? `${(q.d / 1000).toFixed(1)} km away` : `${Math.round(q.d)} m away`;
  await fitLots([l, ...L]); if (S.links !== L) return;
  city.repaint(); U.uPop.value = 1; const box = $('#panel .chips'); box.innerHTML = `<button class="chip sel" data-i="-1">${nm(l)}<small>Selected</small></button>`;
  if (!L.length) { box.innerHTML += `<span class="chip ghost">No other parcels ${own.mine ? 'in your title records' : 'within 6 km'}</span>`; hud(); return; }
  tags.set('owner', []); fx.arcs([...l.mc, Math.max(4, l.top)], L.map((q, i) => ({ x: q.mc[0], y: q.mc[1], h: Math.max(3, q.top), r: size(q) * .78 + 6, done: () => { if (S.links !== L) return; box.insertAdjacentHTML('beforeend', `<button class="chip ${q.next ? 'gold' : ''}" data-i="${i}">${nm(q)}<small>${sub(q)}</small></button>`); fx.outline('o' + i, [q.poly], q.c, COL.gold, { w: 2.4 }); const v = tags.sets.get('owner') || []; if (i < 6) { tags.sets.set('owner', v); const tmp = { x: q.mc[0], y: q.mc[1], h: q.top + 6, cls: 'gold', html: `${esc(q.short)}<small>${q.next ? 'Same owner, next door' : sub(q)}</small>`, keep: wide() ? 80 : 62, dy: -12 }; tags.clear('t' + i); tags.set('t' + i, [tmp]); } if (i === L.length - 1) hud(); } }))); hud();
}
const nm = l => `<span>${esc(l.name)}</span>`, ownKey = s => s.toLowerCase().replace(/\b(inc|ltd|limited|corp|corporation|incorporated|llc|holdings?|the)\b/g, '').replace(/[^a-z0-9]/g, '');
function ownerClick(e) { const a = e.target.closest('[data-a]')?.dataset.a, l = S.sel, c = e.target.closest('[data-i]'); if (a === 'x') return setTool('radar'); if (a === 'add') sh.title(l); if (a === 'pid') navigator.clipboard?.writeText(G.pidText(l.pid)).then(() => toast('PID copied'), () => toast(G.pidText(l.pid))); if (c && S.links) { const q = S.links[+c.dataset.i]; if (q) { S.sel = q; clearOwner(); setTool('owner'); } else frameOn(l.c, clamp(size(l) * 8, 220, 1100)); } }
function clearOwner() { for (const k of [...tags.sets.keys()]) if (/^(t\d|owner)/.test(k)) tags.clear(k); }
async function nearestPublic() { const P = await D.publicLots(), v = city.view; let b = -1, bd = 1e12; for (let i = 0; i < P.own.length; i++) { if (P.area[i] < 400) continue; const d = (P.x[i] * 2.5 - v.x) ** 2 + (P.y[i] * 2.5 + v.z) ** 2; if (d < bd) { bd = d; b = i; } } if (b < 0) return; S.sel = M.lotOf(META.tiles[P.tile[b]], await D.tile(META.tiles[P.tile[b]]), P.idx[b]); setTool('owner'); }

// Capacity and Assemble
const widthOf = l => { const p = l.poly; let L = 0, u = [1, 0]; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length], d = Math.hypot(q[0] - p[i][0], q[1] - p[i][1]); if (d > L) { L = d; u = [(q[0] - p[i][0]) / d, (q[1] - p[i][1]) / d]; } } let a = 1e9, b = -1e9; for (const q of p) { const s = q[0] * u[0] + q[1] * u[1]; a = Math.min(a, s); b = Math.max(b, s); } return l.area / Math.max(1, b - a); };
const defInset = g => { const w = Math.min(...g.map(widthOf)) * G.FT; return w >= 90 ? 20 : clamp(Math.round(w * .13), 3, 15); };
async function enterGroup(was) {
  let g = S.scenLots || (S.group.length ? S.group : S.sel ? [S.sel] : []); S.scenLots = null; if (S.sel && !g.some(x => x.id === S.sel.id)) g = [S.sel]; S.group = g; look({ mood: 0, lens: -1 }); tags.clear('env');
  if (!g.length) { panel(`<div class="ph"><h3>${S.tool === 'capacity' ? 'Modeled envelopes' : 'Assemblage site'}</h3></div><p class="hint">Tap a property to start. ${S.tool === 'capacity' ? 'You will see what could fit inside the lot lines.' : 'Then add the lots beside it and compare building apart with building together.'}</p>`).onclick = null; repaint(); return; }
  const l = g[0]; S.env = { floors: 3, inset: defInset(g), cap: false }; city.focus = { x: l.c[0], z: -l.c[1] }; U.uFocusR.value = 900; fx.uni('uMood', .32, 900); repaint(0); U.uPop.value = 1;
  const A_ = g.reduce((s, x) => s + x.area, 0); frameOn(ctr(g), clamp(Math.sqrt(A_) * 7.5, 230, 1500), { tilt: 1.02 }); await ready(l); if (!S.group.includes(l)) return; S.near = M.neighbours(S.group, city.tiles.values());
  if (S.tool === 'capacity' && S.group.length === 1) { const n = S.near.find(x => x.use !== 6 && !(x.own && !l.own) && x.area < l.area * 6); if (n) { S.group = [l, n]; S.env.inset = defInset(S.group); S.near = M.neighbours(S.group, city.tiles.values()); frameOn(ctr(S.group), clamp(Math.sqrt(l.area + n.area) * 7, 230, 1500), { tilt: 1.02 }); } }
  void was; group();
}
function fitLots(g, o = {}) { const a = city.view.az, r = [Math.cos(a), Math.sin(a)], f = [-Math.sin(a) * -1, Math.cos(a)]; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9; for (const l of g) { const k = size(l) * .6, u = l.c[0] * r[0] - l.c[1] * r[1], v = l.c[0] * f[0] + l.c[1] * f[1]; u0 = Math.min(u0, u - k); u1 = Math.max(u1, u + k); v0 = Math.min(v0, v - k); v1 = Math.max(v1, v + k); } const u = (u0 + u1) / 2, v = (v0 + v1) / 2, asp = city.w / city.h, clear = wide() ? .72 : .62; const x = u * r[0] + v * f[0], y = -u * r[1] + v * f[1]; return frameOn([x, y], clamp(Math.max((u1 - u0) / (.536 * asp * (wide() ? .7 : .58)), (v1 - v0) * .72 / (.536 * clear)), 300, 18000), { tilt: .86, ...o }); }
function reframe(ms = 800) { const g = S.group, A = g.reduce((s, x) => s + x.area, 0), H = S.env.floors * (S.env.floors > 8 ? 3.2 : 4); frameOn(ctr(g), clamp(Math.max(Math.sqrt(A) * 7, H * 4.4 + Math.sqrt(A) * 2), 230, 1900), { tilt: 1.02, lift: H > 24 ? H * .42 : 0, ms }); }
const ctr = g => { let x = 0, y = 0, A = 0; for (const l of g) { x += l.c[0] * l.area; y += l.c[1] * l.area; A += l.area; } return [x / A, y / A]; };
function ready(l) { return new Promise(r => { const t0 = performance.now(), f = () => city.tiles.has(l.key) || performance.now() - t0 > 9000 ? r() : setTimeout(f, 80); f(); }); }
function calc() { const e = S.env, inset = e.inset / G.FT, far = l => e.cap ? M.allowed(l).far : 0, each = S.group.map(l => M.envelope([l.poly], inset, e.floors, far(l))), all = S.group.length > 1 ? M.envelope(S.group.map(l => l.poly), inset, e.floors, e.cap ? Math.max(...S.group.map(far)) : 0) : each[0], sep = each.reduce((s, x) => s + x.gross, 0); if (all.capped && each.every(x => x.capped)) all.gross = sep; return { each, all, sep, gain: Math.abs(all.gross - sep) < 1 ? 0 : all.gross - sep, touch: G.merge(S.group.map(l => l.poly)).filter(p => G.area(p) > 0).length === 1 }; }
function group() {          // redraw envelopes, labels and panel
  const g = S.group; sets.group = new Set(g.map(l => nid(l.id))); const c = S.calc = calc(), o = ctr(g), FH = S.env.floors > 8 ? 3.2 : 4, asm = S.tool === 'assemble'; fx.clearAll(['concept']); for (const k of [...tags.sets.keys()]) tags.clear(k); city.repaint();
  const T = [];
  if (S.concept) { fx.outline('site', c.all.site, o, COL.cyan, { w: 1.6, glow: false }); }
  else if (asm && S.combined) {
    const ex = S.exploded ? 2.6 : 0; fx.set('env', o[0], o[1], q => { const a = { floors: S.env.floors, fh: FH, gap: ex, grow: 900, y0: .5 }; fx.plates(q, c.all.plate, o, { ...a, a: .2 }); const add = c.gain > c.sep * .005 && !c.all.capped ? G.minus(c.all.plate, c.each.flatMap(e => e.plate)) : []; if (add.length) setTimeout(() => S.combined && fx.items.get('env') === q && fx.plates(q, add, o, { ...a, col: COL.yellow, line: COL.yellow, a: .55, grow: 800 }), 700); }); fx.outline('site', c.all.site, o, COL.cyan, { w: 4, grow: 1100 });
  } else {
    fx.set('env', o[0], o[1], q => { g.forEach((l, i) => fx.plates(q, c.each[i].plate, o, { floors: S.env.floors, fh: FH, grow: 700 + i * 250, y0: .5 })); if (g.length > 1) { const gap = G.minus(c.all.plate, c.each.flatMap(e => e.plate)); if (gap.length) fx.plates(q, gap, o, { floors: 1, fh: .4, col: COL.orange, line: COL.orange, a: .3, y0: .3 }); } });
    g.forEach((l, i) => { fx.outline('s' + i, [l.poly], l.c, asm ? COL.cyan : COL.white, { w: asm ? 3.2 : 1.8, glow: asm }); T.push({ x: l.c[0], y: l.c[1], h: FH * S.env.floors + 4, cls: 'purple', html: `${esc(l.short)}<small>${G.sf(c.each[i].gross)} SF</small>`, dy: -18 - (i % 2) * 34, keep: wide() ? 80 : 62 }); });
    if (g.length > 1 && c.touch && c.gain > 5) { const gp = G.minus(c.all.plate, c.each.flatMap(e => e.plate)).sort((a, b) => G.area(b) - G.area(a))[0]; if (gp) { const q = G.centroid(gp); T.push({ x: q[0], y: q[1], h: 0, cls: 'orange', html: `Unused separation<small>${S.env.inset * 2} ft between envelopes</small>`, dy: 62, keep: wide() ? 80 : 62 }); } }
  }
  if (T.length < 5) tags.set('env', T); if (!S.concept) g.slice(0, 3).forEach((l, i) => fx.groundText('g' + i, l, L => L < 24 && g.length > 1 ? String(l.num || '') : `${l.short.toUpperCase()} · ${G.acres(l.area)} AC`, { col: asm ? COL.cyan : COL.white, a: .85 })); asm ? panelAssemble(c) : panelCapacity(c); hud();
}
const maxFor = () => { const a = S.group.map(M.allowed); return a.sort((x, y) => y.far - x.far)[0]; };
const controls = () => { const m = maxFor(), e = S.env; return `<div class="opts"><span class="step"><button data-a="f-" aria-label="Fewer floors">−</button><b>${e.floors} fl</b><button data-a="f+" aria-label="More floors">+</button></span><span class="step"><button data-a="i-" aria-label="Smaller setback">−</button><b>${e.inset} ft</b><button data-a="i+" aria-label="Larger setback">+</button></span><button data-a="max" aria-pressed="${e.cap}" title="${esc(m.why)}">${m.sto} fl · ${m.far} FAR</button></div>`; };
function ctl(a) { const e = S.env, m = maxFor(); if (a === 'f-') e.floors = Math.max(1, e.floors - 1); if (a === 'f+') e.floors = Math.min(45, e.floors + 1); if (a === 'i-') e.inset = Math.max(0, e.inset - (e.inset > 8 ? 2 : 1)); if (a === 'i+') e.inset = Math.min(60, e.inset + (e.inset >= 8 ? 2 : 1)); if (a === 'max') { e.cap = !e.cap; e.floors = e.cap ? m.sto : 3; if (e.cap) toast(m.why); } group(); reframe(500); }
function bars(c, both) { const mx = Math.max(c.all.gross, c.sep, 1), w = v => `${(v / mx * 100).toFixed(1)}%`; setTimeout(() => $('#panel')?.querySelectorAll('[data-w]').forEach(i => i.style.width = i.dataset.w), 30); return `<div class="bars2"><span class="k">${S.group.length > 1 ? 'Separate' : 'This lot'}</span><div class="t">${c.each.map(e => `<i data-w="calc(${w(e.gross)} - 3px)"></i>`).join('')}</div><span class="v">${G.sf(c.sep)}</span>${both ? `<span class="k">Combined</span><div class="t"><i data-w="${w(c.sep)}"></i><i class="y" data-w="${w(Math.max(0, c.gain))}"></i></div><span class="v" style="color:var(--gold)">${G.sf(c.all.gross)}</span>` : ''}</div>`; }
function panelCapacity(c) {
  const two = S.group.length > 1, m = maxFor(); panel(`<div class="ph"><h3>Modeled envelopes, gross SF</h3><button class="x" data-a="x" aria-label="Close">${icon('x')}</button></div>${bars(c, false)}<p class="hint">${m.hard ? `Cities must allow at least <b>${m.far} FAR and ${m.sto} storeys</b> here where zoning permits homes.` : `${esc(m.why)}${m.peer ? ' reach about' : ':'} <b>${m.sto} ${m.sto === 1 ? 'storey' : 'storeys'} and ${m.far} FAR</b>.`}${c.all.capped || c.each.some(e => e.capped) ? ' Limited by floor area, not by the lot shape.' : ''}</p>${controls()}${two && c.touch ? `<button class="cta" data-a="asm">${icon('join')}Combine these lots</button>` : ''}`).onclick = gclick;
}
function panelAssemble(c) {
  const g = S.group, sugg = S.near.find(n => n.use !== 6 && !(n.own && !g[0].own)), lo = g.reduce((s, l) => s + l.lo, 0), hi = g.reduce((s, l) => s + l.hi, 0);
  if (S.combined) panel(`<div class="ph"><h3>${S.concept ? 'Assemblage concept' : 'Combined, gross SF'}</h3><span class="seg"><button data-a="ex" aria-pressed="${!S.concept}">Existing</button><button data-a="con" aria-pressed="${S.concept}">Concept</button></span></div>${S.concept ? '' : bars(c, true)}<div class="gain">${c.gain > 5 ? `+${G.sf(c.gain)} SF<small>modeled · ${G.sf(c.sep)} → ${G.sf(c.all.gross)}</small>` : `${G.sf(c.all.gross)} SF<small>modeled on the joined site</small>`}</div>${!S.concept && c.all.capped && c.gain < c.sep * .02 ? `<p class="hint">Both hit the floor-area limit, so joining adds little floor area. It helps here by giving a ${S.env.floors}-storey building a workable floor: <b>${G.sf(c.all.A)} SF</b> instead of ${G.sf(Math.max(...c.each.map(e => e.A)))}.</p>` : ''}${S.concept ? `<p class="hint">${g.length} lots, ${G.acres(c.all.land)} ac together. Estimated purchase ${G.range(lo, hi)}.</p>` : controls()}<div class="acts"><button data-a="back">Edit lots</button><button data-a="boom" ${S.concept ? 'hidden' : ''} aria-pressed="${!!S.exploded}">${icon('layers')}Floors</button><button data-a="save">${icon('star')}Save</button></div>`).onclick = gclick;
  else panel(`<div class="ph"><h3>Assemblage site<small>${G.acres(g.reduce((s, l) => s + l.area, 0))} ac · ${G.range(lo, hi)}</small></h3><button class="x" data-a="x" aria-label="Close">${icon('x')}</button></div><div class="chips">${g.map((l, i) => `<button class="chip sel" data-rm="${i}" aria-label="Remove ${esc(l.name)}">${nm(l)}<small>${G.range(l.lo, l.hi)}${g.length > 1 ? ' ✕' : ''}</small></button>`).join('')}${sugg && g.length < 12 ? `<button class="chip add" data-a="add"><span>+ Add ${esc(sugg.short)}</span></button>` : ''}</div><p class="hint">${g.length < 2 ? 'Add the suggested lot or tap one that touches it.' : c.touch ? 'Tap more touching lots, or combine these.' : 'These lots do not all touch.'}</p><div class="acts"><button data-a="go" ${g.length < 2 || !c.touch ? 'disabled style="opacity:.4"' : 'style="background:var(--wine)"'}>${icon('join')}Combine preview</button></div>`).onclick = gclick;
}
function addLot(l) { if (S.group.length >= 12) return toast('Twelve lots is the limit'); S.group.push(l); S.env.inset = S.env.cap ? S.env.inset : defInset(S.group); S.near = M.neighbours(S.group, city.tiles.values()); frameOn(ctr(S.group), clamp(Math.sqrt(S.group.reduce((s, x) => s + x.area, 0)) * 7, 230, 1700), { tilt: city.view.tilt, ms: 800 }); group(); }
function gclick(e) {
  const a = e.target.closest('[data-a]')?.dataset.a, rm = e.target.closest('[data-rm]'); if (rm && S.group.length > 1) { S.group.splice(+rm.dataset.rm, 1); S.sel = S.group[0]; S.near = M.neighbours(S.group, city.tiles.values()); return group(); } if (!a) return;
  if (a === 'x') return setTool('radar'); if (/^[fi][+-]$|^max$/.test(a)) return ctl(a); if (a === 'asm') { S.tool = 'assemble'; S.combined = true; S.near = []; group(); offset(); return; }
  if (a === 'add') { const n = S.near.find(n => n.use !== 6 && !(n.own && !S.group[0].own)); if (n) addLot(n); } if (a === 'go') { S.combined = true; group(); offset(); } if (a === 'back') { setConcept(false); S.combined = false; S.near = M.neighbours(S.group, city.tiles.values()); group(); offset(); } if (a === 'boom') { S.exploded = !S.exploded; group(); }
  if (a === 'con' && !S.concept) { setConcept(true); group(); offset(); } if (a === 'ex' && S.concept) { setConcept(false); group(); offset(); } if (a === 'save') saveScenario();
}
function setConcept(on) {
  if (S.concept === on) return; S.concept = on; const c = S.calc, o = ctr(S.group); if (!on) { fx.clear('concept'); fx.uni('uMood', .32, 900); fx.uni('uDusk', 0, 900); reframe(1300); return; }
  const fh = S.env.floors > 8 ? 3.2 : 4, H = fh * S.env.floors, s = Math.sqrt(c.all.land); city.focus = { x: o[0], z: -o[1] }; U.uFocusR.value = 300; fx.to(() => 300, v => U.uFocusR.value = v, 9000, 1600); fx.uni('uMood', 1, 1200); fx.uni('uDusk', 1, 1600);
  const f = face(c.all.site), D = clamp(Math.max(s * (wide() ? 3.4 : 5.2), H * 4.6), 230, 1900); frameOn(o, D, { az: f, tilt: 1.35, lift: D * .07 + H * .25, ms: 2000 }); setTimeout(() => S.concept && fx.concept(c.all.plate, o, S.env.floors, fh), 500);
}
function face(site) {     // look at the longest side that has open street in front of it
  const p = site[0], v = city.view; let best = v.az, bs = -1;
  for (let i = 0; i < p.length; i++) {
    const A = p[i], B = p[(i + 1) % p.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 8) continue; const nx = (B[1] - A[1]) / L, ny = -(B[0] - A[0]) / L, mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2; let open_ = .15;
    for (const d of [5, 14, 24, 38, 55]) { const X = mx + nx * d, Z = -(my + ny * d); if (!city.at(X, Z, d < 30 ? 2 : 9) && !(d < 6 && city.at(X, Z, -1))) open_ += d < 6 ? .5 : .25; }
    const az = Math.atan2(-nx, -ny) + .36, turn = Math.abs(Math.atan2(Math.sin(az - v.az), Math.cos(az - v.az))), s = Math.min(L, 90) * open_ * (1.5 - turn / Math.PI); if (s > bs) { bs = s; best = az; }
  } return best;
}
function saveScenario() { const g = S.group, c = S.calc; const sc = { id: 'sc' + Date.now(), name: g[0].name + (g.length > 1 ? ` + ${g.length - 1} ${g.length === 2 ? 'lot' : 'lots'}` : ''), lots: g.map(l => ({ id: l.id, name: l.name, key: l.key, i: l.i })), muni: g[0].muni, c: ctr(g), area: c.all.land, lo: g.reduce((s, l) => s + l.lo, 0), hi: g.reduce((s, l) => s + l.hi, 0), floors: S.env.floors, inset: S.env.inset, cap: S.env.cap, gross: c.all.gross, sep: c.sep, at: Date.now() }; db.scenarios = db.scenarios.filter(x => x.lots.map(y => y.id).join() !== sc.lots.map(y => y.id).join()); db.scenarios.unshift(sc); save(); toast('Scenario saved to shortlist'); hud(); }
export async function openScenario(sc) { const L = (await Promise.all(sc.lots.map(x => M.byId(x.id, x).catch(() => null)))).filter(Boolean); if (!L.length) return toast('Those lots are no longer in the data'); S.sel = L[0]; S.scenLots = L; S.group = L; S.tool = 'shortlist'; setTool('assemble'); await ready(L[0]); setTimeout(() => { if (S.tool !== 'assemble') return; S.env.floors = sc.floors; S.env.inset = sc.inset; S.env.cap = sc.cap; S.combined = true; group(); offset(); }, 400); }

// Shortlist
function enterShortlist(fit = true) {
  deselect(true); S.sel = null; syncSaved(); look({ lens: -1 }); repaint(); const it = Object.entries(db.saved).sort((a, b) => b[1].at - a[1].at), sc = db.scenarios, now = new Date().toLocaleDateString('en-CA');
  const p = panel(`<div class="ph"><h3>Acquisition shortlist<small>${it.length + sc.length} saved ${it.length + sc.length === 1 ? 'item' : 'items'}</small></h3><span class="seg"><button data-a="csv" ${it.length ? '' : 'hidden'}>Export</button></span></div>${it.length + sc.length ? `<div class="list">${sc.map((s, i) => `<button class="li" data-sc="${i}">${icon('star', 'f')}<span class="m"><b>${esc(s.name)}</b><small>Scenario · ${s.lots.length} parcels · ${G.acres(s.area)} ac · ${esc(s.muni)}</small></span><span class="e">${G.range(s.lo, s.hi)}<small>+${G.sf(Math.max(0, s.gross - s.sep))} SF</small></span></button>`).join('')}${it.map(([id, s]) => `<button class="li" data-id="${esc(id)}">${icon('star', 'f')}<span class="m"><b>${esc(s.name)}</b><small>${esc(s.muni)} · ${G.acres(s.area)} ac${s.follow ? ` · follow up ${s.follow <= now ? 'due' : s.follow}` : ''}</small></span><span class="e">${G.range(s.lo, s.hi)}<small>${esc(s.status)}</small></span></button>`).join('')}</div>` : `<p class="hint">Nothing saved yet. Open any property and tap <b>Save</b>, or save a scenario from Assemble.</p>`}`);
  p.onclick = async e => { const a = e.target.closest('button'); if (!a) return; if (a.dataset.a === 'csv') return sh.csv(); if (a.dataset.sc) return openScenario(db.scenarios[+a.dataset.sc]); if (a.dataset.id) openId(a.dataset.id); };
  const P = [...it.map(([id, s]) => ({ c: s.c, go: () => openId(id) })), ...sc.map(s => ({ c: s.c, go: () => openScenario(s) }))]; tags.set('star', P.slice(0, 60).map(q => ({ x: q.c[0], y: q.c[1], h: 26, cls: 'star', html: icon('star'), click: q.go })));
  if (fit && P.length) { const xs = P.map(q => q.c[0]), ys = P.map(q => q.c[1]), a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys); frameOn([(a + b) / 2, (c + d) / 2], clamp(Math.max(b - a, (d - c) * 1.2) * (wide() ? 1.5 : 2.6), 620, 24000), { tilt: .78 }); } hud();
}
export async function openId(id) { const l = await M.byId(id).catch(() => null); if (!l) return toast('That lot is not in the current data'); closeSheet(); await goTo(l); }
export async function goTo(l) { const t = S.tool; if (t !== 'radar') { S.tool = 'radar'; tags.clear('star'); clearOwner(); tags.clear('price'); panel(null); } if (S.lens === 1) S.lens = 0; await select(l, { full: true }); }
async function openAt(t, i) { select(M.lotOf(t.key, t.d, i)); }

// --- input ---
city.on('tap', async (x, y) => {
  const h = city.pick(x, y); if (!h) { if (city.view.dist > 4600) { const g = city.ground(x, y); if (g) city.fly({ x: g.x, z: g.z, dist: Math.max(1100, city.view.dist * .3), tilt: .9 }, 1100); } else if (S.tool === 'radar') deselect(); return; }
  const l = M.lotOf(h.t.key, h.t.d, h.i); if (S.tool === 'assemble' && S.group.length && !S.combined) { const k = S.group.findIndex(g => g.id === l.id); if (k >= 0) { if (S.group.length > 1) { S.group.splice(k, 1); S.sel = S.group[0]; S.near = M.neighbours(S.group, city.tiles.values()); group(); } return; } if (S.near.some(n => n.id === l.id)) return addLot(l); toast('That lot does not touch the site'); return; }
  if (S.tool === 'owner') clearOwner(); if (S.tool === 'radar' && S.sel?.id === l.id) { if (S.timing) { S.timing = false; show(); paintNames(l); } else { S.why = true; card(); } return; } if (S.concept) return; select(l);
});
let settle = 0; city.on('drag', () => { settle = performance.now(); if (S.sel && leadTo) 0; });
let moved = false; city.on('frame', (dt, now) => { const c = $('#compass g'); c.setAttribute('transform', `rotate(${(-city.view.az * 180 / Math.PI).toFixed(1)} 24 24)`); if (now - lastMeasure > 260) { lastMeasure = now; const k = lastKey; measure(); if (k !== lastKey) { moved = true; settle = now; if (S.tool === 'filter') for (const t of tags.sets.get('price') || []) t.el.classList.add('off'); } else if (moved && now - settle > 240) { moved = false; if (S.tool === 'filter') { prices(); } else if (S.tool === 'radar' && S.lens === 1 && !S.sel) marketed(); db.view = { ...city.view, lift: 0 }; save(); } } });
// place names once the map is too far out to read streets
let named = false; city.on('frame', () => { const far = city.view.dist > 4200; if (far === named || !META) return; named = far; if (!far) return tags.clear('places'); const big = new Set(META.places.filter(p => p[3]).map(p => p[0].split(',')[0])); tags.set('places', [...META.places].sort((a, b) => b[3] - a[3]).filter((p, i, a) => a.findIndex(q => q[0].split(',')[0] === p[0].split(',')[0]) === i).map(p => ({ x: p[1], y: p[2], h: 0, cls: big.has(p[0].split(',')[0]) ? 'place big' : 'place', html: esc(p[0].split(',')[0]), dy: 0 }))); });
// hover label on desktop
let hov = null; if (!mobile) setInterval(() => { const h = city.hover; if (!h || S.tool === 'assemble' || S.tool === 'capacity' || city.view.dist > 4600) { if (hov) tags.clear('hover'); hov = null; return; } const q = city.pick(...h), id = q ? tid(q.t, q.i) : null; if (id === hov) return; hov = id; tags.clear('hover'); city.canvas.style.cursor = q ? 'pointer' : ''; if (!q || (S.sel && id === nid(S.sel.id))) return; const l = M.lotOf(q.t.key, q.t.d, q.i), k = l.lens >> 4; tags.set('hover', [{ x: l.mc[0], y: l.mc[1], h: l.top + 3, cls: ['grey', 'amber', 'cyan', 'purple'][k], html: `${esc(l.short)}<small>${G.acres(l.area)} AC${k ? ` · ${M.LENS[k].toLowerCase()}` : ''}</small>` }]); }, 90);

// --- shell ---
$('#lens').innerHTML = M.LENS.map((n, i) => `<button type="button" data-k="${i}"><i style="background:${LC[i]}"></i>${n}</button>`).join(''); $('#lens').onclick = e => { const b = e.target.closest('button'); if (b) setLens(+b.dataset.k); };
$('#rail').innerHTML = TOOLS.map(([k, n, i]) => `<button type="button" data-k="${k}" aria-label="${n}" title="${n}">${icon(i)}<span>${n}</span>${k === 'shortlist' ? '<i class="badge" hidden></i>' : ''}</button>`).join(''); $('#rail').onclick = e => { const b = e.target.closest('button'); if (b) { clearOwner(); setTool(b.dataset.k); } };
$('#side').insertAdjacentHTML('beforeend', `<button type="button" id="find" aria-label="Search">${icon('search')}</button><button type="button" id="bell" aria-label="Alerts">${icon('bell')}<i class="badge" hidden></i></button><button type="button" id="menu" aria-label="Menu">${icon('menu')}</button>`);
$('#compass').onclick = () => city.fly({ az: 0, tilt: Math.abs(city.view.az) < .02 ? (city.view.tilt > .4 ? 0 : .92) : city.view.tilt }, 700); $('#find').onclick = () => sh.search(); $('#bell').onclick = () => sh.alerts(); $('#menu').onclick = () => sh.menu(); $('#badge').onclick = $('#pill').onclick = () => sh.sources();
addEventListener('keydown', e => { if (e.target.matches('input,textarea,select')) return; if (e.key === '/') { e.preventDefault(); sh.search(); } if (e.key === 'Escape' && $('#sheet').hidden) { if (S.tool !== 'radar') setTool('radar'); else deselect(); } });
addEventListener('resize', () => { city.resize(); offset(); measure(true); });

const goPlace = (c, dist) => { closeSheet(); deselect(true); setTool('radar', true); if (S.lens) { S.lens = 0; enterRadar(); hud(); } frameOn(c, dist, { tilt: .95 }); };
const api = { S, goPlace, city, db, save, toast, goTo, openId, openScenario, toggleSave, syncSaved, setTool, hud, card, refreshTimed, repaint, matchRow, capText, CAPS, ranked, frameOn, select, LC, enterShortlist };
const sh = makeSheets(api); export const sheets = sh; window.__app = { ...api, sh, R, META: () => META, fx, tags, M, G };

async function boot() {
  const bar = $('#boot i'), step = (p, t) => { bar.style.width = p + '%'; if (t) $('#boot p').textContent = t; }; if (!city.r.capabilities.isWebGL2) throw new Error('This browser has no WebGL 2, which the 3D map needs.');
  await Promise.all([D.open((packs, base) => city.workers.forEach(w => w.postMessage({ packs, base }))), document.fonts.load('700 12px Montserrat').catch(() => 0)]); step(45, 'Placing 554,000 properties'); $('#boot p').textContent = `Placing ${G.int(META.lots)} properties`;
  city.setRegion(META.base, META); fx.points(R); refreshTimed(); syncSaved(); city.resize(); Object.assign(city.view, db.view && db.scanned ? { ...db.view, lift: 0 } : { x: 12300, z: -29950, dist: wide() ? 1300 : 1500, az: -.42, tilt: 1.13 }); U.uPop.value = 0; classes(); offset(); hud();
  const loop = t => { city.frame(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  await new Promise(r => { const t0 = performance.now(), f = () => { const n = city.tiles.size; step(50 + Math.min(45, n * 6)); (n >= 5 && performance.now() - t0 > 900) || performance.now() - t0 > 12000 ? r() : setTimeout(f, 90); }; f(); }); step(100);
  $('#boot').classList.add('gone'); setTimeout(() => $('#boot').remove(), 700); const first = !db.scanned; db.scanned = Date.now(); save(); const q = new URLSearchParams(location.search).get('pid'); if (q) { U.uPop.value = 1; repaint(0); const l = await M.byPid(+q.replace(/\D/g, '')); if (l) goTo(l); } else { await scan(first ? 3200 : 2200); if (first) toast('Tap any lit property to open it'); }
  await A.checkLocal(matchRow).catch(e => console.warn(e)); hud(); A.checkLive().then(hud); const un = A.unread(); if (un && !first) toast(`${un} new ${un === 1 ? 'alert' : 'alerts'}`);
}
boot().catch(e => { console.error(e); const b = $('#boot p'); if (b) b.textContent = e.message || 'Could not load the map data.'; });
