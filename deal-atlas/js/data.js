// Reads the baked region index, lot tiles, public records and search shards.
import { load, starts, usePacks } from './decode.js';
const base = new URL('../data', import.meta.url).href;
export const R = {};                                   // region index: one row per flagged lot
export let META = {};
const cache = new Map(), shard = new Map();
export async function open(setup) { const pk = document.querySelector('meta[name=data-packs]'); if (pk) { const ix = await fetch(new URL(pk.content, document.baseURI)).then(r => r.json()); usePacks(ix, base); setup?.(ix, base); } const r = await load(`${base}/region.bin`); Object.assign(R, r); META = r.m; META.base = base; R.n = r.x.length; R.byPid = new Map(); for (let i = 0; i < R.n; i++) if (r.pid[i]) R.byPid.set(r.pid[i], i); return META; }
export function tile(key) { if (!cache.has(key)) { const p = load(`${base}/t/${key}.bin`).catch(e => { cache.delete(key); throw e; }); cache.set(key, p); if (cache.size > 40) cache.delete(cache.keys().next().value); } return cache.get(key); }
const part = (name) => { if (META.shards && !META.shards.includes(name.slice(2))) return Promise.resolve(null); if (!shard.has(name)) shard.set(name, load(`${base}/${name}.bin`).catch(() => null)); return shard.get(name); };
let rec, pub; export const records = () => rec ||= fetch(`${base}/records.bin`).then(async r => { const b = new Uint8Array(await r.arrayBuffer()); return JSON.parse(b[0] === 0x1f ? await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(b)); }).catch(() => ({}));
export const publicLots = () => pub ||= load(`${base}/public.bin`);

// PID -> { key, i }
export async function findPid(pid) { const s = await part(`s/p${Math.floor(pid / 1e6)}`); if (!s) return null; let a = 0, b = s.pid.length - 1; while (a <= b) { const m = a + b >> 1; if (s.pid[m] === pid) return { key: META.tiles[s.tile[m]], i: s.idx[m] }; s.pid[m] < pid ? a = m + 1 : b = m - 1; } return null; }
const norm = s => s.toLowerCase().replace(/\b(street|avenue|road|drive|crescent|place|court|boulevard|highway|parkway|terrace|east|west|north|south|av)\b/g, w => ({ street: 'st', avenue: 'ave', av: 'ave', road: 'rd', drive: 'dr', crescent: 'cres', place: 'pl', court: 'crt', boulevard: 'blvd', highway: 'hwy', parkway: 'pkwy', terrace: 'terr', east: 'e', west: 'w', north: 'n', south: 's' })[w]).replace(/[^a-z0-9]+/g, ' ').trim();
export async function findAddress(text) {
  let q = norm(text), city = ''; for (const m of META.munis) { const n = norm(m); if (n && n !== 'other' && q.endsWith(' ' + n)) { city = m; q = q.slice(0, -n.length - 1).trim(); break; } }
  const m = q.match(/^(\d{1,6}) (.+)$/); let num = 0, st = q; if (m && !/^(st|nd|rd|th)\b/.test(m[2]) && !/^(st|ave|street)$/.test(m[2])) { num = +m[1]; st = m[2]; }
  let key = st.replace(/ /g, ''); const dir = st.match(/^(e|w|n|s) (.+)/); if (key.length < 2) return [];
  const words = st.split(' '), out = [];
  for (const k of new Set([key.slice(0, 2), dir ? dir[2].replace(/ /g, '').slice(0, 2) : key.slice(0, 2)])) {
    const s = await part(`s/a${k}`); if (!s) continue; const o = starts(s.n);
    s.m.streets.forEach(([name, mu], j) => {
      const n = norm(name), have = n.split(' '); if (city && META.munis[mu] !== city) return; if (!words.every(w => have.some(h => h.startsWith(w)))) return;
      const exact = have.length === words.length ? 0 : 1;
      if (!num) { const c = o[j] + (s.n[j] >> 1); out.push({ street: name, muni: META.munis[mu], num: 0, key: META.tiles[s.tile[c]], i: s.idx[c], d: 500 + exact * 50 - Math.min(99, s.n[j]) }); return; }
      let b = -1, bd = 1e9; for (let c = o[j]; c < o[j + 1]; c++) { const d = Math.abs(s.num[c] - num); if (d < bd) { bd = d; b = c; } }
      if (b >= 0 && bd <= 30) out.push({ street: name, muni: META.munis[mu], num: s.num[b], near: bd ? num : 0, key: META.tiles[s.tile[b]], i: s.idx[b], d: bd * 10 + exact });
    });
  }
  const seen = new Set(); return out.sort((a, b) => a.d - b.d).filter(r => { const k = r.key + r.i; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 14);
}
export function findPlaces(text) { const q = text.toLowerCase(); return [...META.places.map(p => ({ name: p[0], x: p[1], y: p[2], big: p[3] })), ...META.stations.map(s => ({ name: s[0], x: s[1], y: s[2], stn: 1 }))].filter(p => p.name.toLowerCase().includes(q)).sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q) || (b.big || 0) - (a.big || 0)).slice(0, 6); }
