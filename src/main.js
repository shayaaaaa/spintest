import { Game, racesById } from './game/Game.js';
import * as GameState from './game/GameState.js';
import { GameLoop } from './core/GameLoop.js';
import { Camera } from './render/Camera.js';
import { Renderer } from './render/Renderer.js';
import { loadPack } from './render/Pack.js';
import { TouchInput } from './input/TouchInput.js';
import { InputMapper } from './input/InputMapper.js';
import { SelectionManager } from './input/SelectionManager.js';
import { confirmPlacement, cancelPlacement, refreshValidity } from './input/BuildPlacementController.js';
import { GameUI } from './ui/GameUI.js';
import { Icons } from './ui/Icons.js';
import { MenuScreens } from './ui/MenuScreens.js';
import { Visibility, tileVisibility } from './world/FogOfWar.js';

const el = (id) => document.getElementById(id);
const canvas = el('gameCanvas');
let pack, renderer, icons, menus, loop;
let game = null, view = null, ui = null;
let gestures = null; // what a touch means right now; null while a menu is up
let demoTime = 0;

function resize() {
  const w = window.innerWidth, h = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.resize(w, h, dpr);
  if (ui) ui.resize(w, h, dpr);
  else if (view) { view.camera.setView(0, 0, w, h); view.camera.clamp(); }
  // Resizing wipes the picture, and while paused nothing else would redraw it.
  if (view && loop && !loop.running) renderer.render(view, 1);
}

function makeView() {
  const camera = new Camera(window.innerWidth, window.innerHeight);
  camera.setBounds(game.map.width, game.map.height);
  const hall = [...game.store.buildingsOf(game.localPlayerId)].find((b) => b.isTownHall) || game.map.spawnPoints[0];
  camera.x = hall.x + 1; camera.y = hall.y + 1.5;
  return { camera, selection: new SelectionManager(game.eventBus), dragBox: null, buildGhost: null, targeting: null, press: null, portrait: null, portraitOf: null };
}

const otherRace = (id) => { const rest = Object.keys(racesById).filter((r) => r !== id); return rest[Math.floor(Math.random() * rest.length)]; };

function open(next) {
  ui?.dispose(); ui = null;
  game = next;
  renderer.bind(game);
  view = makeView();
  renderer.tick();
}

// Behind the main menu two computer players fight it out in a real match.
function showDemo() {
  gestures = null;
  const demo = new Game({ participants: [{ ownerId: 0, raceId: menus?.raceId || 'cogforge', isAI: true }, { ownerId: 1, raceId: 'thornback', isAI: true }] });
  demo.time = 128; // late afternoon, with the lamps coming on
  for (let i = 0; i < 20 * 45; i++) demo.tick(0.05);
  open(demo);
  renderer.quiet = true;
  demoTime = 0;
  el('gameUI').classList.add('hidden');
  resize();
  loop.start();
}

function play(next) {
  open(next);
  renderer.quiet = false;
  window.__game = game; window.__view = view; window.__renderer = renderer; // for the browser tests
  Object.assign(view, {
    onConfirmPlacement: () => {
      const { ok, problem } = confirmPlacement(game, view);
      if (!ok) ui.message(problem === 'mine' ? 'Too close to the gold mine.' : 'You can’t build there.');
      ui.refresh();
    },
    onCancelPlacement: () => { cancelPlacement(view); ui.refresh(); },
    onBuildGhostMoved: () => refreshValidity(game, view.buildGhost),
  });
  ui = new GameUI(game, view, { pack, icons });
  gestures = new InputMapper(game, view, {
    onExplain: (entity, at) => ui.tooltip.entity(entity, at),
    onExplainEnd: () => ui.tooltip.hide(),
    onOrder: (at, hostile) => renderer.orderMark(at.x, at.y, hostile),
    onMessage: (text) => ui.message(text),
    onChange: () => ui.refresh(),
  }).callbacks();
  const over = game;
  game.eventBus.on('gameOver', ({ winnerId }) => {
    setTimeout(() => { // long enough to watch the last wall come down
      if (game !== over) return;
      loop.stop();
      if (winnerId === game.localPlayerId) menus.gameOver('Victory!', 'The enemy’s halls lie in ruins.');
      else if (winnerId === null) menus.gameOver('Draw!', 'Neither settlement is left standing.');
      else menus.gameOver('Defeat!', 'Your settlement has fallen.');
    }, 2500);
  });
  menus.mainMenu(false);
  el('gameUI').classList.remove('hidden');
  resize();
  view.camera.zoom = Math.min(1.15, Math.max(0.7, Math.sqrt(view.camera.viewportWidth * view.camera.viewportHeight) / 560));
  view.camera.clamp();
  loop.start();
  if (matchMedia('(pointer: coarse)').matches) ui.message('Tap to select. Hold to give an order.', true);
}

const outOfSight = (e) => e.kind === 'unit' && e.ownerId !== game.localPlayerId && tileVisibility(game.fogByOwner[game.localPlayerId], e.x, e.y) !== Visibility.VISIBLE;

const newMatch = (raceId) => play(new Game({ participants: [{ ownerId: 0, raceId, isAI: false }, { ownerId: 1, raceId: otherRace(raceId), isAI: true }] }));

function resumeMatch() {
  const saved = GameState.loadFromLocalStorage();
  if (saved) restore(saved); else newMatch(menus.raceId);
}

function restore(saved) {
  const next = new Game({ levelId: saved.levelId, participants: [] });
  next.applySnapshot(saved);
  play(next);
}

function steerWithKeys(dt) {
  const k = 14 * dt / view.camera.zoom, dx = (keys.has('ArrowRight') - keys.has('ArrowLeft')) * k, dy = (keys.has('ArrowDown') - keys.has('ArrowUp')) * k;
  if (dx || dy) view.camera.pan(dx, dy);
}
const keys = new Set();
window.addEventListener('keydown', (e) => {
  keys.add(e.key);
  if (e.key === 'Escape' && ui) { if (view.buildGhost) view.onCancelPlacement(); else if (view.targeting) view.targeting = null; else ui.card.menu = null; ui.refresh(); }
});
window.addEventListener('keyup', (e) => keys.delete(e.key));
window.addEventListener('blur', () => keys.clear());

async function start() {
  const fill = el('loadFill');
  try {
    pack = await loadPack((f) => { fill.style.width = `${f * 90}%`; });
    renderer = new Renderer(canvas, el('overlayCanvas'), pack);
  } catch (err) {
    console.error(err);
    el('loadText').textContent = pack ? 'This game needs 3D graphics (WebGL 2), which this browser has turned off or doesn’t support.' : err.message;
    return;
  }
  icons = new Icons(pack, renderer);
  await document.fonts?.load('16px Marcellus').catch(() => {});
  fill.style.width = '96%';
  await new Promise((r) => setTimeout(r, 30));

  let last = performance.now();
  loop = new GameLoop({
    onTick: (dt) => {
      game.tick(dt);
      renderer.tick();
      view.selection.prune(game.store, outOfSight);
    },
    onRender: (alpha) => {
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (ui) { steerWithKeys(dt); ui.frame(dt); } else {
        demoTime += dt; // drift slowly around the settlement
        view.camera.x = 9 + Math.sin(demoTime * 0.05) * 2.5; view.camera.y = 9.5 + Math.cos(demoTime * 0.05) * 1.5;
        view.camera.clamp();
      }
      renderer.render(view, alpha);
    },
  });
  menus = new MenuScreens({
    racesById,
    portraitOf: (race) => icons.shot(Object.keys(race.heroes)[0], 256),
    onStart: newMatch, onResume: resumeMatch,
    onSave: () => GameState.saveToLocalStorage(game),
    onQuit: () => { showDemo(); menus.mainMenu(true); },
    // Once it is decided there is nothing to pause or save: the end screen is on its way.
    onPause: () => { if (game.gameOver) return false; loop.stop(); return true; }, onUnpause: () => loop.start(),
  });
  new TouchInput(canvas, new Proxy({}, { get: (_, name) => (...args) => gestures?.[name]?.(...args) }));
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  document.addEventListener('visibilitychange', () => { if (document.hidden && ui && loop.running && !game.gameOver) el('pauseBtn').click(); });

  showDemo();
  el('loadingScreen').classList.add('hidden');
  menus.mainMenu(true);

  // When the page is updated while someone is playing, it reloads itself:
  // carry the match across so nobody loses it.
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => (ui && !game.gameOver ? { match: GameState.serialize(game) } : {}));
  hot?.ready?.((data) => { if (data?.match) restore(data.match); });
}
start();
