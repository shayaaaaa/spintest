// One lot as an object, why it is flagged, what may fit on it, and who it touches.
import { starts } from './decode.js';
import { META, R, tile, findPid, records } from './data.js';
import { db } from './store.js';
import * as G from './geo.js';

export const LENS = ['All', 'Timing', 'Land', 'Capacity'];
export const USE = ['', 'House lot', 'Commercial', 'Industrial', 'Civic', 'Farm', 'Park or utility', 'Apartments / mixed'];
export const OWNER = ['', 'Local government', 'Province of BC', 'Government of Canada', 'Crown corporation', 'First Nations land', 'Mixed ownership'];
// B.C. Reg. 263/2023 and 265/2023: minimum density cities must allow near transit
export const TOA = { 1: [5, 20, 'within 200 m of SkyTrain'], 2: [4, 12, '200 to 400 m from SkyTrain'], 3: [3, 8, '400 to 800 m from SkyTrain'], 4: [4, 12, 'within 200 m of a transit exchange'], 5: [3, 8, '200 to 400 m from a transit exchange'], 6: [3.5, 10, 'within 200 m of a transit exchange'], 7: [2.5, 6, '200 to 400 m from a transit exchange'] };
const bit = k => { const i = META.bits.indexOf(k); return i < 0 ? 0 : 1 << i; };
export const has = (sig, k) => (sig & bit(k)) !== 0;
const YEAR = new Date().getFullYear();

const polyOf = (d, x, y, i) => { d.ls ||= starts(d.pn, 2); const p = []; for (let j = d.ls[i]; j < d.ls[i + 1]; j += 2) p.push([x * 1024 + d.pxy[j] / 16, y * 1024 + d.pxy[j + 1] / 16]); return p; };
export function lotOf(key, d, i) {
  const [x, y] = key.split('_').map(Number), poly = polyOf(d, x, y, i), c = G.centroid(poly), street = G.streetName(d.m.streets[d.st[i]] || '', META.munis[d.muni[i]]), num = d.num[i];
  let top = 0; const b = []; d.bs ||= starts(d.bn, 2); for (let j = 0; j < d.bn.length; j++) if (d.bl[j] === i) { const p = []; for (let k = d.bs[j]; k < d.bs[j + 1]; k += 2) p.push([x * 1024 + d.bxy[k] / 16, y * 1024 + d.bxy[k + 1] / 16]); const A = Math.abs(G.area(p)); b.push({ p, h: d.bh[j] / 10, k: d.bk[j], f: d.bf[j], A }); if (d.bk[j] !== 7 && d.bk[j] !== 9) top = Math.max(top, d.bh[j] / 10); }
  const main = b.slice().sort((m, n) => n.A * n.h - m.A * m.h)[0], l = {
    id: d.pid[i] ? String(d.pid[i]) : `${key}:${i}`, key, i, pid: d.pid[i], num, street, muni: META.munis[d.muni[i]], area: d.ar2[i], use: d.use[i], zone: d.m.zones[d.zn[i]] || '', year: d.yr[i], land: d.land[i], impr: d.impr[i], chg: d.pchg[i], lo: d.lo[i], hi: d.hi[i], vs: d.vs[i],
    sig: d.sig[i], lens: d.lens[i], score: d.sc[i], units: d.un[i], gfa: d.gfa[i], fp: d.fp[i], far: d.fsr[i] / 10, sto: d.sto[i], toa: d.toa[i], own: d.own[i], poly, c, top, b, mc: main ? G.centroid(main.p) : c,
  };
  l.name = num ? `${num} ${street}` : street ? `Lot on ${street}` : `PID ${G.pidText(l.pid) || 'not published'}`; l.short = l.name.length > 22 ? l.name.replace(/^Lot on /, '') : l.name; l.mid = (l.lo + l.hi) / 2; return l;
}
export async function getLot(key, i) { return lotOf(key, await tile(key), i); }
export async function byPid(pid) { const r = await findPid(+pid); return r ? getLot(r.key, r.i) : null; }
export async function byId(id, hint) { if (/^\d+$/.test(id)) return byPid(+id); const [key, i] = id.split(':'); try { return await getLot(key, +i); } catch { return hint ? null : null; } }

// what the user has imported from a title search
export const title = id => db.titles[id];
export const held = t => t?.acquired ? (Date.now() - new Date(t.acquired)) / 3.15576e10 : 0;
export function maturity(t) { let m = t?.matures; if (!m && t?.mortgage && t?.term) { const e = new Date(t.mortgage); e.setMonth(e.getMonth() + 12 * t.term); m = e.toISOString().slice(0, 10); } return m ? { date: m, months: Math.round((new Date(m) - Date.now()) / 2.6298e9) } : null; }
export const userTiming = id => { const t = db.titles[id]; if (!t) return false; const m = maturity(t); return held(t) >= 12 || (m && m.months >= -6 && m.months <= 18); };
export const bits = (id, lens) => (lens & 15) | (db.titles[id] && userTiming(id) ? 1 : 0);

// coloured reasons, strongest first: [lens, short text, explanation]
export async function reasons(l) {
  const r = [], s = l.sig, t = title(l.id), ev = (await records())[l.pid] || [], h = held(t), m = maturity(t), A = k => has(s, k), pct = Math.round(l.fp / l.area * 100);
  if (h >= 12) r.push([1, `${Math.floor(h)}-year hold`, `Your title record shows it was acquired ${t.acquired}.`]);
  if (m && m.months >= -6 && m.months <= 18) r.push([1, m.months < 0 ? 'Loan maturity passed' : `Loan maturity ~${m.months} mo`, `${m.date}, from your title record${t.matures ? '' : ' (registration date plus the term you entered)'}.`]);
  if (A('oldstrata')) r.push([1, `Strata from about ${l.year}`, `${l.units} units. Plan number dates the strata to about ${l.year}. Winding up a strata takes an 80% vote, plus court approval when there are five or more units.`]);
  if (A('demo')) r.push([1, 'Demolition or salvage permit', 'The City of Vancouver issued one in the last 30 months, with no new building permit matched yet.']);
  if (A('app')) { const a = ev.find(e => e.k === 'app'); r.push([1, a ? `City application: ${a.s}` : 'City application open', a ? `${a.n}, opened ${a.d}. ${a.t}` : 'Open development application.']); }
  if (A('oldoffice')) r.push([1, `${YEAR - l.year}-year-old office`, `Built ${l.year}, from the regional office inventory.`]);
  if (A('tired')) r.push(l.fp < 30 ? [1, `Roll still lists a ${l.year} building`, `It carries little value there, and no building shows here in the December 2026 map data. It may be gone, or drawn on the lot beside it.`] : [1, `Built ${l.year}, little value left`, `The building is ${Math.round(l.impr / Math.max(1, l.land + l.impr) * 1000) / 10}% of the assessed value and the roll shows no major improvement since ${Math.max(l.year, 1900)}.`]);
  if (A('drop')) r.push([1, `Assessment down ${-l.chg}%`, 'Change from the previous Vancouver roll. The typical detached house fell about 5%.']);
  if (A('idle')) r.push([1, 'Empty since at least 2016', 'Undeveloped in Metro Vancouver\'s 2016 land survey, with no building mapped today.']);
  if (A('nextdoor')) r.push([1, 'New project next door', 'A building permit of $2.5M or more was issued for an adjoining lot in the last 30 months.']);
  if (A('indvacant')) r.push([2, 'Vacant industrial land', 'Listed as vacant in Metro Vancouver\'s 2025 industrial land inventory.']);
  if (A('vacant')) r.push([2, 'No building mapped', `${G.acres(l.area)} ac with no building in the December 2026 map data.`]);
  if (A('parking')) r.push([2, 'Mostly surface parking', `Buildings cover ${pct}% of the site.`]);
  if (A('lowcover')) r.push([2, `${100 - pct}% open surface`, `Buildings cover ${G.sf(l.fp)} SF of a ${G.sf(l.area)} SF site.`]);
  if (A('oversized')) r.push([2, 'Much larger than a typical lot', `${G.sf(l.area)} SF, more than three times the typical house lot in ${l.muni}.`]);
  if (A('toa')) { const f = TOA[l.toa]; r.push([3, `Transit area: ${f[0]} FAR, ${f[1]} storeys`, `${l.gfa / l.area < .05 ? 'Almost nothing' : `About ${(l.gfa / l.area).toFixed(1)} FAR`} is built today. The Province sets ${f[0]} FAR as the minimum a city must allow here, ${f[2]} (${station(l)}), where zoning permits homes.`]); }
  if (A('peer')) r.push([3, `Built to ${(l.gfa / l.area).toFixed(1)} FAR, peers reach ${l.far}`, 'Peers are newer or larger buildings in the same zone or the same city and use.']);
  if (A('row')) r.push([3, 'Low-rise neighbours on both sides', 'Adjoining lots also sit far below the transit-area density, so an assembly is possible.']);
  return r.sort((a, b) => 0);
}
export function notes(l) {          // facts that cut against a deal
  const n = [], A = k => has(l.sig, k);
  if (A('listed')) n.push('Known marketed: excluded from the radar.'); if (A('project')) n.push('New building permit issued: excluded from the radar.'); if (A('nonmarket')) n.push('Non-market housing: excluded from the radar.');
  if (A('alr')) n.push('In the Agricultural Land Reserve.'); if (A('reserve')) n.push('First Nations land.'); if (A('nearaddr')) n.push('Address matched from the nearest point. Confirm with the PID.');
  if (l.own) n.push(`${OWNER[l.own]} ownership on record.`); return n;
}
export function station(l) { let b = null, bd = 1e9; for (const s of META.stations) { const d = Math.hypot(s[1] - l.c[0], s[2] - l.c[1]); if (d < bd) { bd = d; b = s; } } return b ? b[0] : ''; }
export function ownerOf(l) { const t = title(l.id); if (t?.owner) return { name: t.owner, src: 'your title record', mine: true }; if (l.own && l.own !== 6) { const city = l.own === 1 ? (/Rural/.test(l.muni) ? 'Regional or local government' : `${l.muni} (local government)`) : OWNER[l.own]; return { name: city, src: 'ParcelMap BC', pub: true }; } return null; }

// density you can lean on for this lot
export function allowed(l) { const t = TOA[l.toa]; if (t && l.use !== 3) return { far: t[0], sto: t[1], why: `Provincial transit area, ${t[2]}`, hard: true }; if (has(l.sig, 'alr')) return { far: .1, sto: 2, why: 'In the Agricultural Land Reserve, where house size and count are limited', hard: false }; if (l.use === 1 && l.area > 4050) return { far: .35, sto: 2, why: 'Lots over 4,050 m² are exempt from the small-scale housing rules, so the local zoning decides', hard: false }; if (l.use === 1) return { far: 1, sto: 3, why: 'Three-storey small-scale housing, 3 to 6 homes on most serviced lots', hard: false }; return { far: l.far, sto: l.sto, why: 'Comparable buildings nearby', peer: true, hard: false }; }

// envelope: lot shape less an assumed setback, times floors
export function envelope(polys, inset, floors, far) {
  const site = polys.length > 1 ? G.merge(polys) : polys.map(G.ccw), land = Math.abs(G.total(site)); let plate = G.offset(site, -inset), A = Math.max(0, G.total(plate)); const raw = A * floors, cap = far ? land * far : Infinity, capped = raw > cap * 1.001;
  if (capped) { let a = inset, b = inset + Math.sqrt(land); for (let k = 0; k < 18; k++) { const m = (a + b) / 2, q = G.offset(site, -m), v = Math.max(0, G.total(q)); if (v * floors > cap) a = m; else { b = m; if (v > 0) { plate = q; A = v; } } } } // a taller building gets a slimmer floor plate
  return { site, plate, A, land, floors, raw, capped, gross: Math.min(raw, cap) };
}

// lots that share a boundary with any lot in the group
export function neighbours(group, tiles) {
  const out = [], ids = new Set(group.map(g => g.id)), polys = group.map(g => G.ccw(g.poly)); let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const p of polys) for (const q of p) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  for (const t of tiles) {
    const X = t.x * 1024, Y = t.y * 1024; if (X > x1 + 600 || Y > y1 + 600 || X + 1024 < x0 - 600 || Y + 1024 < y0 - 600) continue; const d = t.d; d.ls ||= starts(d.pn, 2);
    for (let i = 0; i < d.pn.length; i++) {
      let a0 = 1e9, b0 = 1e9, a1 = -1e9, b1 = -1e9; for (let j = d.ls[i]; j < d.ls[i + 1]; j += 2) { const a = X + d.pxy[j] / 16, b = Y + d.pxy[j + 1] / 16; if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b; }
      if (a0 > x1 + 1 || b0 > y1 + 1 || a1 < x0 - 1 || b1 < y0 - 1) continue; const id = d.pid[i] ? String(d.pid[i]) : `${t.key}:${i}`; if (ids.has(id)) continue;
      const p = G.ccw(polyOf(d, t.x, t.y, i)); let s = 0; for (const q of polys) s += G.shared(q, p); if (s < 3) continue; const l = lotOf(t.key, d, i); l.edge = s; out.push(l); ids.add(id);
    }
  }
  const main = group[0], rate = l => Math.min(1, l.edge / 30) * 3 + (l.lens ? 2 : 0) + (l.use === main.use ? 1.5 : 0) - (l.own && l.own !== main.own ? 3 : 0) - (l.use === 6 || l.use === 4 ? 4 : 0) - Math.min(3, l.gfa / Math.max(1, l.area)) - (l.units > 8 ? 2 : 0) + Math.min(1, l.area / main.area);
  return out.sort((a, b) => rate(b) - rate(a));
}

export const links = l => { const [la, lo] = G.toLatLon(...l.c); return { map: `https://www.google.com/maps/search/?api=1&query=${la.toFixed(6)},${lo.toFixed(6)}`, street: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${la.toFixed(6)},${lo.toFixed(6)}`, ltsa: 'https://ltsa.ca/', bca: 'https://www.bcassessment.ca/' }; };
export const types = [['Any type', null], ['Industrial & commercial', u => u === 2 || u === 3], ['Apartments & mixed', u => u === 7], ['House lots', u => u === 1], ['Vacant land', (u, s) => has(s, 'vacant') || has(s, 'indvacant') || has(s, 'parking')]];
