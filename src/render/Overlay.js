import { Visibility, visibilityOf } from '../world/FogOfWar.js';
import { teamOf } from '../game/teams.js';

// Flat things drawn over the scene: health bars, the selection box and the
// building-placement grid.
export function drawOverlay(c, game, view, renderer) {
  const cam = view.camera;
  c.save();
  c.beginPath(); c.rect(cam.left, cam.top, cam.viewportWidth, cam.viewportHeight); c.clip();
  if (view.buildGhost) grid(c, game, cam, view.buildGhost);
  if (renderer.quiet) { c.restore(); return; } // scenery behind the menu
  bars(c, game, view, renderer);
  rally(c, game, view, renderer);
  floats(c, cam, renderer);
  const b = view.dragBox;
  if (b) {
    c.strokeStyle = '#3dff3d'; c.lineWidth = 1.5; c.fillStyle = 'rgba(60,255,60,.08)';
    c.fillRect(b.startX, b.startY, b.curX - b.startX, b.curY - b.startY);
    c.strokeRect(b.startX, b.startY, b.curX - b.startX, b.curY - b.startY);
  }
  if (view.press) press(c, view.press);
  c.restore();
}

// Fills up around a held finger; the order goes out when it closes.
function press(c, { x, y, at, ms }) {
  const t = Math.min(1, (performance.now() - at - 110) / (ms - 110));
  if (t <= 0) return;
  c.lineCap = 'round';
  c.beginPath(); c.arc(x, y, 38, 0, Math.PI * 2); c.strokeStyle = 'rgba(0,0,0,.45)'; c.lineWidth = 7; c.stroke();
  c.beginPath(); c.arc(x, y, 38, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t); c.strokeStyle = '#5dff5d'; c.lineWidth = 4; c.stroke();
}

function bars(c, game, view, renderer) {
  const cam = view.camera, fog = game.fogByOwner[game.localPlayerId];
  for (const e of game.store.all) {
    if (e.hp === undefined || e.hp <= 0) continue;
    const picked = view.selection.has(e.id), building = e.kind === 'building';
    if (!picked && (e.hp >= e.maxHp || (building && e.underConstruction))) continue;
    if (e.ownerId !== game.localPlayerId) { const v = visibilityOf(fog, e); if (building ? v === Visibility.HIDDEN : v !== Visibility.VISIBLE) continue; }
    const v = renderer.seen.get(e.id), x = v?.x ?? e.x, y = v?.y ?? e.y, def = renderer.library.get(renderer.modelOf(e));
    const top = Math.min(def.height, building ? 3.2 : 1.75) + 0.16, ground = renderer.ground.heightAt(x, y);
    const p = cam.project(x, y, ground + top);
    const w = Math.max(20, (building ? e.footprint.w * 0.8 : e.isHero ? 1.05 : 0.8) * p.scale), h = building || e.isHero ? 5 : 4;
    const f = Math.max(0, e.hp / e.maxHp), x0 = Math.round(p.x - w / 2), y0 = Math.round(p.y - h);
    c.fillStyle = '#000'; c.fillRect(x0 - 1, y0 - 1, w + 2, h + 2);
    const hue = f > 0.6 ? [40, 200, 40] : f > 0.3 ? [235, 195, 30] : [225, 40, 30];
    c.fillStyle = `rgb(${hue})`; c.fillRect(x0, y0, w * f, h);
    c.fillStyle = 'rgba(255,255,255,.35)'; c.fillRect(x0, y0, w * f, 1);
  }
}

// Where the selected building sends what it trains.
function rally(c, game, view, renderer) {
  for (const b of view.selection.entities(game.store)) {
    const to = b.kind === 'building' && b.ownerId === game.localPlayerId && b.rallyPoint;
    if (!to) continue;
    const p = view.camera.project(to.x, to.y, renderer.ground.heightAt(to.x, to.y)), k = p.scale, wave = Math.sin(renderer.time * 5) * 0.05;
    c.strokeStyle = '#241505'; c.lineWidth = Math.max(2, k * 0.07);
    c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x, p.y - k * 1.25); c.stroke();
    c.fillStyle = teamOf(game, b.ownerId).hex; c.strokeStyle = '#000'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(p.x, p.y - k * 1.25); c.quadraticCurveTo(p.x + k * 0.4, p.y - k * (1.32 + wave), p.x + k * 0.72, p.y - k * (1 + wave)); c.quadraticCurveTo(p.x + k * 0.35, p.y - k * (0.86 - wave), p.x, p.y - k * 0.78); c.closePath(); c.fill(); c.stroke();
  }
}

// "+10" rising from the hall as each load comes in.
function floats(c, cam, renderer) {
  c.textAlign = 'center'; c.font = '15px Marcellus, serif'; c.lineWidth = 3; c.lineJoin = 'round';
  for (const f of renderer.floats) {
    const t = f.age / f.life, p = cam.project(f.x, f.y, 1.6 + t * 1.3);
    c.globalAlpha = Math.min(1, (1 - t) * 2.5);
    c.strokeStyle = '#000'; c.strokeText(f.text, p.x, p.y); c.fillStyle = f.col; c.fillText(f.text, p.x, p.y);
  }
  c.globalAlpha = 1;
}

function grid(c, game, cam, g) {
  const { w, h } = g.footprint, x0 = Math.round(g.x - w / 2), y0 = Math.round(g.y - h / 2);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const ok = game.map.grid.isWalkable(x0 + i, y0 + j), p = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => cam.project(x0 + a, y0 + b, 0.05));
    c.beginPath(); p.forEach((q, k) => c[k ? 'lineTo' : 'moveTo'](q.x, q.y)); c.closePath();
    c.fillStyle = ok ? 'rgba(40,220,60,.34)' : 'rgba(235,40,30,.42)'; c.fill();
    c.strokeStyle = ok ? 'rgba(120,255,130,.75)' : 'rgba(255,120,100,.8)'; c.lineWidth = 1; c.stroke();
  }
}
