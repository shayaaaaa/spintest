import { CLOSE_ENOUGH, moveUnitTo, redirectUnit, stopUnit } from './MovementSystem.js';
import { distanceToBuilding, spotBeside } from '../world/footprint.js';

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
// by itself, measured from its post: where it stood, or left its march, when the
// fight began. Afterwards it goes back there. Without that, a wounded enemy
// running for home would draw a whole garrison across the map behind it. A
// target the player pointed at is followed for as long as it lives.
const LEASH_FACTOR = 1.6;
// A chase is re-aimed once its quarry has moved this far, and never more often
// than the interval — path requests share a small per-tick budget.
const CHASE_DRIFT = 0.75;
const CHASE_INTERVAL = 0.4;
const RESCAN_INTERVAL = 1;
const NEAR_POST = 2;
const GIVE_UP_SECONDS = 10;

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
  unit.post = null;
  unit.attackMove = unit.speed > 0 ? { x, y } : null;
  moveUnitTo(ctx, unit, x, y, endMarch, CLOSE_ENOUGH);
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
  unit.post = null;
}

// Distance that has to be covered to hit something. Buildings are measured to
// the nearest edge of their footprint: their centre is inside blocked ground,
// so measuring to that puts every building permanently out of melee reach.
export function reachTo(unit, target) {
  if (target.kind !== 'building') return Math.hypot(target.x - unit.x, target.y - unit.y);
  return distanceToBuilding(unit.x, unit.y, target);
}

const isChasing = (unit) => unit.state === 'moving' && unit.moveTarget?.id !== undefined;

function currentTarget(ctx, unit) {
  let target = unit.targetId ? ctx.store.get(unit.targetId) : null;
  if (target && (target.hp <= 0 || target.ownerId === unit.ownerId)) target = null;

  if (target && !unit.targetOrdered) {
    if (reachTo(unit, target) > unit.sight * LEASH_FACTOR || tooFar(unit, target)) {
      unit.gaveUpOn = target.id; // or it would only pick the same chase up again from here
      unit.gaveUpUntil = ctx.time + GIVE_UP_SECONDS;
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
    const underMoveOrder = unit.state === 'moving' && !unit.attackMove && !isChasing(unit) && unit.moveTarget !== unit.wayBack;
    if (!underMoveOrder) target = acquireTarget(ctx, unit);
    if (target) unit.post ??= { x: unit.x, y: unit.y };
  }
  unit.targetId = target ? target.id : null;
  return target;
}

// Further from the post than a fight is worth following.
const tooFar = (unit, target) => !!unit.post && reachTo(unit.post, target) > unit.sight * LEASH_FACTOR;

// Nothing left to fight: end a chase, then resume an interrupted march, or go
// back to where it was called away from.
function standDown(ctx, unit) {
  if (isChasing(unit)) stopUnit(unit);
  if (unit.state === 'attacking') unit.state = 'idle';
  if (unit.state !== 'idle') return;
  const { post } = unit;
  if (unit.attackMove) {
    unit.post = null;
    moveUnitTo(ctx, unit, unit.attackMove.x, unit.attackMove.y, endMarch, CLOSE_ENOUGH);
  } else if (post) {
    if (Math.hypot(post.x - unit.x, post.y - unit.y) < NEAR_POST) { unit.post = null; return; }
    moveUnitTo(ctx, unit, post.x, post.y, (c, u) => { u.post = null; u.state = 'idle'; }, NEAR_POST);
    unit.wayBack = unit.moveTarget; // unlike an ordered walk, this one it breaks off to fight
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

// Where to stand to hit something: for a building, a tile of its own beside it.
function approachPoint(ctx, unit, target) {
  if (target.kind !== 'building') return { x: target.x, y: target.y };
  return spotBeside(ctx, unit, target, (other) => (other.targetId !== target.id ? null : isChasing(other) ? other.moveTarget : other));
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
    if (d > searchRadius || tooFar(unit, other)) continue;
    if (other.id === unit.gaveUpOn && ctx.time < unit.gaveUpUntil && d > unit.range) continue;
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

export function grantHeroXp(ctx, attacker, slain) {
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
