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

export function enqueueTrain(ctx, building, unitTypeId) {
  const player = ctx.players[building.ownerId];
  const race = raceOf(ctx, building.ownerId);
  const def = race.units[unitTypeId] || race.heroes?.[unitTypeId];
  if (!def || building.underConstruction) return { ok: false, reason: 'unavailable' };
  if (!canAfford(player, def.cost)) return { ok: false, reason: 'cost' };
  const { used, cap } = currentSupply(ctx, building.ownerId);
  const supplyCost = def.supplyCost ?? 1;
  if (used + supplyCost > cap) return { ok: false, reason: 'supply' };
  if (def.requiresTech && !player.researchedTech.has(def.requiresTech)) return { ok: false, reason: 'tech' };
  if (race.heroes?.[unitTypeId] && hasHero(ctx, building.ownerId, unitTypeId)) return { ok: false, reason: 'oneHeroOfType' };
  pay(player, def.cost);
  building.queue.push({ kind: 'unit', id: unitTypeId, timeLeft: def.buildTime, totalTime: def.buildTime });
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
  refund(ctx, building.ownerId, def?.cost, 1);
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

    if (building.underConstruction) {
      if (building.hp <= 0) continue; // destroyed this tick — don't build it back
      building.constructionProgress += dt / building.constructionTime;
      building.maxHp = building.constructionMaxHp;
      // Health is *added* as the work goes on rather than set from progress, so
      // damage taken while it goes up counts instead of being erased each tick.
      building.hp = Math.min(building.maxHp, building.hp + building.maxHp * dt / building.constructionTime);
      if (building.constructionProgress >= 1) {
        building.underConstruction = false;
        building.hp = Math.min(building.maxHp, Math.ceil(building.hp));
        ctx.eventBus.emit('buildingCompleted', { building });
      }
      continue;
    }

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

  const rally = building.rallyPoint || { x: spot.x, y: spot.y + 2 };
  const node = rally.nodeId && unit.canGather ? ctx.store.get(rally.nodeId) : null;
  if (node?.amount > 0) return issueGatherOrder(ctx, unit, node);
  if (rally.x !== spot.x || rally.y !== spot.y) moveUnitTo(ctx, unit, rally.x, rally.y);
}

function findSpawnSpot(ctx, building) {
  const { footprint } = building;
  const cx = building.x, cy = building.y + footprint.h / 2 + 0.5;
  for (let r = 0; r < 6; r++) {
    const tx = Math.floor(cx), ty = Math.floor(cy) + r;
    if (ctx.map.grid.isWalkable(tx, ty)) return { x: tx + 0.5, y: ty + 0.5 };
  }
  return { x: cx, y: cy };
}
