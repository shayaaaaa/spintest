// In-app alerts. Checked each time the app opens; nothing is sent anywhere about what you saved.
import { db, save } from './store.js';
import { META, R, records } from './data.js';
import { byId, lotOf, maturity, reasons } from './model.js';
import * as G from './geo.js';

const today = () => new Date().toLocaleDateString('en-CA');
export const unread = () => db.alerts.filter(a => a.un).length;
function push(key, a) { if (db.seen[key]) return false; db.seen[key] = 1; db.alerts.unshift({ id: key, at: Date.now(), un: true, ...a }); db.alerts.length = Math.min(db.alerts.length, 120); return true; }
export const snap = l => ({ lo: l.lo, hi: l.hi, land: l.land, impr: l.impr, sig: l.sig, zone: l.zone, own: l.own, data: META.data });

export async function checkLocal(match) {
  const now = today(); let n = 0;
  for (const [id, s] of Object.entries(db.saved)) if (s.follow && s.follow <= now) n += push(`f:${id}:${s.follow}`, { c: 6, ref: id, title: `Follow up: ${s.name}`, text: s.follow === now ? 'Due today.' : `Was due ${s.follow}.` });
  for (const [id, t] of Object.entries(db.titles)) { const m = maturity(t); if (!m || m.months > 12 || m.months < -2) continue; const k = m.months <= 3 ? 3 : m.months <= 6 ? 6 : 12; n += push(`m:${id}:${m.date}:${k}`, { c: 1, ref: id, title: `Loan maturity ${m.months <= 0 ? 'reached' : `in about ${m.months} mo`}: ${t.name || G.pidText(+id)}`, text: `${m.date}, from your title record.` }); }
  for (const q of db.searches) {
    const have = new Set(q.pids), fresh = []; for (let i = 0; i < R.n; i++) if (R.pid[i] && match(q.f, i) && !have.has(R.pid[i])) fresh.push(R.pid[i]);
    if (fresh.length) { n += push(`q:${q.id}:${META.data}:${fresh.length}:${fresh[0]}`, { c: 4, search: q.id, ref: String(fresh[0]), title: `${fresh.length} new ${fresh.length === 1 ? 'match' : 'matches'}: ${q.name}`, text: 'Opens the strongest one. The full list is under Filter.' }); q.pids = q.pids.concat(fresh); }
  }
  for (const [id, s] of Object.entries(db.saved)) {
    if (!s.snap || s.snap.data === META.data) continue; const l = await byId(id).catch(() => null); if (!l) continue; const d = [], a = s.snap;
    if (l.hi !== a.hi || l.lo !== a.lo) d.push(`Range is now ${G.range(l.lo, l.hi)} (was ${G.range(a.lo, a.hi)}).`); if (l.zone !== a.zone) d.push(`Zoning is now ${l.zone || 'blank'} (was ${a.zone || 'blank'}).`); if (l.own !== a.own) d.push('Recorded ownership type changed.');
    const add = l.sig & ~a.sig & 0xffff, gone = a.sig & ~l.sig & 0xffff; if (add) { const r = await reasons({ ...l, sig: add }); if (r.length) d.push(`New signal: ${r.map(x => x[1]).join(', ')}.`); } if (gone) d.push('A signal that was there before has cleared.');
    if (d.length) n += push(`c:${id}:${META.data}`, { c: 5, ref: id, title: `Changed: ${s.name}`, text: d.join(' ') }); s.snap = snap(l);
  }
  save(); return n;
}

// live city feeds: everything recent is fetched, then compared on this device
export const live = {};           // which feeds answered this time
export async function checkLive() {
  let n = 0; const saved = Object.entries(db.saved), now = today();
  const get = async u => { const c = new AbortController(), t = setTimeout(() => c.abort(), 15000); try { const r = await fetch(u, { signal: c.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); } finally { clearTimeout(t); } };
  try {
    const last = db.seen.permits || META.data, since = new Date(Date.parse(last) - 14 * 864e5).toISOString().slice(0, 10), all = []; // cities post permits late
    for (let o = 0; o < 500; o += 100) { const q = new URLSearchParams({ select: 'permitnumber,issuedate,typeofwork,address,projectvalue,geo_point_2d', where: `issuedate >= date'${since}' and (typeofwork like "New" or typeofwork like "Demolition" or typeofwork like "Salvage")`, order_by: 'issuedate desc', limit: 100, offset: o }); const j = await get(`https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/issued-building-permits/records?${q}`); all.push(...j.results); if (j.results.length < 100) break; }
    for (const p of all) { const g = p.geo_point_2d; if (!g) continue; const [x, y] = G.toScene(g.lat, g.lon); for (const [id, s] of saved) { if (!s.c) continue; const d = Math.hypot(s.c[0] - x, s.c[1] - y); if (d > 90) continue; n += push(`p:${id}:${p.permitnumber}`, { c: 1, ref: id, title: `${p.typeofwork} permit ${d < 22 ? 'at' : 'near'} ${s.name}`, text: `${String(p.address).replace(/, Vancouver.*/, '')}, issued ${p.issuedate}${p.projectvalue ? `, $${G.int(p.projectvalue)}` : ''}. ${p.permitnumber}` }); } }
    const demo = all.filter(p => /Demol|Salvage/.test(p.typeofwork) && p.issuedate >= last).length; if (demo && db.seen.permits && db.seen.permits !== now) n += push(`v:${now}`, { c: 1, title: `${demo} new demolition or salvage ${demo === 1 ? 'permit' : 'permits'} in Vancouver`, text: `Issued since ${last}. They join the radar at the next data refresh.` });
    db.seen.permits = now; live.van = true;
  } catch (e) { console.info('Vancouver permit feed not reachable', e.message); }
  const sur = saved.filter(([, s]) => s.muni === 'Surrey'); if (sur.length) try {
    const j = await get(`https://gisservices.surrey.ca/arcgis/rest/services/OpenData/MapServer/167/query?${new URLSearchParams({ where: "STATUS NOT IN ('Concluded','Closed','Cancelled')", outFields: 'PROJECT_NO,STATUS', returnGeometry: 'false', f: 'json' })}`), map = new Map((j.features || []).map(f => [f.attributes.PROJECT_NO, (f.attributes.STATUS || '').trim()])), rec = await records();
    live.sur = true; if (map.size) for (const [id, s] of sur) for (const e of rec[id] || []) if (e.k === 'app') { const st = map.get(e.n) || 'closed or concluded', old = (s.apps ||= {})[e.n] || e.s; if (st !== old) { n += push(`s:${id}:${e.n}:${st}`, { c: 1, ref: id, title: `Application moved: ${s.name}`, text: `${e.n} is now ${st} (was ${old}).` }); } s.apps[e.n] = st; }
  } catch (e) { console.info('Surrey feed not reachable', e.message); }
  db.seen.checked = Date.now(); save(); return n;
}
void lotOf;
