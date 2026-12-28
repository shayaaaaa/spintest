// Persistent progress stored in localStorage (works offline, stays on this device).
// Every save writes a main copy and a backup copy; loading falls back to the backup if the main one is unreadable.
import { weaponById } from './data.js';

const KEY = 'deadeye-outpost-save-v1';
const BACKUP = KEY + '-backup';

function defaults() {
  return {
    v: 1,
    upgV: 3,                     // upgrade-level scale (2 = 10-15 level tracks, 3 = 40-50 level tracks)
    cash: 300,
    unlocked: 0,                 // highest campaign mission index that can be played
    stars: [],                   // stars[i] = best stars for mission i
    owned: { ranger: true, service: true },
    upg: { ranger: { dmg: 0, mag: 0, rel: 0, stb: 0 } },
    loadout: { sniper: 'ranger', auto: null, pistol: 'service', rocket: null },
    items: { focus: 1, strike: 1, repair: 1 },
    wall: 0,
    best: { farm: 0, town: 0, yard: 0 },
    stats: { kills: 0, heads: 0, shots: 0, hits: 0 },
    settings: { sens: 1.0, invertY: false, sound: true, quality: 'auto', killcam: true },
    // Horde mode has its own progress and its own currency (DNA)
    horde: { dna: 0, unlocked: 0, stars: [], best: 0, units: { walker: true, runner: true }, mut: {}, abil: { fog: 1 }, income: 0, group: 1 },
    pvp: { held: 0, broke: 0 },  // best times in seconds: longest hold as the sniper, fastest break as the horde
  };
}

function merge(base, over) {
  if (!over || typeof over !== 'object') return base;
  for (const k of Object.keys(over)) {
    const v = over[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = merge(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}

// Saves from before the longer upgrade tracks: convert each level so the player keeps at least the same power.
function migrateLevels(m) {
  const cap = (x, n) => Math.max(0, Math.min(n, x));
  for (const [id, u] of Object.entries(m.upg || {})) {
    const w = weaponById(id);
    const mg = u.mag || 0;
    u.dmg = cap(Math.ceil((u.dmg || 0) * 1.72), 15);
    u.rel = cap(Math.ceil((u.rel || 0) * 2.72), 10);
    u.stb = cap(Math.ceil((u.stb || 0) * 3.08), 10);
    u.mag = cap(w.cls === 'rocket' ? ([0, 2, 5][mg] ?? 5) : w.cls === 'sniper' ? mg * 2 : Math.ceil(mg * 2.6), 10);
  }
  m.wall = [0, 2, 4, 6, 9, 12][m.wall] ?? cap(m.wall, 12);
  const H = m.horde;
  for (const k of Object.keys(H.mut || {})) H.mut[k] = cap(Math.ceil(H.mut[k] * 2.15), 15);
  for (const k of Object.keys(H.abil || {})) { const l = H.abil[k]; if (l > 1) H.abil[k] = cap(1 + Math.ceil((l - 1) * 2.86), 11); }
  H.income = cap(Math.ceil((H.income || 0) * 2), 12);
  m.upgV = 2;
}

// Saves from the 10-15 level tracks: move each level onto the 40-50 level scale without losing any power.
// Damage, wall, mutations and brain income keep the same step per level, so only the others change.
function migrateV3(m) {
  const cap = (x, n) => Math.max(0, Math.min(n, x));
  const up = (x, k) => Math.ceil((x || 0) * k - 1e-9);
  for (const [id, u] of Object.entries(m.upg || {})) {
    const w = weaponById(id);
    u.mag = cap(up(u.mag, 2), 40);
    u.rel = cap(up(u.rel, 2.2), 40);
    u.stb = cap(up(u.stb, w.cls === 'rocket' ? 2 : 3.4), 40);
  }
  const H = m.horde;
  for (const k of Object.keys(H.abil || {})) { const l = H.abil[k]; if (l > 1) H.abil[k] = cap(1 + (l - 1) * 3, 41); }
  m.upgV = 3;
}

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return s && s.v === 1 ? s : null;
  } catch (e) { return null; }
}

function load() {
  try {
    const s = read(KEY) || read(BACKUP);
    if (s) {
      {
        const m = merge(defaults(), s);
        // saves from before weapon classes had a single equipped rifle
        if (!s.loadout && s.equipped) m.loadout.sniper = s.equipped;
        delete m.equipped;
        m.owned.service = true;
        if (!m.loadout.pistol) m.loadout.pistol = 'service';
        if (!s.upgV) migrateLevels(m);
        if (m.upgV < 3) migrateV3(m);
        return m;
      }
    }
  } catch (e) { /* storage unavailable */ }
  return defaults();
}

export const save = load();

export function persist() {
  try {
    save.savedAt = Date.now();
    const json = JSON.stringify(save);
    localStorage.setItem(KEY, json);
    localStorage.setItem(BACKUP, json);
  } catch (e) { /* storage full or unavailable */ }
}

export function resetSave() {
  const d = defaults();
  d.settings = { ...save.settings };
  for (const k of Object.keys(save)) delete save[k];
  Object.assign(save, d);
  persist();
}

export function upgOf(id) {
  if (!save.upg[id]) save.upg[id] = { dmg: 0, mag: 0, rel: 0, stb: 0 };
  return save.upg[id];
}
