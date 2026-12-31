// PvP: one player is the sniper, the other sends the horde. The sniper's phone runs the fight, so aiming never waits for
// the other phone; it sends the horde's phone a picture of the field 12 times a second, and hears what to send in.
// Both start from nothing and buy everything during the match. It ends when the wall falls.
import * as THREE from './three.module.min.js';
import { BASE_FOV, EYE, WALL_Z, WALL_HALF, HORDE_UNITS, MAPS, DEFENDER_SLOTS, weaponStats, weaponById } from './data.js';
import { DEPLOY, RING, UNIT_RING_MAT, fmtTime } from './horde.js';
import { DuelSound } from './duel-sound.js';
import { buildHumanoid, buildWeapon, lam, BOX } from './models.js';

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const V = new THREE.Vector3(), V2 = new THREE.Vector3(), COL = new THREE.Color();

export const PVP_VERSION = 4;   // both phones must agree on the rules and the messages: raise it when either changes

export const DUEL = {
  wall: 3000, wallStep: 1000,
  cash: 200, cashRate: 7,            // dollars at the start and per second; the rest comes from kills
  brains: 60, brainRate: 4,          // brains at the start and per second
  bite: 0.02,                        // brains for each point of wall damage
  bounty: 1.5,                       // dollars for a kill, for each brain it cost
  maxUnits: 90,                      // of the horde on the field at once
  ready: 3.5,                        // seconds to get ready
  moonEvery: 180, moonFor: 30,       // blood moon: both earn double
  crateDrops: [[1.5, 7], [56, 5]],   // supply crates, [second, how many]: seven to open the match (they land at 0:07 to 0:19) and five at 1:02 to 1:10
  crateGap: 2, crateEvery: 55,       // seconds between the crates of a drop; later they come one at a time
  alarm: 0.15,                       // of the wall left: the sniper's screen flashes red
  // As the match goes on the horde gets tougher and hungrier by itself, so no wall holds for ever (per minute, and its square).
  tough: [0.04, 0.13], hungry: [0.1, 0.08],
  snaps: 12,
};
const tougher = min => 1 + DUEL.tough[0] * min + DUEL.tough[1] * min * min;
export const hungrier = min => 1 + DUEL.hungry[0] * min + DUEL.hungry[1] * min * min;

const RIFLES = ['ranger', 'vulture', 'longbow', 'thunder', 'phantom'], AUTOS = ['viper', 'ironclad', 'grinder'], ROCKETS = ['thumper', 'hydra'];
const BREEDS = ['soldier', 'bloater', 'brute', 'boss'], BREED_NAME = { soldier: 'Soldiers', bloater: 'Bloaters', brute: 'Brutes', boss: 'Butchers' };
const rise = (base, k) => L => Math.round(base * k ** L / 5) * 5;
// Everything there is to buy. `now` tells what the next level gives.
export const SHOP = {
  sniper: [
    { key: 'dmg', name: 'Damage', price: rise(100, 1.32), now: () => '+20%, all guns' },
    { key: 'speed', name: 'Speed', price: rise(90, 1.32), max: 15, now: () => '+10% fire, reload' },
    { key: 'mag', name: 'Magazine', price: rise(70, 1.32), max: 12, now: () => '+25% rounds' },
    { key: 'rifle', name: 'Rifle', price: L => [350, 900, 2000, 4000][L], max: 4, now: L => weaponById(RIFLES[L + 1]).name },
    { key: 'auto', name: 'Machine gun', price: L => [280, 1000, 2400][L], max: 3, now: L => weaponById(AUTOS[L]).name },
    { key: 'rocket', name: 'Launcher', price: L => [800, 2600][L], max: 2, now: L => weaponById(ROCKETS[L]).name },
    { key: 'repair', name: 'Repair', price: rise(140, 1.4), now: () => 'Wall +35%' },
    { key: 'wall', name: 'Stronger wall', price: rise(200, 1.45), now: () => `+${DUEL.wallStep} strength` },
    { key: 'flare', name: 'Flare', price: () => 80, now: () => 'Ends fog, shows fakes' },
    { key: 'strike', name: 'Mortar', price: rise(260, 1.1), now: () => '12 shells' },
  ],
  horde: [
    { key: 'breed', name: 'New breed', price: L => [50, 80, 130, 260][L], max: 4, now: L => BREED_NAME[BREEDS[L]] },
    { key: 'hunger', name: 'Hunger', price: rise(80, 1.42), now: () => '+20% brains' },
    { key: 'hp', name: 'Thick skin', price: rise(90, 1.32), now: () => '+20% health' },
    { key: 'claws', name: 'Claws', price: rise(90, 1.32), now: () => '+25% wall damage' },
    { key: 'legs', name: 'Legs', price: rise(80, 1.4), max: 8, now: () => '+8% speed' },
    { key: 'fog', name: 'Fog', price: rise(90, 1.5), max: 6, now: () => '2 s longer' },
    { key: 'decoy', name: 'Fakes', price: rise(70, 1.5), max: 6, now: () => '3 more each time' },
    { key: 'roar', name: 'Roar', price: rise(110, 1.5), max: 6, now: L => L ? '2 s longer' : 'Horde runs for 8 s' },
  ],
};
export const TRICKS = [
  { key: 'fog', name: 'Fog', cd: 34, time: L => 8 + 2 * L },
  { key: 'decoy', name: 'Fakes', cd: 26, time: () => 0 },
  { key: 'roar', name: 'Roar', cd: 30, time: L => 6 + 2 * L },
];
// Prices of their own: against one rifle, many cheap bodies count for more than against Horde mode's machine guns.
const COST = { walker: 14, runner: 15, soldier: 15, bloater: 18, brute: 25, boss: 100 };
const UNITS = HORDE_UNITS.map(u => ({ ...u, once: false, cost: COST[u.key], cd: u.key === 'boss' ? 40 : u.cd }));
export const duelUnit = key => UNITS.find(u => u.key === key);
export const duelUnits = lv => ['walker', 'runner', ...BREEDS.slice(0, lv.breed)];
export const PACKS = [1, 5, 10];
const KINDS = ['walker', 'runner', 'soldier', 'bloater', 'brute', 'boss'];
export function duelPrice(side, key, lv) { const it = SHOP[side].find(x => x.key === key), L = lv[key]; return L >= (it.max ?? 99) ? null : it.price(L); }

// A gun with this match's upgrades.
function gun(id, lv) {
  const w = weaponStats(id), s = 1 + 0.1 * lv.speed;
  return { ...w, dmg: Math.round(w.dmg * (1 + 0.2 * lv.dmg)), bolt: w.bolt / s, reload: Math.max(1, w.reload / s), rate: s, recoil: w.recoil / s, heat: w.heat / s,
    mag: w.cls === 'rocket' ? w.mag + Math.floor(lv.mag / 3) : Math.round(w.mag * (1 + 0.25 * lv.mag)) };
}

// ---------------------------------------------------------------- the picture of the field: one row of 10 bytes for each infected, then 8 for each crate
const HEAD = 40, ROW = 10, BOX_ROW = 8, S = { walk: 0, attack: 1, rise: 2 }, STATE = ['walk', 'attack', 'rise'];
export const FLAG = { scoped: 1, reloading: 2, shopping: 4, fog: 8, roar: 16, moon: 32, flare: 64 };
function pack(g) {
  const D = g.duel, live = g.zombies.filter(z => z.alive), b = new DataView(new ArrayBuffer(HEAD + live.length * ROW + D.boxes.length * BOX_ROW));
  b.setUint8(0, 2);
  b.setUint8(1, (g.scopeShown ? 1 : 0) | (g.reloading > 0 ? 2 : 0) | (D.shopping ? 4 : 0) | (g.fogT > 0 ? 8 : 0) | (g.roarT > 0 ? 16 : 0) | (D.moon ? 32 : 0) | (D.flareT > 0 ? 64 : 0));
  b.setUint16(2, D.seq = (D.seq + 1) & 65535);
  b.setFloat32(4, D.t); b.setFloat32(8, g.wallHp); b.setFloat32(12, g.wallMax); b.setFloat32(16, D.brains); b.setFloat32(20, D.income);
  b.setInt16(24, g.yaw * 1e4); b.setInt16(26, g.pitch * 1e4);
  TRICKS.forEach((a, i) => b.setUint8(28 + i, Math.min(255, Math.ceil(D.wait[a.key] * 4))));
  b.setUint8(31, Math.min(255, Math.ceil((D.cardCD.boss || 0) * 4)));
  b.setUint8(32, D.boxes.length); b.setUint16(34, live.length); b.setUint32(36, g.stats.kills);
  D.boxes.forEach((C, i) => { const o = HEAD + live.length * ROW + i * BOX_ROW; b.setUint8(o, C.id); b.setUint8(o + 1, Math.ceil(100 * Math.max(0, C.hp) / C.max)); b.setInt16(o + 2, C.x * 100); b.setInt16(o + 4, C.z * 100); b.setUint16(o + 6, C.y * 100); });
  live.forEach((z, i) => {
    const o = HEAD + i * ROW, p = z.pos;
    b.setUint16(o, z.id); b.setUint8(o + 2, KINDS.indexOf(z.type) | (S[z.state] ?? 0) << 4 | (z.decoy ? 128 : 0));
    b.setInt16(o + 3, p.x * 100); b.setInt16(o + 5, p.z * 100);
    b.setUint8(o + 7, Math.round(z.root.rotation.y / (Math.PI * 2) * 256) & 255); b.setUint8(o + 8, Math.ceil(100 * Math.max(0, z.hp) / z.maxHp)); b.setUint8(o + 9, z.lure ? 1 : 0);
  });
  return b.buffer;
}

// ---------------------------------------------------------------- things only a duel has
function buildCrate() {
  const g = new THREE.Group(), box = new THREE.Mesh(BOX, lam(0x9a7440)), band = lam(0xf0b13a);
  box.scale.set(1.7, 1.3, 1.7); box.position.y = 0.65; g.add(box);
  for (const [sx, sy, sz, y] of [[1.76, 0.16, 1.76, 0.3], [1.76, 0.16, 1.76, 1.0]]) { const m = new THREE.Mesh(BOX, band); m.scale.set(sx, sy, sz); m.position.y = y; g.add(m); }
  const chute = new THREE.Group(), cloth = new THREE.Mesh(new THREE.SphereGeometry(2.3, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0xf2ead2, side: THREE.DoubleSide, flatShading: true }));
  cloth.position.y = 4.4; chute.add(cloth);
  const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([[1, 1], [1, -1], [-1, 1], [-1, -1]].flatMap(([a, b]) => [new THREE.Vector3(a * 0.8, 1.3, b * 0.8), new THREE.Vector3(a * 1.6, 4.4, b * 1.6)])), new THREE.LineBasicMaterial({ color: 0xe8e0c8 }));
  chute.add(line); g.add(chute);
  const ring = new THREE.Mesh(RING, new THREE.MeshBasicMaterial({ color: 0xf0b13a, transparent: true, opacity: 0.8, depthWrite: false, fog: false, side: THREE.DoubleSide }));
  ring.scale.setScalar(2.4); ring.position.y = 0.08; ring.renderOrder = 4; g.add(ring);
  const arrow = new THREE.Sprite(ARROW ??= arrowMat()); arrow.center.set(0.5, 0); arrow.renderOrder = 9; g.add(arrow);
  return { root: g, box, chute, ring, arrow };
}
// a gold arrow that points down at a crate and can be seen through whatever stands in front
let ARROW;
function arrowMat() {
  const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = 64; c.height = 80;
  x.beginPath(); for (const [a, b] of [[32, 76], [59, 42], [43, 42], [43, 5], [21, 5], [21, 42], [5, 42]]) x.lineTo(a, b); x.closePath();
  x.lineJoin = 'round'; x.lineWidth = 9; x.strokeStyle = '#2a1c06'; x.stroke(); x.fillStyle = '#ffce3d'; x.fill();
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, fog: false, toneMapped: false });
}
// The sniper as the horde sees them: on the tower, turned the way they look, with a red line while they look through the scope.
function buildRival() {
  const S0 = DEFENDER_SLOTS.tower, m = buildHumanoid({ human: true, skin: 0xe0ac69, shirt: 0x4e5a39, pants: 0x3b4229, vest: 0x2f3524, helmet: true, hair: null, shoe: 0x22201c, scale: 1.05 });
  m.root.position.set(S0.x, S0.y, S0.z);
  const { group } = buildWeapon(weaponStats('ranger'));
  if (group.userData.hands) group.userData.hands.visible = false;
  group.rotation.y = Math.PI; group.position.set(0.13, 1.08, 0.3); m.body.add(group);
  m.shR.rotation.x = -1.3; m.shL.rotation.x = -1.45; m.shL.rotation.z = -0.35;
  const mark = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 4), new THREE.MeshBasicMaterial({ color: 0xff3a2a, fog: false }));
  mark.scale.set(0.4, -0.6, 0.4); mark.position.y = 2.7; m.root.add(mark);
  const laser = new THREE.Mesh(BOX, new THREE.MeshBasicMaterial({ color: 0xff3a2a, transparent: true, opacity: 0.75, depthWrite: false, fog: false }));
  laser.visible = false;
  return { root: m.root, laser };
}
let MARKS = null;
function flareMark(decoy) {   // floats over everyone while a flare burns: red over the real ones, white over fakes
  if (!MARKS) MARKS = [0xff3a2a, 0xffffff].map(color => new THREE.MeshBasicMaterial({ color, fog: false, depthTest: false, transparent: true, opacity: 0.9 }));
  const m = new THREE.Mesh(BOX, MARKS[+decoy]); m.renderOrder = 5;
  m.scale.set(...(decoy ? [0.5, 0.12, 0.12] : [0.22, 0.22, 0.22])); m.rotation.z = Math.PI / 4;
  return m;
}

// ---------------------------------------------------------------- methods mixed into Game
export const DuelMixin = {
  // Do I send the horde, in Horde mode or in a duel?
  get commander() { return this.mode === 'horde' || (this.mode === 'duel' && this.duel.role === 'horde'); },
  get bag() { return this.duel ? this.duel.bag : null; },

  // bot: this phone runs the fight whichever side the player is on, and the bot plays the other side.
  startDuel({ role, map, link, bot = null }) {
    this.bankProgress(true);
    this.endDuel();
    this.herdOn = false;
    this.mode = 'duel';
    this.level = { type: 'duel', map, name: 'PvP' };
    const D = this.duel = {
      role, link, map, bot, host: role === 'sniper' || !!bot, t: -DUEL.ready, seq: 0, snapT: 0, ids: 0, out: [],
      cash: DUEL.cash, brains: DUEL.brains, income: DUEL.brainRate,
      lv: { sniper: Object.fromEntries(SHOP.sniper.map(i => [i.key, 0])), horde: Object.fromEntries(SHOP.horde.map(i => [i.key, 0])) },
      bag: { flare: 1, strike: 0 }, wait: { fog: 0, decoy: 0, roar: 0 }, cardCD: {},
      moon: false, moonK: 0, fogK: 0, flareT: 0, boxes: [], drops: [], boxIds: 0, opened: new Set(), dropN: 0, crateT: DUEL.crateEvery, crates: { sniper: 0, horde: 0 },
      sel: 'walker', pack: 1, sent: 0, count: 0, tick: 4, shopping: false, flags: 0,
      puppets: new Map(), gone: new Set(),
    };
    this.snd = this.quiet ? this.audio : new DuelSound(this);
    this.fogT = 0; this.roarT = 0; this.roarPow = 1.6; this.fogPuffT = 0; this.burrowN = 0;
    this.wallMax = DUEL.wall;
    this.begin(map);
    this.wallMax = this.wallHp = DUEL.wall;
    if (D.host) this.duelRefit();
    if (role === 'sniper') this.gun.setWeapon(this.cur.w);
    else {
      this.hordeRoot = new THREE.Group(); this.scene.add(this.hordeRoot);
      this.makeDeployZone();
      D.rival = buildRival(); this.hordeRoot.add(D.rival.root, D.rival.laser);
      this.rig = { x: 0, z: -38, d: 84 }; this.camLook = null;
      this.camera.fov = BASE_FOV; this.camera.updateProjectionMatrix();
    }
    const lights = []; this.world.root.traverse(o => { if (o.isLight) lights.push(o); });
    D.sky = this.world.root.children[0].material;
    D.lights = lights.map(l => ({ l, color: l.color.clone(), ground: l.groundColor?.clone() }));
    this.ui.duelStart();
    this.ui.banner(role === 'sniper' ? 'HOLD THE WALL' : 'BREAK THE WALL', role === 'sniper' ? 'Shoot, earn dollars, buy upgrades' : 'Tap the green zone to send zombies');
    this.audio.play('hit', { gain: 0.6, echo: 0.3 });
    bot?.start(this);
  },

  // Out of a duel for good: back to normal colours and rules.
  endDuel() {
    const D = this.duel;
    if (!D) return;
    D.bot?.stop();
    this.snd.stop(); this.snd = null;
    for (const C of [...D.boxes]) this.duelUncrate(C);
    const M = MAPS[D.map];
    this.scene.fog.near = M.fogNear; this.scene.fog.far = M.fogFar; this.scene.fog.color.set(M.fog); this.scene.background.set(M.fog);
    for (const { l, color, ground } of D.lights) { l.color.copy(color); if (ground) l.groundColor.copy(ground); }
    D.sky.color.setHex(0xffffff);
    this.fogT = 0; this.roarT = 0;
    this.duel = null;
    if (this.mode === 'duel') this.mode = null;
    this.ui.duelStop();
  },

  // The sniper's guns, from what has been bought. Guns that did not change keep their rounds.
  duelRefit() {
    const lv = this.duel.lv.sniper, ids = { sniper: RIFLES[lv.rifle], auto: AUTOS[lv.auto - 1], pistol: 'service', rocket: ROCKETS[lv.rocket - 1] }, old = this.slots, held = this.cur?.w.id;
    this.slots = {};
    for (const cls of ['sniper', 'auto', 'pistol', 'rocket']) {
      if (!ids[cls]) continue;
      const w = gun(ids[cls], lv), was = old[cls];
      this.slots[cls] = this.duel.fitted && was ? { ...was, w, ammo: was.w.id === w.id ? was.ammo + (was.reloading > 0 ? 0 : w.mag - was.w.mag) : w.mag, reloading: was.w.id === w.id ? Math.min(was.reloading, w.reload) : 0 }
        : { cls, w, ammo: w.mag, reloading: 0, chamber: 0 };
    }
    this.duel.fitted = true;
    if (!this.slots[this.cls]) this.cls = 'sniper';
    this.cur = this.slots[this.cls];
    if (this.cur.w.id !== held) { if (this.scoped) this.toggleScope(false); this.gun.setWeapon(this.cur.w); this.gun.raise(this.cur.w.swap); }
  },

  // ---------------------------------------------------------- shop
  duelWallet(side = this.duel.role) { const D = this.duel; return side === 'sniper' ? D.cash : D.brains; },
  duelBuy(key, side = this.duel?.role) {
    const D = this.duel, mine = side === D?.role;
    if (!D || this.state !== 'playing' || this.ending) return false;
    const cost = duelPrice(side, key, D.lv[side]);
    if (cost === null || this.duelWallet(side) < cost) return false;
    if (side === 'horde') { D.link.send({ b: key }); D.brains -= cost; D.lv.horde[key]++; this.snd.bought(key); return true; }
    if (key === 'repair' && this.wallHp >= this.wallMax) { if (mine) this.ui.feed('WALL IS ALREADY INTACT', 'dim'); return false; }
    D.cash -= cost;
    const lv = D.lv.sniper; lv[key]++;
    if (key === 'repair') { this.wallHp = Math.min(this.wallMax, this.wallHp + this.wallMax * 0.35); }
    else if (key === 'wall') { this.wallMax += DUEL.wallStep; this.wallHp += DUEL.wallStep; }
    else if (key === 'flare' || key === 'strike') D.bag[key]++;
    else this.duelRefit();
    if (mine) this.snd.bought(key);
    this.world.barricade.setHealth(this.wallHp / this.wallMax);
    return true;
  },
  duelItem(key, side = this.duel.role) {
    const D = this.duel, mine = side === D.role;
    if (side !== 'sniper' || this.state !== 'playing' || this.ending || !(D.bag[key] > 0)) return;
    D.bag[key]--;
    if (key === 'strike') { this.mortar(500 * (1 + 0.2 * D.lv.sniper.dmg)); if (mine) this.snd.mortar(); this.duelTell('THE SNIPER CALLED A MORTAR STRIKE', 'bad', 'mortar'); return; }
    D.flareT = 9; this.fogT = 0;
    if (mine) this.snd.flare();
    const p = new THREE.Vector3(rand(-6, 6), 26, -44);
    for (let i = 0; i < 9; i++) this.later(i, () => this.fx.puff(p.clone().add(V.set(0, -i * 1.4, 0)), 0xfff0c0, 1.6, 1.2, 3, 0.2), true);
    if (mine) this.ui.feed('FLARE UP: WHITE MARKS ARE FAKES', 'good');
    this.duelTell('A FLARE SHOWS YOUR FAKES', 'bad', 'flare');
  },
  duelBounty(z) { return Math.round(duelUnit(z.type).cost * DUEL.bounty); },
  // wall damage feeds the horde
  duelBite(n, z) {
    const D = this.duel;
    if (D.host && !z.own) D.brains += n * DUEL.bite * (D.moon ? 2 : 1);
    if (D.role === 'horde') this.snd.bite();
    D.bot?.bitten(n, z);
  },
  duelPack() {
    const D = this.duel;
    D.pack = PACKS[(PACKS.indexOf(D.pack) + 1) % PACKS.length];
    this.ui.feed(D.pack === 1 ? 'EACH TAP SENDS 1 ZOMBIE' : `EACH TAP SENDS UP TO ${D.pack}`, 'good');
    this.audio.ui();
  },
  // money earned; a blood moon doubles it
  earn(n) {
    if (this.duel) { n = Math.round(n * (this.duel.moon ? 2 : 1)); this.duel.cash += n; }
    this.stats.earned += n;
    return n;
  },

  // ---------------------------------------------------------- the horde's orders
  // On the horde's phone: ask for zombies at this spot. The sniper's phone has the last word.
  duelAsk(key, x, z) {
    const D = this.duel, U = duelUnit(key);
    if (D.t < 0 || !duelUnits(D.lv.horde).includes(key) || (D.cardCD[key] || 0) > 0) return false;
    if (D.brains < U.cost) { this.hint('NOT ENOUGH BRAINS'); return false; }
    if (D.count >= DUEL.maxUnits) { this.hint('THE FIELD IS FULL'); return false; }
    if (z < DEPLOY.zMin || z > DEPLOY.zMax || Math.abs(x) > DEPLOY.xMax) { this.hint('SEND ZOMBIES FROM THE GREEN ZONE'); this.zone.flash = 0.6; return false; }
    if (D.host) { D.bot.eye.sends(key, x, D.pack, () => this.duelDeploy(key, x, z, D.pack)); D.bot.saw(key, x); }
    else {
      D.link.send({ d: [key, +x.toFixed(1), +z.toFixed(1), D.pack] });
      D.brains -= U.cost; D.cardCD[key] = U.cd;
      this.snd.arrive(key, x, z, D.pack);
    }
    const mk = this.marks[this.markIdx++ % this.marks.length];
    mk.mesh.position.set(x, 0.12, z); mk.t = 0.7; mk.mesh.visible = true;
    return true;
  },
  duelTrick(key) {
    const D = this.duel;
    if (D.t < 0 || this.state !== 'playing' || this.ending || D.wait[key] > 0 || (key === 'roar' && !D.lv.horde.roar)) return;
    if (D.host) { D.bot.eye.tricked(key); this.duelHear({ a: key }); }
    else { D.wait[key] = TRICKS.find(a => a.key === key).cd; D.link.send({ a: key }); }
    this.snd.trick(key);
    this.ui.feed({ fog: 'FOG: THE SNIPER CAN BARELY SEE', decoy: 'FAKES SENT: THEY FALL AT ONE HIT', roar: 'ROAR: THE HORDE RUNS' }[key], 'good');
  },

  // On the phone that runs the fight: what the horde asked for.
  duelHear(m) {
    const D = this.duel, me = D?.role === 'sniper';
    if (!D) return;
    if (!D.host) { for (const e of m.e || [m]) this.duelSee(e); return; }
    if (this.state === 'over' || this.ending) return;
    if (m.b) {   // also in the countdown and in a pause, so both phones always agree on what was bought
      const cost = SHOP.horde.some(i => i.key === m.b) ? duelPrice('horde', m.b, D.lv.horde) : null;
      if (cost !== null && D.brains >= cost) { D.brains -= cost; D.lv.horde[m.b]++; if (me && m.b === 'breed') this.snd.omen(D.lv.horde.breed); }
      D.link.send({ lv: D.lv.horde });
    } else if (this.state !== 'playing' || D.t < 0) return;
    else if (m.d) this.duelDeploy(...m.d);
    else if (m.a) {
      const T = TRICKS.find(a => a.key === m.a), L = D.lv.horde[m.a];
      if (!T || D.wait[T.key] > 0 || (T.key === 'roar' && !L)) return;
      D.wait[T.key] = T.cd;
      if (T.key === 'fog') { this.fogT = T.time(L); if (me) { this.snd.trick('fog'); this.ui.feed(D.bag.flare ? 'FOG ROLLS IN: FIRE A FLARE' : 'FOG ROLLS IN', 'bad'); } }
      else if (T.key === 'roar') { this.roarT = T.time(L); if (me) { this.snd.trick('roar'); this.ui.feed('THE HORDE IS RUNNING', 'bad'); } }
      else {
        const kinds = duelUnits(D.lv.horde).filter(k => k !== 'boss'), x0 = rand(-26, 26);
        for (let i = 0; i < 6 + 3 * L; i++) this.duelSpawn(kinds[Math.floor(Math.random() * kinds.length)], clamp(x0 + rand(-13, 13), -DEPLOY.xMax, DEPLOY.xMax), rand(-66, -50), true);
        if (me) this.snd.arrive(kinds[0], x0, -58, 6 + 3 * L);
      }
    }
  },
  duelDeploy(key, x, z, n) {
    const D = this.duel, U = duelUnit(key);
    if (!U || !duelUnits(D.lv.horde).includes(key) || (D.cardCD[key] || 0) > 0.15) return;
    x = clamp(+x || 0, -DEPLOY.xMax, DEPLOY.xMax); z = clamp(+z || 0, DEPLOY.zMin, DEPLOY.zMax);
    let came = 0;
    for (let i = 0; i < Math.min(key === 'boss' ? 1 : PACKS[PACKS.length - 1], n || 1); i++) {
      if (D.brains < U.cost || this.aliveCount() >= DUEL.maxUnits) break;
      const a = i * 2.4, r = 1.25 * Math.sqrt(i);
      this.duelSpawn(key, clamp(x + Math.cos(a) * r, -DEPLOY.xMax, DEPLOY.xMax), clamp(z + Math.sin(a) * r, DEPLOY.zMin, DEPLOY.zMax));
      D.brains -= U.cost; D.cardCD[key] = U.cd; D.sent++; came++;
    }
    if (came) this.snd.arrive(key, x, z, came);
  },
  duelSpawn(key, x, z, decoy = false) {
    const D = this.duel, lv = D.lv.horde;
    if (this.aliveCount() >= DUEL.maxUnits) return;
    for (const o of this.world.obstacles) { const d = Math.hypot(x - o.x, z - o.z); if (d < o.r + 0.8) { const k = (o.r + 0.9) / (d || 1); x = o.x + (x - o.x) * k; z = o.z + (z - o.z) * k; } }
    const zb = this.createZombie(key, x, z, { hpMult: (1 + 0.2 * lv.hp) * tougher(Math.max(0, D.t) / 60), speedMult: 1 + 0.08 * lv.legs, rise: true });
    if (D.role === 'horde') duelRing(zb);
    zb.id = D.ids = D.ids % 65535 + 1; zb.horde = true; zb.plan = D.bot?.plan ?? null; zb.riseRate = 3; zb.dpsMult = 1 + 0.25 * lv.claws; zb.decoy = decoy;
    if (decoy) { zb.hp = zb.maxHp = 1; zb.helmet = false; zb.m.helmet?.removeFromParent(); }
    if (decoy && zb.hordeRing) zb.hordeRing.material = FAKE_RING;
    if (key === 'boss' && !decoy) { this.boss = zb; if (D.role === 'sniper') this.ui.banner('A BUTCHER RISES', 'Aim for the head'); }
    return zb;
  },

  // ---------------------------------------------------------- every frame
  updateDuel(dt) {
    const D = this.duel, me = D.role === 'sniper', host = D.host;
    if (me) this.updatePlayer(dt);
    this.updateWorld(dt, dt);
    if (this.state === 'playing') {
      D.t += dt;
      if (D.t < 0) { const n = Math.ceil(-D.t); if (n < D.tick && n <= 3) { this.ui.bigText(String(n), 'gold'); this.snd.count(n); } D.tick = Math.min(D.tick, n); }
      else if (!D.on) { D.on = true; this.ui.bigText('GO', 'gold'); this.snd.go(); }
      for (const k in D.wait) D.wait[k] = Math.max(0, D.wait[k] - dt);
      for (const k in D.cardCD) D.cardCD[k] = Math.max(0, D.cardCD[k] - dt);
      if (host && D.on && !this.ending) { this.duelRun(dt); if (!this.ending) D.bot?.step(dt); }
      this.trackPerf(dt);
    }
    if (this.ending) { this.ending.t -= dt; if (this.ending.t <= 0) { const T = this.ending.time; this.ending = null; this.state = 'over'; if (this.scoped) this.toggleScope(false); this.scoped = this.scopeShown = false; this.ui.setScoped(false); this.ui.duelResult(T); } }
    this.duelSky(dt, me);
    if (host) this.duelReport(dt);
    if (!me) {
      if (host) D.count = this.aliveCount();
      if (this.fogT > 0 && (this.fogPuffT -= dt) <= 0) { this.fogPuffT = 0.5; this.fogPuff(2); }   // seen from above; the sniper just sees haze
      this.hordeView(dt); this.duelRival();
    }
    this.duelMarks();
    this.snd.frame(dt);
  },

  // the match itself, on the sniper's phone
  duelRun(dt) {
    const D = this.duel, min = D.t / 60, moon = D.t >= DUEL.moonEvery && D.t % DUEL.moonEvery < DUEL.moonFor;
    if (moon !== D.moon) { D.moon = moon; this.duelMoon(moon); }
    const twice = moon ? 2 : 1;
    D.income = DUEL.brainRate * (1 + 0.2 * D.lv.horde.hunger) * hungrier(min) * twice;
    D.brains += D.income * dt;
    D.cash += DUEL.cashRate * (1 + 0.12 * min) * twice * dt;
    this.fogT = Math.max(0, this.fogT - dt); this.roarT = Math.max(0, this.roarT - dt); D.flareT = Math.max(0, D.flareT - dt);
    // fakes fall apart at the wall
    for (const z of this.zombies) if (z.alive && z.decoy && z.state === 'attack') { z.hp = 0; z.die(new THREE.Vector3(0, 0, -1), {}, 0); }
    // supplies
    if (D.drops.length) { if (D.t >= D.drops[0].t) { const { x, z } = D.drops.shift(), hp = 260 * (1 + 0.3 * min); this.duelCrate({ x, z, y: 34, hp, max: hp }); } }
    else if (D.dropN < DUEL.crateDrops.length) { const [t, n] = DUEL.crateDrops[D.dropN]; if (D.t >= t) { D.dropN++; this.duelDrop(n); } }
    else if (!D.boxes.length && (D.crateT -= dt) <= 0) { D.crateT = DUEL.crateEvery; this.duelDrop(1); }
    if (D.boxes.length) {
      for (const C of D.boxes) C.y = Math.max(0, C.y - dt * 6);
      for (const z of this.zombies) {
        if (!z.alive || z.state !== 'walk' || z.decoy) continue;
        let C = null, near = 11;   // the nearest one on the ground
        for (const o of D.boxes) if (o.y <= 0) { const d = Math.hypot(z.pos.x - o.x, z.pos.z - o.z); if (d < near) { near = d; C = o; } }
        if (C && near < 1.5 + 0.4 * z.scale) this.duelLoot('horde', C); else z.lure = C;
      }
    }
    if (this.wallHp <= 0) this.duelOver();
  },
  // Crates of one drop come down one after the other, in two rows with room for seven: too far apart (11 m) for one zombie to go
  // from crate to crate. A place with a crate still near it comes last.
  duelDrop(n) {
    const D = this.duel, swap = Math.random() < 0.5, taken = o => D.boxes.some(C => Math.hypot(C.x - o.x, C.z - o.z) < 13);
    const cells = [-24, -8, 8, 24, -16, 0, 16].map((x, i) => ({ x, z: i > 3 !== swap ? -54 : -37 })).sort(() => Math.random() - 0.5).sort((a, b) => taken(a) - taken(b));
    const spots = n > 1 ? cells.slice(0, n).map(c => this.duelSpot(() => ({ x: c.x + rand(-2.4, 2.4), z: c.z + rand(-2.5, 2.5) }))) : [this.duelSpot(() => ({ x: rand(-24, 24), z: rand(-58, -32) }))];
    spots.sort(() => Math.random() - 0.5).forEach((o, i) => D.drops.push({ ...o, t: D.t + i * DUEL.crateGap }));
    this.duelNews(n);
  },
  // a place where a crate stands on the ground, not in a tractor, and where the tower can see it
  duelSpot(pick) {
    const all = this.world.colliders, blocked = (from, to, short) => { V2.copy(to).sub(from); this.ray.far = V2.length() - short; this.ray.set(from, V2.normalize()); return this.ray.intersectObjects(all, false).length > 0; };
    let o;
    for (let i = 0; i < 14; i++) {
      o = pick();
      if (!this.duel.boxes.some(C => Math.hypot(C.x - o.x, C.z - o.z) < 4) && !blocked(new THREE.Vector3(EYE.x, EYE.y, EYE.z), new THREE.Vector3(o.x, 0.9, o.z), 1.3) && ![[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]].some(([a, c]) => blocked(new THREE.Vector3(o.x + a, 40, o.z + c), new THREE.Vector3(o.x + a, 0, o.z + c), 0.4))) break;
    }
    return o;
  },
  duelNews(n) { const s = this.duel.role === 'sniper'; this.ui.feed(n > 1 ? `${n} SUPPLY CRATES: ${s ? 'SHOOT THEM OPEN' : 'SEND ZOMBIES TO THEM'}` : `SUPPLY CRATE: ${s ? 'SHOOT IT OPEN' : 'SEND ZOMBIES TO IT'}`, 'gold'); },
  // the sniper's wall is about to fall
  duelAlarm() { const D = this.duel; return !!D && D.role === 'sniper' && D.t > 0 && this.state === 'playing' && !this.ending && this.wallHp > 0 && this.wallHp < this.wallMax * DUEL.alarm; },
  duelCrateHit(C, dmg, point) {
    if (!this.duel.boxes.includes(C) || this.ending) return;
    C.hp -= dmg;
    if (point) this.fx.splinters(point, 8);
    this.audio.wood(this.panOf(C), 0.4);
    if (C.hp <= 0) this.duelLoot('sniper', C);
  },
  duelLoot(side, C) {
    const D = this.duel, me = D.role === 'sniper', min = D.t / 60, p = new THREE.Vector3(C.x, C.y + 0.6, C.z);
    D.crates[side]++;
    this.duelUncrate(C);
    let n;
    if (side === 'sniper') { n = this.earn(120 + 50 * min); if (me) this.ui.feed(`CRATE OPEN  +$${n}`, 'gold'); else this.ui.feed('THE SNIPER GOT THE CRATE', 'bad'); }
    else { n = Math.round((70 + 28 * min) * (D.moon ? 2 : 1)); D.brains += n; if (me) this.ui.feed('THE HORDE GOT THE CRATE', 'bad'); else this.ui.feed(`THE CRATE IS YOURS  +${n} BRAINS`, 'gold'); }
    this.snd.loot(side, p.x, p.z);
    for (let i = 0; i < 4; i++) this.fx.splinters(p, 8);
    D.out.push({ loot: side, id: C.id, n, at: [p.x, p.y, p.z] });
  },
  // show a crate or take it away, on either phone
  duelCrate(C) {
    const D = this.duel;
    C.id ??= D.boxIds = D.boxIds % 255 + 1;
    C.m = buildCrate(); C.m.box.userData.crate = C; D.boxes.push(C);
    this.scene.add(C.m.root); this.rebuildHittables();
  },
  duelUncrate(C) {
    const D = this.duel, i = D.boxes.indexOf(C);
    if (i < 0) return;
    D.boxes.splice(i, 1);
    this.scene.remove(C.m.root); C.m.root.traverse(o => { if (o.geometry && !o.isSprite && o.geometry !== BOX && o.geometry !== RING) o.geometry.dispose(); });
    for (const z of this.zombies) if (z.lure === C) z.lure = null;
    this.rebuildHittables();
  },
  duelMoon(on) {
    this.snd.moon(on);
    if (on) { this.ui.banner('BLOOD MOON', `Both sides earn double for ${DUEL.moonFor} seconds`); }
    else this.ui.feed('THE BLOOD MOON SETS', 'dim');
  },
  duelOver() {
    const D = this.duel;
    D.out.push({ over: D.t, sent: D.sent, kills: this.stats.kills });
    D.bot?.finish();
    this.duelFall(D.t);
  },
  duelFall(time) {
    this.wallHp = 0; this.world.barricade.setHealth(0);
    this.ending = { t: 3.2, time };
    this.ui.banner('WALL DOWN', `It held for ${fmtTime(time)}`);
    this.snd.fallen();
    for (const z of this.zombies) if (z.alive && z.state !== 'rise') { z.ambient = z.breach = true; z.lure = null; z.puppet = false; z.state = 'walk'; z.target.set(rand(-5, 5), 0, rand(-4, -1.5)); }
    for (let i = 0; i < 8; i++) this.fx.puff(new THREE.Vector3(rand(-WALL_HALF, WALL_HALF), 0.6, WALL_Z), 0x9a8a6a, 1.4, 1.4, 2, 0.5);
  },

  // ---------------------------------------------------------- telling the horde's phone
  duelTell(text, kind, cue) { if (this.duel?.host) this.duel.out.push({ say: text, kind, cue }); },
  duelReport(dt) {
    const D = this.duel;
    if (D.out.length) { D.link.send({ e: D.out }); D.out = []; }
    if (!D.bot && (D.snapT -= dt) <= 0 && this.state === 'playing' && !this.ending) { D.snapT = Math.max(0, D.snapT + 1 / DUEL.snaps); D.link.blast(pack(this)); }
  },
  duelFell(z) { const D = this.duel, s = z.slain; if (D && !this.ending) this.snd.died(z, D.role === 'horde'); D?.bot?.fell(z); if (D?.host && z.id) D.out.push({ k: z.id, d: [+s.dir.x.toFixed(2), +s.dir.z.toFixed(2)], h: s.head, g: s.gib }); },
  duelBoom(p, radius, dmg, o) {
    const D = this.duel;
    if (!D.host) return;
    D.bot?.boomed(p, radius, dmg);
    D.out.push({ boom: [+p.x.toFixed(1), +p.z.toFixed(1), radius] });
    if (!o.fromBloater) for (const C of [...D.boxes]) if (Math.hypot(p.x - C.x, p.y - C.y, p.z - C.z) < radius) this.duelCrateHit(C, dmg);
  },
  duelShot(end) {
    const D = this.duel;
    if (!D.host || this.time - (D.shotAt ?? -1) < 0.08) return;
    D.shotAt = this.time; D.out.push({ s: [+end.x.toFixed(1), +end.y.toFixed(1), +end.z.toFixed(1)], c: this.cls, w: this.cur.w.id });
  },

  // ---------------------------------------------------------- on the horde's phone: showing what the sniper's phone says
  duelPicture(buffer) {
    const D = this.duel;
    if (!D || D.role !== 'horde' || this.ending || this.state === 'over') return;
    const b = new DataView(buffer), seq = b.getUint16(2);
    if (b.getUint8(0) !== 2 || (D.seen !== undefined && ((seq - D.seen) & 65535) > 32768)) return;   // an old one that came late
    D.seen = seq;
    D.flags = b.getUint8(1); D.t = b.getFloat32(4);
    const wall = b.getFloat32(8); this.wallMax = b.getFloat32(12);
    if (wall !== this.wallHp) { if (wall < this.wallHp) this.snd.bite(); this.wallHp = wall; this.world.barricade.setHealth(wall / this.wallMax); }
    D.brains = b.getFloat32(16); D.income = b.getFloat32(20); D.yaw = b.getInt16(24) / 1e4; D.pitch = b.getInt16(26) / 1e4;
    TRICKS.forEach((a, i) => { D.wait[a.key] = b.getUint8(28 + i) / 4; });
    D.cardCD.boss = b.getUint8(31) / 4;
    this.fogT = D.flags & FLAG.fog ? 1 : 0; this.roarT = D.flags & FLAG.roar ? 1 : 0; D.flareT = D.flags & FLAG.flare ? 1 : 0;
    const moon = !!(D.flags & FLAG.moon); if (moon !== D.moon) { D.moon = moon; this.duelMoon(moon); }
    const n = D.count = b.getUint16(34), P = D.puppets, there = [];
    for (let i = 0; i < b.getUint8(32); i++) {
      const o = HEAD + n * ROW + i * BOX_ROW, id = b.getUint8(o);
      let C = D.boxes.find(c => c.id === id);
      if (!C && !D.opened.has(id)) { C = { id, max: 100, y: 34 }; this.duelCrate(C); let first = 1, n = 1; for (const [, k] of DUEL.crateDrops) { if (id < first + k) { n = id === first ? k : 0; break; } first += k; } if (n) this.duelNews(n); }   // the first of a drop speaks for all
      if (C) { Object.assign(C, { hp: b.getUint8(o + 1), x: b.getInt16(o + 2) / 100, z: b.getInt16(o + 4) / 100, y: b.getUint16(o + 6) / 100 }); there.push(C); }
    }
    for (const C of [...D.boxes]) if (!there.includes(C)) this.duelUncrate(C);
    for (let i = 0; i < n; i++) {
      const o = HEAD + i * ROW, id = b.getUint16(o), k = b.getUint8(o + 2), x = b.getInt16(o + 3) / 100, z = b.getInt16(o + 5) / 100, state = STATE[k >> 4 & 3];
      if (D.gone.has(id)) continue;
      let q = P.get(id);
      if (!q) {
        q = this.createZombie(KINDS[k & 15], x, z, { rise: state === 'rise' });
        q.puppet = q.horde = true; q.id = id; q.decoy = !!(k & 128); q.riseRate = 3;
        duelRing(q);
        P.set(id, q);
      }
      q.to = { x, z, h: b.getUint8(o + 7) / 256 * Math.PI * 2 }; q.hp = b.getUint8(o + 8); q.maxHp = 100; q.said = seq;
      if (state !== 'rise' && q.state !== state && q.alive) { if (q.state !== 'rise') q.state = state; q.next = state; }
    }
    for (const [id, q] of P) if (q.said !== seq && ((seq - q.said) & 65535) > 5) { P.delete(id); if (q.alive) { q.alive = false; q.removeMe = true; } }   // its fall went unheard
  },
  // an infected on the horde's phone glides to where the sniper's phone last said it is
  duelFollow(z, dt) {
    const p = z.root.position, k = 1 - Math.exp(-dt * 9), x0 = p.x, z0 = p.z;
    p.x += (z.to.x - p.x) * k; p.z += (z.to.z - p.z) * k;
    if (z.state === 'rise') { p.y = Math.min(0, p.y + dt * z.riseRate * z.scale); z.phase += dt * 5; z.m.shL.rotation.x = -2.7; z.m.shR.rotation.x = -2.6; if (p.y >= 0) z.state = z.next || 'walk'; return; }
    let turn = z.to.h - z.root.rotation.y; turn = Math.atan2(Math.sin(turn), Math.cos(turn)); z.root.rotation.y += turn * k;
    if (z.state === 'attack') { z.animAttack(dt); if (Math.random() < dt * 1.2) { this.fx.splinters(V.set(p.x, 1, WALL_Z - 0.1), 4); if (Math.random() < 0.4) this.audio.wood(this.panOf(p), 0.2); } }
    else { z.pace = lerp(z.pace || 1, Math.hypot(p.x - x0, p.z - z0) / dt, 1 - Math.exp(-dt * 5)); z.animWalk(dt, z.pace); }
  },
  duelSee(e) {
    const D = this.duel, P = D.puppets;
    if (e.k) {
      const z = P.get(e.k); P.delete(e.k); D.gone.add(e.k); if (D.gone.size > 400) D.gone.delete(D.gone.values().next().value);
      if (z?.alive) { z.puppet = false; z.hp = 0; z.die(V2.set(e.d[0], 0.2, e.d[1]).clone(), { headshot: !!e.h }, e.g ? 1e9 : 0); }
    } else if (e.s) {
      const from = V.set(EYE.x, DEFENDER_SLOTS.tower.y + 1.4, EYE.z - 1.6).clone(), to = new THREE.Vector3(...e.s);
      if (e.c !== 'rocket') this.fx.shootTracer(from, to, 0.7, 0.06);
      this.fx.puff(from, 0xffe0a0, 0.25, 0.12, 1, 0);
      this.snd.shot(e, to.x, to.z);
    } else if (e.boom) { const [x, z, r] = e.boom; this.fx.explosion(new THREE.Vector3(x, 0, z), r / 6); this.audio.explosion(0.6); }
    else if (e.loot) {
      D.opened.add(e.id); for (const C of D.boxes) if (C.id === e.id) { this.duelUncrate(C); break; }   // a late picture may still show it
      D.crates[e.loot === 'horde' ? 'horde' : 'sniper']++;
      this.snd.loot(e.loot, +e.at[0], +e.at[2]);
      for (let i = 0; i < 4; i++) this.fx.splinters(new THREE.Vector3(...e.at), 8);
      if (e.loot === 'horde') { this.ui.feed(`THE CRATE IS YOURS  +${e.n} BRAINS`, 'gold'); } else this.ui.feed('THE SNIPER GOT THE CRATE', 'bad');
    } else if (e.lv) for (const k in D.lv.horde) D.lv.horde[k] = +e.lv[k] || 0;
    else if (e.say) { this.ui.feed(e.say, e.kind); if (e.cue === 'flare') this.snd.flare(); else if (e.cue === 'mortar') this.snd.mortar(); }
    else if (e.over !== undefined) { D.sent = +e.sent || 0; this.stats.kills = +e.kills || 0; this.duelFall(+e.over || 0); }
  },
  duelRival() {
    const D = this.duel, R = D.rival;
    if (D.yaw === undefined) return;
    R.root.rotation.y = D.yaw + Math.PI;
    R.laser.visible = !!(D.flags & FLAG.scoped) && !this.ending;
    if (R.laser.visible) {
      const c = Math.cos(D.pitch), dir = V2.set(-Math.sin(D.yaw) * c, Math.sin(D.pitch), -Math.cos(D.yaw) * c), len = dir.y < -0.02 ? Math.min(130, (EYE.y - 0.2) / -dir.y) : 130;
      R.laser.position.set(EYE.x, EYE.y, EYE.z).addScaledVector(dir, len / 2); R.laser.lookAt(V.copy(R.laser.position).add(dir)); R.laser.scale.set(0.22, 0.22, len);
    }
  },

  // ---------------------------------------------------------- both phones
  duelSky(dt, host) {
    const D = this.duel, M = MAPS[D.map], F = this.scene.fog, k = 1 - Math.exp(-dt * 1.8);
    D.moonK += ((D.moon ? 1 : 0) - D.moonK) * k; D.fogK += ((host && this.fogT > 0 && D.flareT <= 0 ? 1 : 0) - D.fogK) * k;
    F.near = lerp(M.fogNear, 6, D.fogK); F.far = lerp(M.fogFar, 34, D.fogK);
    F.color.set(M.fog).lerp(COL.set(0x4a1210), D.moonK * 0.85); this.scene.background.copy(F.color); D.sky.color.setHex(0xffffff).lerp(COL.set(0xb03020), D.moonK * 0.85);
    for (const { l, color, ground } of D.lights) { l.color.copy(color).lerp(COL.set(0xff4a34), D.moonK * 0.7); if (ground) l.groundColor.copy(ground).lerp(COL.set(0x401010), D.moonK * 0.7); }
    for (const C of D.boxes) {
      C.m.root.position.set(C.x, C.y, C.z); C.m.chute.visible = C.y > 0; C.m.chute.rotation.z = Math.sin(this.time * 1.7) * 0.08;
      C.m.ring.position.y = 0.08 - C.y; C.m.ring.scale.setScalar(2.4 + Math.sin(this.time * 5) * 0.25);
      // the arrow stays the same size on the screen, near or far, and bounces
      const cam = this.camera, h = 40 / (window.innerHeight || 400) * 2 * Math.tan(cam.fov * Math.PI / 360) * cam.position.distanceTo(C.m.root.position), hop = Math.abs(Math.sin(this.time * 4 + C.id));
      C.m.arrow.scale.set(h * 0.8, h, 1); C.m.arrow.position.y = (C.y > 0 ? 7 : 1.7) + h * (0.1 + 0.5 * hop);
    }
  },
  // marks over the infected while a flare burns
  duelMarks() {
    const on = this.duel.flareT > 0 && this.duel.role === 'sniper';
    if (!on && !this.duel.marked) return;
    this.duel.marked = on;
    for (const z of this.zombies) {
      if (on && z.alive && !z.mark) { z.mark = flareMark(!!z.decoy); z.mark.position.y = 2.35 * z.scale; z.root.add(z.mark); }
      else if (z.mark && (!on || !z.alive)) { z.mark.removeFromParent(); z.mark = null; }
    }
  },
};
const FAKE_RING = UNIT_RING_MAT.clone(); FAKE_RING.color.setHex(0xffffff);
function duelRing(z) {
  const ring = z.hordeRing = new THREE.Mesh(RING, z.decoy ? FAKE_RING : UNIT_RING_MAT);
  ring.position.y = 0.06; ring.scale.setScalar(0.62 * (z.m.W || 1)); ring.renderOrder = 3; z.root.add(ring);
}
