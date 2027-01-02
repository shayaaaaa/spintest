// Everything the user adds lives in this browser only.
const KEY = 'deal-atlas-v1';
const blank = () => ({ saved: {}, scenarios: [], titles: {}, listing: {}, searches: [], alerts: [], seen: {}, view: null, scanned: 0, prefs: {} });
let d; try { d = { ...blank(), ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { d = blank(); }
const subs = new Set(); let t = 0;
export const db = d;
export function save(now) { const w = () => { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { console.warn('not saved', e); } }; clearTimeout(t); now ? w() : t = setTimeout(w, 150); for (const f of subs) f(); }
export const watch = f => subs.add(f);
addEventListener('pagehide', () => save(true));
export function exportAll() { return JSON.stringify(d, null, 1); }
export function importAll(text) { const j = JSON.parse(text); if (!j || typeof j !== 'object' || !('saved' in j)) throw new Error('This is not a Deal Atlas backup.'); for (const k in blank()) if (k in j) d[k] = j[k]; save(true); }
export function clearAll() { Object.assign(d, blank()); save(true); }
