import { createBuilding } from '../entities/Building.js';
import { moveUnitTo, redirectUnit } from './MovementSystem.js';
import { issueGatherOrder, leaveGatherNode, assignedNode } from './GatheringSystem.js';
import { clearCombatOrders } from './CombatSystem.js';
import { blockedRect, distanceToBuilding, spotBeside } from '../world/footprint.js';

// Raising and mending buildings. Nothing goes up by itself: a worker walks to
// the site and hammers until it is done, then goes back to what it was doing.
const HELPER_SPEED = 0.4;     // what each worker after the first adds
const REPAIR_TIME_FACTOR = 1.5; // mending from nothing, against building anew
const REPAIR_COST_SHARE = 0.35;
const REACH = 2;              // over the heads of a crowd, if it has to
const WORK_AROUND = 1.4;      // makes do with this near its place if someone is in it

// Pays for a building, stakes out the ground and, given a worker, sends it.
export function placeBuilding(ctx, ownerId, def, left, top, worker = null) {
  const { w, h } = def.footprint || { w: 2, h: 2 }, player = ctx.players[ownerId];
  for (const [res, amt] of Object.entries(def.cost || {})) player.resources[res] -= amt;
  const building = createBuilding(ctx.store, { ownerId, def, x: left + w / 2, y: top + h / 2, underConstruction: true });
  ctx.map.grid.setRectBlocked(left, top, w, h, true);
  if (worker) orderWork(ctx, worker, building);
  clearSite(ctx, building);
  ctx.eventBus.emit('resourcesChanged', { ownerId });
  ctx.eventBus.emit('buildingPlaced', { building });
  return building;
}

export const needsWork = (b) => b?.kind === 'building' && b.hp > 0 && (b.underConstruction || b.hp < b.maxHp);

export function orderWork(ctx, unit, building) {
  const back = unit.resumeNodeId && isOnJob(unit) ? unit.resumeNodeId : assignedNode(ctx, unit)?.id ?? null;
  leaveGatherNode(ctx, unit);
  clearCombatOrders(unit);
  const taken = (other) => (other.workingOn !== building.id ? null : other.state === 'building' ? other : other.state === 'moving' && other.moveTarget === other.workTrip ? other.moveTarget : null);
  const spot = spotBeside(ctx, unit, building, taken);
  unit.workingOn = building.id;
  unit.resumeNodeId = back;
  moveUnitTo(ctx, unit, spot.x, spot.y, (c, u) => begin(c, u, building), WORK_AROUND);
  unit.workTrip = unit.moveTarget; // any later order replaces moveTarget, and with it this job
}

function begin(ctx, unit, building) {
  if (!needsWork(ctx.store.get(building.id)) || distanceToBuilding(unit.x, unit.y, building) > REACH) return finish(ctx, unit);
  unit.state = 'building';
  unit.facing = Math.atan2(building.y - unit.y, building.x - unit.x);
}

function finish(ctx, unit) {
  const node = unit.resumeNodeId ? ctx.store.get(unit.resumeNodeId) : null;
  unit.state = 'idle';
  unit.workingOn = unit.resumeNodeId = null;
  if (node?.amount > 0) issueGatherOrder(ctx, unit, node);
}

// Hammering, or walking to the site.
export const isOnJob = (u) => u.state === 'building' || (u.state === 'moving' && !!u.workTrip && u.moveTarget === u.workTrip);

// Is anyone building it, or on the way to?
export function hasWorker(ctx, building) {
  for (const u of ctx.store.unitsOf(building.ownerId)) {
    if (u.workingOn === building.id && u.hp > 0 && isOnJob(u)) return true;
  }
  return false;
}

export function nearestWorker(ctx, ownerId, at, among = ctx.store.unitsOf(ownerId)) {
  let best = null, bestCost = Infinity;
  for (const u of among) {
    if (!u.canBuild || u.hp <= 0 || u.state === 'building') continue;
    // Someone standing about, or with empty hands, before a loaded miner.
    const cost = Math.hypot(u.x - at.x, u.y - at.y) + (u.state === 'idle' ? 0 : 2) + (u.cargoAmount ? 3 : 0);
    if (cost < bestCost) { bestCost = cost; best = u; }
  }
  return best;
}

export function updateBuilders(ctx, dt) {
  const crews = new Map();
  for (const unit of ctx.store.all) {
    if (unit.kind !== 'unit' || unit.state !== 'building' || unit.hp <= 0) continue;
    const b = ctx.store.get(unit.workingOn);
    if (!needsWork(b)) { finish(ctx, unit); continue; }
    if (!crews.has(b)) crews.set(b, []);
    crews.get(b).push(unit);
  }
  for (const [b, crew] of crews) {
    const speed = 1 + HELPER_SPEED * (crew.length - 1);
    if (b.underConstruction) raise(ctx, b, dt * speed);
    else if (!mend(ctx, b, dt * speed)) for (const u of crew) finish(ctx, u);
  }
}

function raise(ctx, b, dt) {
  b.constructionProgress += dt / b.constructionTime;
  b.maxHp = b.constructionMaxHp;
  // Health is *added* as the work goes on rather than set from progress, so
  // damage taken while it goes up counts instead of being erased each tick.
  b.hp = Math.min(b.maxHp, b.hp + b.maxHp * dt / b.constructionTime);
  if (b.constructionProgress < 1) return;
  b.underConstruction = false;
  b.hp = Math.min(b.maxHp, Math.ceil(b.hp));
  ctx.eventBus.emit('buildingCompleted', { building: b });
}

// False when there is nothing left to pay for materials with.
function mend(ctx, b, dt) {
  const player = ctx.players[b.ownerId], cost = player.race.buildings[b.typeId].cost || {}, share = dt / (b.constructionTime * REPAIR_TIME_FACTOR);
  b.repairOwed ??= {};
  for (const [res, amt] of Object.entries(cost)) {
    const owed = (b.repairOwed[res] || 0) + amt * REPAIR_COST_SHARE * share, whole = Math.floor(owed);
    if (whole > (player.resources[res] || 0)) return false;
    player.resources[res] -= whole;
    b.repairOwed[res] = owed - whole;
  }
  b.hp = Math.min(b.maxHp, b.hp + b.maxHp * share);
  return true;
}

// Whoever is standing on ground that has just been built on steps off it, and
// anyone whose route led across it finds another.
function clearSite(ctx, building) {
  const { left, top, right, bottom } = blockedRect(building), grid = ctx.map.grid;
  for (const u of ctx.store.all) {
    if (u.kind !== 'unit' || u.hp <= 0) continue;
    if (u.state === 'moving') {
      if (u.path?.slice(u.pathIndex).some((p) => !grid.isWalkable(p.tx, p.ty))) redirectUnit(ctx, u, u.moveTarget.x, u.moveTarget.y, true);
      continue;
    }
    if (u.x < left || u.x >= right || u.y < top || u.y >= bottom) continue;
    const node = u.gatherNodeId ? ctx.store.get(u.gatherNodeId) : null;
    if (node && (u.state === 'gathering' || u.state === 'gatherQueued')) { leaveGatherNode(ctx, u); issueGatherOrder(ctx, u, node); continue; }
    if (u.speed <= 0) continue;
    const spot = spotBeside(ctx, u, building, (other) => other.siteExit);
    u.siteExit = spot;
    moveUnitTo(ctx, u, spot.x, spot.y);
  }
  for (const u of ctx.store.all) if (u.siteExit) u.siteExit = null;
}
