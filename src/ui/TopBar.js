import { currentSupply } from '../systems/ProductionSystem.js';
import { hourAt, isNight } from '../render/Sky.js';

// The strip along the top (menu, clock, stores) plus the two shortcuts at the
// screen's left edge: your hero, and workers with nothing to do.
export class TopBar {
  constructor(game, view, ui) {
    this.game = game; this.view = view; this.ui = ui;
    const id = (n) => document.getElementById(n);
    this.gold = id('hudMaterials'); this.lumber = id('hudLumber'); this.food = id('hudSupply'); this.clock = id('clock');
    this.hero = id('heroBtn'); this.idle = id('idleBtn');
    for (const [el, icon] of [['iconGold', 'gold'], ['iconLumber', 'lumber'], ['iconFood', 'food']]) id(el).src = ui.icons.get(icon).url;
    const race = game.players[game.localPlayerId].race;
    this.idle.firstElementChild.src = ui.icons.get(race.workerTypeId).url;
    this.hero.onclick = () => this._visit([...game.store.unitsOf(game.localPlayerId)].filter((u) => u.isHero && u.hp > 0));
    this.idle.onclick = () => this._visit(this._idlers());
    this.shown = {}; this.turn = 0;
  }

  _idlers() { return [...this.game.store.unitsOf(this.game.localPlayerId)].filter((u) => u.canGather && u.state === 'idle' && u.hp > 0); }

  // Selects one; pressing again when it already is selected goes to it, and
  // from there on to the next.
  _visit(list) {
    if (!list.length) return;
    const { selection, camera } = this.view, now = list.findIndex((u) => selection.has(u.id));
    const u = list[(now + 1) % list.length];
    if (now >= 0 || list.length > 1 || u.canGather) { camera.x = u.x; camera.y = u.y; camera.clamp(); }
    selection.set([u.id]);
  }

  _set(key, value, apply) { if (this.shown[key] !== value) { this.shown[key] = value; apply(value); } }

  refresh() {
    const { game } = this, me = game.players[game.localPlayerId];
    this._set('gold', Math.floor(me.resources.materials || 0), (v) => { this.gold.textContent = v; });
    this._set('lumber', Math.floor(me.resources.lumber || 0), (v) => { this.lumber.textContent = v; });
    const { used, cap } = currentSupply(game, game.localPlayerId);
    this._set('food', `${used}/${cap}`, (v) => { this.food.textContent = v; this.food.classList.toggle('full', used >= cap); });

    const hero = [...game.store.unitsOf(game.localPlayerId)].find((u) => u.isHero && u.hp > 0);
    this._set('hero', hero ? `${hero.typeId}` : '', (v) => { this.hero.classList.toggle('hidden', !v); if (v) this.hero.querySelector('img').src = this.ui.icons.get(v).url; });
    if (hero) {
      this._set('heroLevel', hero.level, (v) => { this.hero.querySelector('span').textContent = v; });
      this._set('heroHp', Math.round(hero.hp / hero.maxHp * 100), (v) => { const b = this.hero.querySelector('b'); b.style.width = `${v}%`; b.style.background = v > 60 ? '#2fc52f' : v > 30 ? '#e8c020' : '#e03020'; });
      this._set('heroPoints', hero.abilityPoints > 0, (v) => this.hero.classList.toggle('glow', v));
    }
    this._set('idle', this._idlers().length, (v) => { this.idle.classList.toggle('hidden', !v); this.idle.querySelector('span').textContent = v; });
    this._set('minute', Math.floor(hourAt(game.time) * 12), () => this._drawClock(hourAt(game.time)));
  }

  // Sun and moon take turns crossing a small window of sky.
  _drawClock(hour) {
    const S = 48, dpr = Math.min(3, window.devicePixelRatio || 1), cv = this.clock, c = cv.getContext('2d');
    cv.width = cv.height = S * dpr; c.scale(dpr, dpr);
    const m = S / 2, night = isNight(hour), t = night ? ((hour + 24 - 18.8) % 24) / 11.2 : (hour - 6) / 12.8, dusk = Math.max(0, 1 - Math.min(Math.abs(hour - 6.2), Math.abs(hour - 18.6)) / 1.6);
    c.beginPath(); c.arc(m, m, 23.5, 0, 7); c.fillStyle = '#0b0704'; c.fill();
    const ring = c.createLinearGradient(4, 4, 42, 44);
    ring.addColorStop(0, '#fff0b8'); ring.addColorStop(0.4, '#c9973a'); ring.addColorStop(0.7, '#6b4412'); ring.addColorStop(1, '#d9ab50');
    c.beginPath(); c.arc(m, m, 22, 0, 7); c.fillStyle = ring; c.fill();
    c.beginPath(); c.arc(m, m, 17.5, 0, 7); c.fillStyle = '#0b0704'; c.fill();
    c.save(); c.beginPath(); c.arc(m, m, 16.5, 0, 7); c.clip();
    const sky = c.createLinearGradient(0, 8, 0, 40);
    if (night) { sky.addColorStop(0, '#060a24'); sky.addColorStop(1, '#1c2c66'); } else { sky.addColorStop(0, '#2d6fd0'); sky.addColorStop(1, '#a8d4f2'); }
    c.fillStyle = sky; c.fillRect(0, 0, S, S);
    if (dusk > 0) { const g = c.createLinearGradient(0, 12, 0, 40); g.addColorStop(0, 'rgba(255,120,60,0)'); g.addColorStop(1, `rgba(255,120,50,${dusk * 0.85})`); c.fillStyle = g; c.fillRect(0, 0, S, S); }
    if (night) { c.fillStyle = '#dfe8ff'; for (const [x, y, r] of [[15, 17, 0.8], [30, 13, 0.7], [34, 24, 0.9], [20, 27, 0.6], [26, 20, 0.6]]) { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); } }
    const a = Math.PI * (1 - t), x = m + Math.cos(a) * 13, y = 33 - Math.sin(a) * 15;
    c.shadowColor = night ? '#bcd0ff' : '#ffd050'; c.shadowBlur = 8;
    c.fillStyle = night ? '#eef3ff' : '#ffe680'; c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill();
    if (night) { c.shadowBlur = 0; c.fillStyle = '#101a48'; c.beginPath(); c.arc(x + 2.8, y - 1.4, 5, 0, 7); c.fill(); }
    c.shadowBlur = 0; c.fillStyle = night ? '#0a1026' : '#2c4a1c'; c.beginPath(); c.ellipse(m, 43, 22, 8, 0, 0, 7); c.fill();
    c.restore();
    for (const q of [0, 1, 2, 3]) { const b = q * Math.PI / 2 + Math.PI / 4; c.beginPath(); c.arc(m + Math.cos(b) * 19.8, m + Math.sin(b) * 19.8, 1.5, 0, 7); c.fillStyle = '#fff3c4'; c.fill(); }
  }
}
