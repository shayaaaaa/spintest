import { createUnit } from '../entities/Unit.js';
import { moveUnitTo } from './MovementSystem.js';
import { issueGatherOrder } from './GatheringSystem.js';
import { balance } from '../data/balance.js';

function raceOf(ctx, ownerId) {
  return ctx.racesById[ctx.players[ownerId].raceId];
}

// Population cap is a flat per-player constant (balance.maxPopulation) —
// not building-derived. Workers cost 1, standard combat units cost 2,
// heroes cost 5 (set per-unit in the race data via supplyCost). Counts
// units already queued-but-not-yet-spawned too, not just living ones —
// otherwise queuing several trains back-to-back (each individually still
// under cap at enqueue time) could blow past the cap once they all land.
export function currentSupply(ctx, ownerId) {
  const race = raceOf(ctx, ownerId);
  let used = 0;
  for (const u of ctx.store.unitsOf(ownerId)) used += u.supplyCost || 0;
  for (const b of ctx.store.buildingsOf(ownerId)) {
    for (const job of b.queue) {
      if (job.kind !== 'unit') continue;
      const def = race.units[job.id] || race.heroes?.[job.id];
      used += def?.supplyCost ?? 0;
    }
  }
  return { used, cap: balance.maxPopulation };
}

export function canAfford(player, cost) {
  return Object.entries(cost || {}).every(([res, amt]) => (player.resources[res] || 0) >= amt);
}

// One of each hero at a time, counting any still being trained.
export function hasHero(ctx, ownerId, unitTypeId) {
  return [...ctx.store.unitsOf(ownerId)].some((u) => u.typeId === unitTypeId)
    || [...ctx.store.buildingsOf(ownerId)].some((b) => b.queue.some((j) => j.id === unitTypeId));
}

function pay(player, cost) {
  for (const [res, amt] of Object.entries(cost || {})) player.resources[res] -= amt;
}

// What training one costs right now. A settlement with no workers, and no gold
// to train one, could never recover, so then the first comes free.
export function trainCost(ctx, ownerId, def) {
  if (!def.canGather || canAfford(ctx.players[ownerId], def.cost)) return def.cost;
  const has = [...ctx.store.unitsOf(ownerId)].some((u) => u.canGather && u.hp > 0)
    || [...ctx.store.buildingsOf(ownerId)].some((b) => b.queue.some((j) => j.id === def.id));
  return has ? def.cost : {};
}

export function enqueueTrain(ctx, building, unitTypeId) {
  const player = ctx.players[building.ownerId];
  const race = raceOf(ctx, building.ownerId);
  const def = race.units[unitTypeId] || race.heroes?.[unitTypeId];
  if (!def || building.underConstruction) return { ok: false, reason: 'unavailable' };
  const cost = trainCost(ctx, building.ownerId, def);
  if (!canAfford(player, cost)) return { ok: false, reason: 'cost' };
  const { used, cap } = currentSupply(ctx, building.ownerId);
  const supplyCost = def.supplyCost ?? 1;
  if (used + supplyCost > cap) return { ok: false, reason: 'supply' };
  if (def.requiresTech && !player.researchedTech.has(def.requiresTech)) return { ok: false, reason: 'tech' };
  if (race.heroes?.[unitTypeId] && hasHero(ctx, building.ownerId, unitTypeId)) return { ok: false, reason: 'oneHeroOfType' };
  pay(player, cost);
  building.queue.push({ kind: 'unit', id: unitTypeId, timeLeft: def.buildTime, totalTime: def.buildTime, free: cost !== def.cost });
  ctx.eventBus.emit('resourcesChanged', { ownerId: building.ownerId });
  return { ok: true };
}

export function enqueueResearch(ctx, building, techId) {
  const player = ctx.players[building.ownerId];
  const race = raceOf(ctx, building.ownerId);
  const techtree = ctx.techtreesById[race.techtreeId];
  const def = techtree[techId];
  if (!def || building.underConstruction) return { ok: false, reason: 'unavailable' };
  if (player.researchedTech.has(techId)) return { ok: false, reason: 'already' };
  if (!def.requires.every((r) => player.researchedTech.has(r))) return { ok: false, reason: 'prereq' };
  if (!canAfford(player, def.cost)) return { ok: false, reason: 'cost' };
  pay(player, def.cost);
  building.queue.push({ kind: 'tech', id: techId, timeLeft: def.researchTime, totalTime: def.researchTime });
  ctx.eventBus.emit('resourcesChanged', { ownerId: building.ownerId });
  return { ok: true };
}

// Takes a job out of the queue and hands back everything paid for it.
export function cancelJob(ctx, building, index) {
  const job = building.queue[index];
  if (!job) return { ok: false };
  const race = raceOf(ctx, building.ownerId);
  const def = job.kind === 'tech' ? ctx.techtreesById[race.techtreeId][job.id] : race.units[job.id] || race.heroes?.[job.id];
  building.queue.splice(index, 1);
  if (!job.free) refund(ctx, building.ownerId, def?.cost, 1);
  return { ok: true };
}

// Abandons a building that is still going up, for most of its price back.
const SCRAP_REFUND = 0.75;
export function cancelConstruction(ctx, building) {
  if (!building.underConstruction || building.hp <= 0) return { ok: false };
  refund(ctx, building.ownerId, raceOf(ctx, building.ownerId).buildings[building.typeId].cost, SCRAP_REFUND);
  building.hp = 0;
  return { ok: true };
}

function refund(ctx, ownerId, cost, share) {
  const player = ctx.players[ownerId];
  for (const [res, amt] of Object.entries(cost || {})) player.resources[res] += Math.floor(amt * share);
  ctx.eventBus.emit('resourcesChanged', { ownerId });
}

export function updateProduction(ctx, dt) {
  for (const building of ctx.store.all) {
    if (building.kind !== 'building') continue;

    if (building.underConstruction) continue; // see BuildSystem
    if (building.queue.length === 0) continue;
    const job = building.queue[0];
    job.timeLeft -= dt;
    if (job.timeLeft > 0) continue;

    building.queue.shift();
    if (job.kind === 'unit') spawnTrainedUnit(ctx, building, job.id);
    else if (job.kind === 'tech') {
      ctx.players[building.ownerId].researchedTech.add(job.id);
      ctx.eventBus.emit('techResearched', { ownerId: building.ownerId, techId: job.id });
    }
  }
}

function spawnTrainedUnit(ctx, building, unitTypeId) {
  const race = raceOf(ctx, building.ownerId);
  const def = race.units[unitTypeId] || race.heroes?.[unitTypeId];
  const isHero = !!race.heroes?.[unitTypeId];
  const spot = findSpawnSpot(ctx, building);
  const unit = createUnit(ctx.store, { ownerId: building.ownerId, def, x: spot.x, y: spot.y, isHero });
  ctx.eventBus.emit('unitSpawned', { unit, building });

  const ahead = { x: spot.x, y: spot.y + 2 };
  const rally = building.rallyPoint || (ctx.map.grid.isWalkable(Math.floor(ahead.x), Math.floor(ahead.y)) ? ahead : spot);
  const node = rally.nodeId && unit.canGather ? ctx.store.get(rally.nodeId) : null;
  if (node?.amount > 0) return issueGatherOrder(ctx, unit, node);
  if (rally.x !== spot.x || rally.y !== spot.y) moveUnitTo(ctx, unit, rally.x, rally.y, null, 2.5); // others may be standing there already
}

// The free tile nearest the building's front door that leads somewhere, taking
// one nobody is standing on if there is one.
function findSpawnSpot(ctx, building) {
  const { grid } = ctx.map, { w, h } = building.footprint;
  const doorX = building.x, doorY = building.y + h / 2 + 0.5;
  const spots = [];
  for (let ty = Math.floor(building.y - h / 2) - 4; ty <= building.y + h / 2 + 4; ty++) {
    for (let tx = Math.floor(building.x - w / 2) - 4; tx <= building.x + w / 2 + 4; tx++) {
      if (!grid.isWalkable(tx, ty)) continue;
      const x = tx + 0.5, y = ty + 0.5;
      const taken = [...ctx.spatialGrid.queryRadius(x, y, 1)].some((e) => e.kind === 'unit' && Math.hypot(e.x - x, e.y - y) < 0.5);
      spots.push({ x, y, rank: Math.hypot(x - doorX, y - doorY) + (taken ? 1.5 : 0) });
    }
  }
  spots.sort((a, b) => a.rank - b.rank);
  return spots.find((s) => leadsSomewhere(grid, Math.floor(s.x), Math.floor(s.y))) ?? spots[0] ?? { x: doorX, y: doorY };
}

// A gap closed in by trees and walls is no use to anyone.
function leadsSomewhere(grid, tx, ty) {
  const seen = new Set([grid.index(tx, ty)]), queue = [[tx, ty]];
  while (queue.length && seen.size < 150) {
    const [x, y] = queue.shift();
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (!grid.isWalkable(nx, ny) || seen.has(grid.index(nx, ny))) continue;
      seen.add(grid.index(nx, ny));
      queue.push([nx, ny]);
    }
  }
  return seen.size >= 150;
}
