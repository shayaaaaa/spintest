import { Visibility } from '../world/FogOfWar.js';
import { teamOf } from '../game/teams.js';

// The whole map at a glance. Press or drag to look somewhere.
export class Minimap {
  constructor(game, view) {
    this.game = game; this.view = view;
    this.canvas = document.getElementById('minimap');
    this.c = this.canvas.getContext('2d');
    this.land = document.createElement('canvas');
    this.shade = document.createElement('canvas');
    this.shade.width = game.map.width; this.shade.height = game.map.height;
    this.pings = [];
    const look = (e) => {
      const r = this.canvas.getBoundingClientRect();
      view.camera.x = (e.clientX - r.left) / r.width * game.map.width;
      view.camera.y = (e.clientY - r.top) / r.height * game.map.height;
      view.camera.clamp();
    };
    this.canvas.onpointerdown = (e) => { this.canvas.setPointerCapture?.(e.pointerId); this.dragging = true; look(e); };
    this.canvas.onpointermove = (e) => { if (this.dragging) look(e); };
    this.canvas.onpointerup = this.canvas.onpointercancel = () => { this.dragging = false; };
  }

  place({ x, y, s }) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.size = s;
    this.canvas.width = this.canvas.height = Math.round(s * dpr);
    Object.assign(this.canvas.style, { left: `${x}px`, top: `${y}px`, width: `${s}px`, height: `${s}px` });
    this._paintLand();
    this.refresh();
  }

  _paintLand() {
    const { map } = this.game, n = this.land.width = this.land.height = this.canvas.width, c = this.land.getContext('2d'), k = n / map.width;
    c.fillStyle = '#3f6a22'; c.fillRect(0, 0, n, n);
    c.strokeStyle = '#80603a'; c.lineWidth = 2.1 * k; c.lineCap = c.lineJoin = 'round';
    for (const road of map.roads) { c.beginPath(); road.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x * k, y * k)); c.stroke(); }
    for (const s of map.spawnPoints) { c.fillStyle = '#80603a'; c.beginPath(); c.arc(s.x * k, s.y * k, 3 * k, 0, 7); c.fill(); }
    c.fillStyle = '#8d877c'; for (const o of map.obstacles) c.fillRect(o.x * k, o.y * k, o.w * k, o.h * k);
    c.fillStyle = '#2a66a0';
    for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) if (map.isWater(x, y)) c.fillRect(Math.floor(x * k), Math.floor(y * k), Math.ceil(k) + 1, Math.ceil(k) + 1);
  }

  // Something of ours was hit out of sight: a red ring spreads from it.
  ping(x, y) {
    const last = this.pings[this.pings.length - 1];
    if (last && this.game.time - last.at < 4 && Math.hypot(last.x - x, last.y - y) < 8) return false;
    this.pings.push({ x, y, at: this.game.time });
    return true;
  }

  refresh() {
    const { c, game } = this, { map } = game, n = this.canvas.width;
    if (!n || !this.size) return;
    const k = n / map.width, px = n / this.size, fog = game.fogByOwner[game.localPlayerId], seen = (e) => fog.at(Math.floor(e.x), Math.floor(e.y));
    c.drawImage(this.land, 0, 0);
    c.fillStyle = '#123c12';
    for (const t of map.trees) c.fillRect(Math.floor(t.x * k), Math.floor(t.y * k), Math.ceil(k), Math.ceil(k));
    this._drawFog(c, fog, n);

    const dot = (x, y, r, col) => { c.fillStyle = '#000'; c.fillRect((x * k) - r - px * 0.7, (y * k) - r - px * 0.7, r * 2 + px * 1.4, r * 2 + px * 1.4); c.fillStyle = col; c.fillRect(x * k - r, y * k - r, r * 2, r * 2); };
    for (const e of game.store.resourceNodes) if (e.resourceType !== 'lumber' && e.amount > 0 && seen(e) !== Visibility.HIDDEN) dot(e.x, e.y, 2 * px, '#ffd42a');
    for (const kind of ['building', 'unit']) for (const e of game.store.all) {
      if (e.kind !== kind || e.hp <= 0) continue;
      if (e.ownerId !== game.localPlayerId) { const v = seen(e); if (kind === 'building' ? v === Visibility.HIDDEN : v !== Visibility.VISIBLE) continue; }
      dot(e.x, e.y, kind === 'building' ? e.footprint.w * 0.42 * k : 1.35 * px, teamOf(game, e.ownerId).hex);
    }
    this.pings = this.pings.filter((p) => game.time - p.at < 6);
    for (const p of this.pings) { const t = (game.time - p.at) % 1; c.beginPath(); c.arc(p.x * k, p.y * k, (3 + t * 14) * px, 0, 7); c.strokeStyle = `rgba(255,50,30,${1 - t})`; c.lineWidth = 2 * px; c.stroke(); }

    c.beginPath(); this.view.camera.corners().forEach((q, i) => c[i ? 'lineTo' : 'moveTo'](q.x * k, q.y * k)); c.closePath();
    c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 2.6 * px; c.stroke(); c.strokeStyle = '#fff'; c.lineWidth = 1.2 * px; c.stroke();
  }

  _drawFog(c, fog, n) {
    const s = this.shade.getContext('2d'), im = this.fogPixels ||= s.createImageData(this.shade.width, this.shade.height);
    for (let i = 0; i < fog.grid.length; i++) im.data[i * 4 + 3] = [255, 118, 0][fog.grid[i]];
    s.putImageData(im, 0, 0);
    c.imageSmoothingEnabled = true; c.drawImage(this.shade, 0, 0, n, n);
  }
}
