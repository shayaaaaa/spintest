import { layoutConsole, paintConsole, safeArea } from './Console.js';
import { CommandCard } from './CommandCard.js';
import { InfoPanel } from './InfoPanel.js';
import { TopBar } from './TopBar.js';
import { Minimap } from './Minimap.js';
import { Tooltip } from './Tooltip.js';

const REFRESH_SECONDS = 0.12;
const TOP_BAR = 32;
const el = (id) => document.getElementById(id);
const box = (id, r) => Object.assign(el(id).style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });

// Everything on screen around the battlefield during a match.
export class GameUI {
  constructor(game, view, { pack, icons }) {
    this.game = game; this.view = view; this.pack = pack; this.icons = icons;
    this.race = game.players[game.localPlayerId].race;
    this.tooltip = new Tooltip(icons);
    this.info = new InfoPanel(game, view, this);
    this.card = new CommandCard(game, view, this);
    this.top = new TopBar(game, view, this);
    this.minimap = new Minimap(game, view);
    el('portraitCover').style.setProperty('--crest', `url(${icons.get(Object.keys(this.race.heroes)[0]).url})`);
    this.since = 0;
    this.offs = [
      game.eventBus.on('selectionChanged', () => { this.card.menu = null; this.view.targeting = null; this.refresh(); }),
      game.eventBus.on('unitDamaged', ({ target }) => this._alarm(target)),
      game.eventBus.on('spellHit', ({ target }) => this._alarm(target)),
    ];
  }

  resize(w, h, dpr) {
    const safe = safeArea(), L = this.layout = layoutConsole(w, h, safe), bar = TOP_BAR + safe.top;
    paintConsole(el('consoleArt'), L, w, h, dpr, this.race.id, this.pack.rock);
    box('portraitCover', L.portrait); box('portraitHp', L.hp); box('infoPanel', L.info);
    el('gameUI').classList.toggle('tight', L.info.h < 135);
    el('gameUI').classList.toggle('roomy', L.info.h >= 170);
    this.card.place(L.card);
    this.minimap.place(L.map);
    this.tooltip.place(w - (L.card.x + L.card.b * 4 + 14), h - L.y + 14);
    el('message').style.bottom = `${h - L.y + 26}px`;
    el('idleBtn').style.top = `${L.y - 64}px`;
    this.view.camera.setView(0, bar, w, L.y - bar);
    this.view.camera.clamp();
    this.refresh();
  }

  frame(dt) {
    this.since += dt;
    if (this.since >= REFRESH_SECONDS) this.refresh();
    const who = this.view.portraitOf;
    this.view.portrait = who && (who.hp === undefined || who.hp > 0) ? { entity: who, ...this.layout.portrait } : null;
  }

  refresh() {
    this.since = 0;
    this.info.refresh(); this.card.refresh(); this.top.refresh(); this.minimap.refresh();
  }

  // Prompts stay until dealt with; complaints fade.
  message(text, prompt = false) {
    const m = el('message');
    m.textContent = text; m.classList.add('on');
    clearTimeout(this.fade);
    this.fade = setTimeout(() => m.classList.remove('on'), prompt ? 3500 : 1800);
  }

  // Word of an attack happening somewhere you aren't looking.
  _alarm(target) {
    if (target.ownerId !== this.game.localPlayerId) return;
    const c = this.view.camera, p = c.project(target.x, target.y);
    if (p.x > c.left && p.y > c.top && p.x < c.left + c.viewportWidth && p.y < c.top + c.viewportHeight) return;
    if (this.minimap.ping(target.x, target.y)) this.message(target.kind === 'building' ? 'Our town is under attack!' : 'Our forces are under attack!');
  }

  dispose() { for (const off of this.offs) off?.(); clearTimeout(this.fade); el('message').classList.remove('on'); this.tooltip.hide(); }
}
