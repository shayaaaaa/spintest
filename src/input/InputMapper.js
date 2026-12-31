import { orderMove, orderAttackMove, orderAttack, orderGather, orderRepair, setRally } from './orders.js';
import { needsWork } from '../systems/BuildSystem.js';
import { castAbility } from '../systems/AbilitySystem.js';
import { Visibility, tileVisibility } from '../world/FogOfWar.js';

const FINGER = 24; // CSS pixels: nothing is harder to hit than this
const DOUBLE_TAP_SECONDS = 0.35;

// Turns gestures into orders and camera moves. All picking is done where
// things appear on the screen, since the view is in perspective and units
// stand up off the ground they occupy.
export class InputMapper {
  constructor(game, view, { onExplain, onExplainEnd, onOrder, onMessage, onChange }) {
    this.game = game; this.view = view;
    this.say = onMessage; this.onExplain = onExplain; this.onExplainEnd = onExplainEnd; this.onOrder = onOrder; this.onChange = onChange;
  }

  callbacks() {
    return {
      onTap: (p) => this.tap(p),
      onOrder: (p) => this.command(p),
      onBoxSelectStart: (p) => this.boxStart(p),
      onBoxSelectMove: (p) => { const b = this.view.dragBox; if (b) { b.curX = p.x; b.curY = p.y; } },
      onBoxSelectEnd: (p) => this.boxEnd(p),
      dragSelects: () => !this.view.buildGhost && !this.view.targeting,
      onPan: (d) => this.pan(d),
      onPinch: ({ scale, centerX, centerY }) => this.view.camera.zoomAt(centerX, centerY, scale),
    };
  }

  // ---- camera, or the building being placed ----
  pan({ dx, dy, x, y, fingers }) {
    const { camera, buildGhost: g } = this.view;
    if (!g || fingers > 1) return camera.panPixels(dx, dy, x, y);
    const a = camera.screenToWorld(x - dx, y - dy), b = camera.screenToWorld(x, y);
    // The ghost sits on whole tiles; what the finger has asked for so far is
    // kept apart from it, or small movements would all be rounded away.
    g.freeX = (g.freeX ?? g.x) + b.x - a.x; g.freeY = (g.freeY ?? g.y) + b.y - a.y;
    g.x = g.freeX; g.y = g.freeY;
    this.view.onBuildGhostMoved();
  }

  // ---- selecting several ----
  boxStart(p) {
    this.explaining = false;
    if (this.view.buildGhost || this.view.targeting) return;
    const hit = p.held && this.pick(p.x, p.y);
    if (hit) { this.explaining = true; this.onExplain(hit, p); return; }
    this.view.dragBox = { startX: p.x, startY: p.y, curX: p.x, curY: p.y };
  }
  boxEnd(p) {
    const box = this.view.dragBox;
    this.view.dragBox = null;
    if (this.explaining) { this.explaining = false; this.onExplainEnd(); return; }
    if (!box || !p) return;
    const x0 = Math.min(box.startX, p.x), x1 = Math.max(box.startX, p.x), y0 = Math.min(box.startY, p.y), y1 = Math.max(box.startY, p.y);
    const inside = [...this.game.store.unitsOf(this.game.localPlayerId)].filter((u) => {
      const q = this.view.camera.project(u.x, u.y, 0.45);
      return u.hp > 0 && q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1;
    });
    if (inside.length) this.view.selection.set(inside.map((u) => u.id));
  }

  // ---- a tap ----
  mine() { return this.view.selection.entities(this.game.store).filter((e) => e.ownerId === this.game.localPlayerId && e.hp > 0); }

  tap(p) {
    const { view, game } = this;
    if (view.targeting) return this.aim(p);
    if (view.buildGhost) return this.placementTap(p);
    const hit = this.pick(p.x, p.y);
    if (hit && hit.ownerId === game.localPlayerId) {
      const builders = needsWork(hit) ? this.mine().filter((u) => u.canBuild) : [];
      if (!builders.length) return this.select(hit);
      orderRepair(game, builders, hit);
      return this.onOrder(hit, false);
    }
    if (this.mine().some((e) => e.kind === 'unit')) return this.command(p, hit);
    if (hit) view.selection.set([hit.id]); else view.selection.clear();
  }

  // Tapping the same unit twice picks up every one of its kind in view.
  select(e) {
    const { view, game } = this, now = performance.now() / 1000, again = this.lastTap?.id === e.id && now - this.lastTap.at < DOUBLE_TAP_SECONDS;
    this.lastTap = { id: e.id, at: now };
    if (!again || e.kind !== 'unit') return view.selection.set([e.id]);
    const c = view.camera, onScreen = (u) => { const q = c.project(u.x, u.y); return q.x >= c.left && q.y >= c.top && q.x <= c.left + c.viewportWidth && q.y <= c.top + c.viewportHeight; };
    view.selection.set([...game.store.unitsOf(game.localPlayerId)].filter((u) => u.typeId === e.typeId && u.hp > 0 && onScreen(u)).map((u) => u.id));
  }

  // The obvious thing to do there with what is selected.
  command(p, hit = this.pick(p.x, p.y)) {
    if (this.view.targeting) { this.view.targeting = null; return this.onChange(); }
    if (this.view.buildGhost) return this.view.onCancelPlacement();
    const mine = this.mine(), units = mine.filter((e) => e.kind === 'unit'), at = this.ground(p);
    if (units.length) {
      if (hit?.kind === 'resourceNode') { orderGather(this.game, units, hit); return this.onOrder(hit, false); }
      if (this.isFoe(hit)) { orderAttack(this.game, units, hit); return this.onOrder(hit, true); }
      if (needsWork(hit) && units.some((u) => u.canBuild)) { orderRepair(this.game, units.filter((u) => u.canBuild), hit); return this.onOrder(hit, false); }
      orderMove(this.game, units, at.x, at.y);
      return this.onOrder(at, false);
    }
    const building = mine.find((e) => e.kind === 'building' && e.trains?.length && !e.underConstruction);
    if (building) this.rally(building, hit, at);
  }

  rally(building, hit, at) {
    const node = hit?.kind === 'resourceNode' ? hit : null;
    setRally(building, node?.x ?? at.x, node?.y ?? at.y, node);
    this.onOrder(node || at, false);
  }

  isFoe(e) { return !!e && e.hp !== undefined && e.ownerId !== undefined && e.ownerId !== this.game.localPlayerId; }
  ground(p) {
    const w = this.view.camera.screenToWorld(p.x, p.y), { width, height } = this.game.map;
    return { x: Math.min(width - 0.5, Math.max(0.5, w.x)), y: Math.min(height - 0.5, Math.max(0.5, w.y)) };
  }

  // ---- after Move, Attack, Gather, Rally or a spell was pressed ----
  aim(p) {
    const { view, game } = this, t = view.targeting, hit = this.pick(p.x, p.y, this.suits(t)), at = this.ground(p);
    const units = this.mine().filter((e) => e.kind === 'unit');
    if (t.kind === 'move') { orderMove(game, units, at.x, at.y); this.onOrder(at, false); }
    if (t.kind === 'attack') {
      if (this.isFoe(hit)) { orderAttack(game, units, hit); this.onOrder(hit, true); } else { orderAttackMove(game, units, at.x, at.y); this.onOrder(at, true); }
    }
    if (t.kind === 'gather') {
      if (hit?.kind !== 'resourceNode') return this.say(t.hint);
      orderGather(game, units.filter((u) => u.canGather), hit); this.onOrder(hit, false);
    }
    if (t.kind === 'repair') {
      if (hit?.ownerId !== game.localPlayerId || !needsWork(hit)) return this.say('That doesn’t need any work.');
      orderRepair(game, units.filter((u) => u.canBuild), hit); this.onOrder(hit, false);
    }
    if (t.kind === 'rally') { const b = game.store.get(t.buildingId); if (b) this.rally(b, hit, at); }
    if (t.kind === 'ability') {
      const hero = game.store.get(t.heroId);
      if (t.unit && !hit) return this.say(t.hint);
      if (hero?.hp > 0) castAbility(game, hero, t.abilityId, t.unit ? { id: hit.id, x: hit.x, y: hit.y } : at);
    }
    view.targeting = null;
    this.onChange();
  }

  // Only what the command could be meant for: a villager standing by a tree
  // must not get in the way of choosing the tree.
  suits(t) {
    const node = (e) => e.kind === 'resourceNode';
    return {
      gather: node, rally: node,
      attack: (e) => this.isFoe(e),
      repair: (e) => e.ownerId === this.game.localPlayerId && needsWork(e),
      ability: (e) => e.kind === 'unit' && this.isFoe(e) === !!t.foe,
    }[t.kind] || null;
  }

  // On the ghost builds there; anywhere else brings the ghost over.
  placementTap(p) {
    const g = this.view.buildGhost, at = this.view.camera.screenToWorld(p.x, p.y), top = this.view.camera.screenToWorld(p.x, p.y + 0.8 * this.view.camera.pixelsPerTile);
    const over = (q) => Math.abs(q.x - g.x) <= g.footprint.w / 2 && Math.abs(q.y - g.y) <= g.footprint.h / 2;
    if (over(at) || over(top)) return this.view.onConfirmPlacement();
    g.x = g.freeX = at.x; g.y = g.freeY = at.y;
    this.view.onBuildGhostMoved();
  }

  // ---- what is under the finger ----
  pick(sx, sy, only = null) {
    const { game } = this, cam = this.view.camera, fog = game.fogByOwner[game.localPlayerId], on = cam.screenToWorld(sx, sy);
    let best = null, bestScore = 1;
    for (const e of game.store.all) {
      if (only && !only(e)) continue;
      if (e.kind === 'resourceNode' ? e.amount <= 0 : !(e.hp > 0)) continue;
      if (Math.abs(e.x - on.x) > 5 || e.y - on.y > 5 || on.y - e.y > 5) continue;
      if (e.kind !== 'resourceNode' && e.ownerId !== game.localPlayerId) {
        const v = tileVisibility(fog, e.x, e.y);
        if (e.kind === 'unit' ? v !== Visibility.VISIBLE : v === Visibility.HIDDEN) continue;
      }
      const tree = e.kind === 'resourceNode' && e.resourceType === 'lumber';
      const high = e.kind === 'unit' ? 0.5 : tree ? 0.75 : 0.6, wide = e.kind === 'unit' ? 0.5 : tree ? 0.55 : e.kind === 'building' ? e.footprint.w * 0.62 : (e.radius ?? 1) * 1.05;
      const q = cam.project(e.x, e.y, high), reach = Math.max(FINGER, wide * q.scale);
      // A unit in front of a building or a tree is what was meant.
      const score = Math.hypot(q.x - sx, q.y - sy) / reach - (e.kind === 'unit' ? 1 : tree ? 0 : 0.4);
      if (Math.hypot(q.x - sx, q.y - sy) <= reach && score < bestScore) { bestScore = score; best = e; }
    }
    return best;
  }
}
