import { moveUnitTo, redirectUnit, stopUnit } from './MovementSystem.js';

// Small, original damage-type vs armor-class multiplier table (a genre
// mechanic, not protected content) — encourages composing different unit
// roles rather than mass-producing one type.
const ARMOR_FACTOR = {
  normal:   { normal: 1.0, fortified: 0.7, light: 1.15 },
  piercing: { normal: 1.15, fortified: 0.5, light: 1.5 },
  siege:    { normal: 0.85, fortified: 1.5, light: 0.6 },
};

const AGGRO_RADIUS = { aggressive: null, defensive: 4, passive: 0, holdPosition: null };
// How far past its own sight a unit follows something it picked a fight with
// by itself. A target the player pointed at is followed for as long as it lives.
const LEASH_FACTOR = 1.6;
// A chase is re-aimed once its quarry has moved this far, and never more often
// than the interval — path requests share a small per-tick budget.
const CHASE_DRIFT = 0.75;
const CHASE_INTERVAL = 0.4;
const RESCAN_INTERVAL = 1;

export function updateCombat(ctx, dt) {
  for (const unit of ctx.store.all) {
    if (unit.kind !== 'unit' || unit.hp <= 0) continue;
    if (unit.dmgMax <= 0) continue; // non-combat unit (pure worker)
    if (unit.stunnedUntil && unit.stunnedUntil > ctx.time) continue;
    if (unit.attackTimer > 0) unit.attackTimer -= dt;

    if (unit.state === 'gathering' || unit.state === 'movingToDropoff' || unit.state === 'casting') continue;

    const target = currentTarget(ctx, unit);
    if (!target) { standDown(ctx, unit); continue; }

    if (reachTo(unit, target) > unit.range) { chase(ctx, unit, target); continue; }

    // In range: stop moving, face target, attack on cooldown.
    if (unit.state === 'moving') stopUnit(unit);
    unit.state = 'attacking';
    unit.facing = Math.atan2(target.y - unit.y, target.x - unit.x);
    if (unit.attackTimer <= 0) {
      dealDamage(ctx, unit, target);
      unit.attackTimer = unit.cooldown * (unit.attackSpeedMultiplier || 1);
    }
  }
}

// Marches to a point, engaging anything hostile met on the way and carrying on
// once it is dealt with. A plain moveUnitTo, by contrast, is obeyed literally:
// units on one ignore enemies until they arrive, which is what makes it
// possible to pull an army out of a losing fight.
export function attackMoveTo(ctx, unit, x, y) {
  unit.targetId = null;
  unit.targetOrdered = false;
  unit.attackMove = { x, y };
  moveUnitTo(ctx, unit, x, y, endMarch);
}

function endMarch(ctx, unit) {
  unit.attackMove = null;
  unit.state = 'idle';
}

// Drops whatever a unit was fighting, for orders that supersede it.
export function clearCombatOrders(unit) {
  unit.targetId = null;
  unit.targetOrdered = false;
  unit.attackMove = null;
}

// The tiles a building blocks. Not simply its centre plus or minus half its
// size: an odd-sized building placed on a whole-number centre sits half a tile
// off the grid, and what a unit can stand next to is the blocked tiles.
function blockedRect(building) {
  const { w, h } = building.footprint;
  const left = Math.round(building.x - w / 2), top = Math.round(building.y - h / 2);
  return { left, top, right: left + w, bottom: top + h };
}

// Distance that has to be covered to hit something. Buildings are measured to
// the nearest edge of their footprint: their centre is inside blocked ground,
// so measuring to that puts every building permanently out of melee reach.
export function reachTo(unit, target) {
  if (target.kind !== 'building') return Math.hypot(target.x - unit.x, target.y - unit.y);
  const r = blockedRect(target);
  const dx = Math.max(r.left - unit.x, 0, unit.x - r.right);
  const dy = Math.max(r.top - unit.y, 0, unit.y - r.bottom);
  return Math.hypot(dx, dy);
}

const isChasing = (unit) => unit.state === 'moving' && unit.moveTarget?.id !== undefined;

function currentTarget(ctx, unit) {
  let target = unit.targetId ? ctx.store.get(unit.targetId) : null;
  if (target && (target.hp <= 0 || target.ownerId === unit.ownerId)) target = null;

  if (target && !unit.targetOrdered) {
    if (reachTo(unit, target) > unit.sight * LEASH_FACTOR) {
      target = null;
    } else if (target.kind === 'building' && ctx.time >= (unit.nextScanAt ?? 0)) {
      // Pounding on a wall while its defenders arrive is no way to win a fight.
      unit.nextScanAt = ctx.time + RESCAN_INTERVAL;
      const foe = acquireTarget(ctx, unit);
      if (foe?.kind === 'unit') target = foe;
    }
  }

  if (!target) {
    unit.targetOrdered = false;
    const underMoveOrder = unit.state === 'moving' && !unit.attackMove && !isChasing(unit);
    if (!underMoveOrder) target = acquireTarget(ctx, unit);
  }
  unit.targetId = target ? target.id : null;
  return target;
}

// Nothing left to fight: end a chase, then either resume an interrupted march
// or go idle.
function standDown(ctx, unit) {
  if (isChasing(unit)) stopUnit(unit);
  if (unit.state === 'attacking') unit.state = 'idle';
  if (unit.state === 'idle' && unit.attackMove) {
    moveUnitTo(ctx, unit, unit.attackMove.x, unit.attackMove.y, endMarch);
  }
}

// Closes on a target that is out of range. The unit really is 'moving' while it
// does — MovementSystem only drives units in that state, and flagging a chase as
// 'attacking' instead is what used to freeze units the moment they saw an enemy.
function chase(ctx, unit, target) {
  if (unit.speed <= 0 || (unit.stance === 'holdPosition' && !unit.targetOrdered)) {
    unit.targetId = null;
    standDown(ctx, unit);
    return;
  }
  if (ctx.time < (unit.nextChaseAt ?? 0)) return;
  const chasing = isChasing(unit) && unit.moveTarget.id === target.id;
  if (chasing && Math.hypot(target.x - unit.chaseX, target.y - unit.chaseY) < CHASE_DRIFT) return;

  const spot = approachPoint(ctx, unit, target);
  if (chasing) redirectUnit(ctx, unit, spot.x, spot.y);
  else moveUnitTo(ctx, unit, spot.x, spot.y);
  unit.moveTarget.id = target.id;
  unit.chaseX = target.x; unit.chaseY = target.y;
  unit.nextChaseAt = ctx.time + CHASE_INTERVAL;
}

// Where to stand to hit something. For a building, a tile of its own on the
// ring around the footprint: sending everyone at the centre resolves to one
// shared substitute tile, and the whole army jams up against a single wall.
function approachPoint(ctx, unit, target) {
  if (target.kind !== 'building') return { x: target.x, y: target.y };
  const { left, top, right, bottom } = blockedRect(target);

  const claimed = new Map();
  for (const other of ctx.store.unitsOf(unit.ownerId)) {
    if (other === unit || other.targetId !== target.id) continue;
    const at = isChasing(other) ? other.moveTarget : other;
    const key = `${Math.floor(at.x)},${Math.floor(at.y)}`;
    claimed.set(key, (claimed.get(key) || 0) + 1);
  }

  let best = null, bestCost = Infinity;
  for (let ty = top - 1; ty <= bottom; ty++) {
    for (let tx = left - 1; tx <= right; tx++) {
      const onRing = tx < left || tx >= right || ty < top || ty >= bottom;
      if (!onRing || !ctx.map.grid.isWalkable(tx, ty)) continue;
      const cost = Math.hypot(tx + 0.5 - unit.x, ty + 0.5 - unit.y) + 4 * (claimed.get(`${tx},${ty}`) || 0);
      if (cost < bestCost) { bestCost = cost; best = { x: tx + 0.5, y: ty + 0.5 }; }
    }
  }
  return best || { x: target.x, y: target.y };
}

// Nearest enemy worth fighting: anything that moves before any building.
function acquireTarget(ctx, unit) {
  if (unit.stance === 'passive') return null;
  const radius = AGGRO_RADIUS[unit.stance] ?? unit.sight;
  const searchRadius = radius == null ? unit.sight : radius;
  let best = null, bestScore = Infinity;
  for (const other of ctx.spatialGrid.queryRadius(unit.x, unit.y, searchRadius + 2)) {
    if (other.hp === undefined || other.hp <= 0) continue;
    if (other.ownerId === unit.ownerId || other.ownerId === undefined) continue;
    if (!ctx.players[unit.ownerId] || !ctx.players[other.ownerId]) continue;
    if (ctx.players[unit.ownerId].isAllyOf?.(other.ownerId)) continue;
    const d = reachTo(unit, other);
    if (d > searchRadius) continue;
    const score = d + (other.kind === 'building' ? 1000 : 0);
    if (score < bestScore) { bestScore = score; best = other; }
  }
  return best;
}

function dealDamage(ctx, attacker, target) {
  const roll = ctx.rng.range(attacker.dmgMin, attacker.dmgMax);
  const factor = ARMOR_FACTOR[attacker.dmgType]?.[target.armorClass] ?? 1;
  const raw = roll * factor - (target.armor || 0);
  const dmg = Math.max(1, Math.round(raw));
  target.hp = Math.max(0, target.hp - dmg);
  ctx.eventBus.emit('unitDamaged', { attacker, target, dmg });
  if (target.hp <= 0) {
    ctx.eventBus.emit('unitDied', { unit: target, killer: attacker });
    grantHeroXp(ctx, attacker, target);
  }
}

function grantHeroXp(ctx, attacker, slain) {
  const xpValue = (slain.maxHp || 100) * 0.5 + (slain.isHero ? 150 : 0);
  for (const u of ctx.store.unitsOf(attacker.ownerId)) {
    if (!u.isHero || u.hp <= 0) continue;
    const d = Math.hypot(u.x - slain.x, u.y - slain.y);
    if (d > 12) continue;
    u.xp += xpValue;
    while (u.xp >= u.xpToNext) {
      u.xp -= u.xpToNext;
      u.level += 1;
      u.abilityPoints += 1;
      u.maxHp += 40;
      u.hp += 40;
      u.xpToNext = Math.round(u.xpToNext * 1.35);
      ctx.eventBus.emit('heroLeveledUp', { unit: u });
    }
  }
}

export function setStance(unit, stance) {
  unit.stance = stance;
  if (stance === 'passive') unit.targetId = null;
}
