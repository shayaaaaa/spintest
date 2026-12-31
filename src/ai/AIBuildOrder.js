import { openTreeSide } from '../entities/ResourceNode.js';
import { enqueueTrain, enqueueResearch, canAfford, currentSupply } from '../systems/ProductionSystem.js';
import { placeBuilding, orderWork, nearestWorker, hasWorker, needsWork } from '../systems/BuildSystem.js';
import { assignedNode, issueGatherOrder } from '../systems/GatheringSystem.js';
import { siteProblem } from '../world/footprint.js';

// Generic, data-driven build-order logic: derives what to do next purely
// from each race's data table shape (townHallId/workerTypeId/buildings/
// units/techtree), so the same code drives all three races without
// per-race literal step lists to keep in sync by hand.
const ESCORT = 3; // soldiers to have before saving up for the altar and the hero
const LUMBER_WORKERS = 2; // the rest mine; lumber costs are small next to gold
// Extra tiles of walking a worker will accept to avoid each one already at a node.
const CROWDING_COST = 4;

function ownTownHall(ctx, ownerId, race) {
  for (const b of ctx.store.buildingsOf(ownerId)) if (b.typeId === race.townHallId) return b;
  return null;
}

function firstIdleBuilding(ctx, ownerId, predicate) {
  for (const b of ctx.store.buildingsOf(ownerId)) {
    if (b.underConstruction || b.queue.length > 0) continue;
    if (predicate(b)) return b;
  }
  return null;
}

// Non-town-hall production buildings, in declaration order (tier1 before tier2 by convention).
function productionBuildingDefs(race) {
  return Object.values(race.buildings).filter((b) => !b.isTownHall && b.trains?.length);
}

export function runEconomyAndBuildOrder(ctx, ownerId, aiState, difficulty) {
  const player = ctx.players[ownerId];
  const race = ctx.racesById[player.raceId];
  const townHall = ownTownHall(ctx, ownerId, race);
  // Without its hall it can't grow, but what is left goes on fighting.
  if (townHall) {
    const workerCount = [...ctx.store.unitsOf(ownerId)].filter((u) => u.canGather).length;
    if (workerCount < difficulty.workers && townHall.queue.length === 0) enqueueTrain(ctx, townHall, race.workerTypeId);
    assignIdleWorkers(ctx, ownerId, townHall);
  }
  keepBuilding(ctx, ownerId);

  const heroTime = ctx.time >= difficulty.heroAfter;
  const prodDefs = townHall ? productionBuildingDefs(race).filter((d) => heroTime || !d.trains.some((id) => race.heroes?.[id])) : [];
  for (const def of prodDefs) {
    const gateOk = !def.requiresTech || player.researchedTech.has(def.requiresTech);
    if (!gateOk) continue;
    const already = [...ctx.store.buildingsOf(ownerId)].some((b) => b.typeId === def.id);
    if (!already && canAfford(player, def.cost)) {
      buildAt(ctx, ownerId, def, nearTownHall(ctx, townHall, aiState));
      break;
    }
  }

  // Research: walk each unresearched tech whose prereqs are met, at its building.
  const techtree = ctx.techtreesById[race.techtreeId];
  for (const tech of Object.values(techtree)) {
    if (player.researchedTech.has(tech.id)) continue;
    if (!tech.requires.every((r) => player.researchedTech.has(r))) continue;
    const building = firstIdleBuilding(ctx, ownerId, (b) => b.typeId === tech.researchedAt);
    if (building && canAfford(player, tech.cost)) {
      enqueueResearch(ctx, building, tech.id);
      break;
    }
  }

  // Train combat units from any idle production building with something
  // trainable & affordable — whichever kind the army has fewest of, so it comes
  // out mixed instead of being nothing but the cheapest unit on the list.
  const heroDef = race.heroes && Object.values(race.heroes)[0];
  const ownUnits = [...ctx.store.unitsOf(ownerId)];
  const awaitingHero = heroDef && !ownUnits.some((u) => u.typeId === heroDef.id)
    && ![...ctx.store.buildingsOf(ownerId)].some((b) => b.queue.some((q) => q.id === heroDef.id));
  const altarUp = heroDef && [...ctx.store.buildingsOf(ownerId)].some((b) => b.trains.includes(heroDef.id) && !b.underConstruction);
  const soldiers = ownUnits.filter((u) => u.dmgMax > 0 && u.speed > 0 && !u.isHero && u.hp > 0).length;
  const saving = awaitingHero && townHall && heroTime && (altarUp || soldiers >= ESCORT);
  const enough = soldiers >= difficulty.soldiers + Math.floor(ctx.time / difficulty.soldierEvery);
  // Room is held back for the hero, or the army fills the cap and it never fits.
  const reserved = awaitingHero ? heroDef.supplyCost : 0;
  for (const building of ctx.store.buildingsOf(ownerId)) {
    if (saving || enough || building.underConstruction || building.queue.length > 0 || building.typeId === race.townHallId) continue;
    const { used, cap } = currentSupply(ctx, ownerId);
    const options = building.trains
      .map((id) => race.units[id])
      .filter((def) => def
        && (!def.requiresTech || player.researchedTech.has(def.requiresTech))
        && canAfford(player, def.cost)
        && used + reserved + (def.supplyCost ?? 1) <= cap);
    const fielded = (def) => ownUnits.filter((u) => u.typeId === def.id).length;
    options.sort((x, y) => fielded(x) - fielded(y));
    if (options.length > 0) enqueueTrain(ctx, building, options[0].id);
  }

  // Hero: train from the Hero Altar once it exists, and retrain there again
  // whenever the hero has died — hasHero re-evaluates every decision tick,
  // and a dead hero is already gone from the store by the time this runs.
  if (race.heroes) {
    const heroId = Object.keys(race.heroes)[0];
    const hasHero = [...ctx.store.unitsOf(ownerId)].some((u) => u.typeId === heroId);
    const altar = [...ctx.store.buildingsOf(ownerId)].find(
      (b) => !b.underConstruction && b.queue.length === 0 && b.trains?.includes(heroId),
    );
    if (!hasHero && altar && canAfford(player, race.heroes[heroId].cost)) {
      enqueueTrain(ctx, altar, heroId);
    }
  }
}

// Unfinished or battered buildings with nobody on them, because the worker was
// killed or never got there, get someone new.
function keepBuilding(ctx, ownerId) {
  for (const b of ctx.store.buildingsOf(ownerId)) {
    if (!needsWork(b) || (!b.underConstruction && b.hp > b.maxHp * 0.8) || hasWorker(ctx, b)) continue;
    const worker = nearestWorker(ctx, ownerId, b);
    if (worker) orderWork(ctx, worker, b);
  }
}

// Puts anyone standing around to work. Workers keep themselves going from there
// (GatheringSystem moves them on when a node runs out), so this only ever has
// to deal with new ones and any whose order was lost.
function assignIdleWorkers(ctx, ownerId, townHall) {
  const workers = [...ctx.store.unitsOf(ownerId)].filter((u) => u.canGather && u.hp > 0);
  const atNode = new Map();
  let onLumber = 0;
  for (const w of workers) {
    const node = w.gatherNodeId ? ctx.store.get(w.gatherNodeId) : null;
    if (!node) continue;
    atNode.set(node.id, (atNode.get(node.id) || 0) + 1);
    if (node.resourceType === 'lumber') onLumber++;
  }
  // After a raid only woodcutters may be left, and without gold there is no
  // replacing anybody: one of them goes down the mine.
  const jobs = workers.map((w) => assignedNode(ctx, w)?.resourceType), cutter = !jobs.includes('materials') && workers[jobs.indexOf('lumber')];
  const mine = cutter && bestNodeFor(ctx, townHall, 'materials', atNode);
  if (mine) issueGatherOrder(ctx, cutter, mine);
  for (const w of workers) {
    if (w.state !== 'idle') continue;
    // Someone mines first, so there is an income at all; then the lumber quota.
    const logging = onLumber < LUMBER_WORKERS && atNode.size > 0;
    const want = logging ? 'lumber' : 'materials';
    const node = bestNodeFor(ctx, townHall, want, atNode) || bestNodeFor(ctx, townHall, want === 'lumber' ? 'materials' : 'lumber', atNode);
    if (!node) return;
    issueGatherOrder(ctx, w, node);
    atNode.set(node.id, (atNode.get(node.id) || 0) + 1);
    if (node.resourceType === 'lumber') onLumber++;
  }
}

function bestNodeFor(ctx, townHall, resourceType, atNode) {
  let best = null, bestCost = Infinity;
  for (const n of ctx.store.resourceNodes) {
    if (n.resourceType !== resourceType || n.amount <= 0) continue;
    if (resourceType === 'lumber' && !openTreeSide(n, ctx.map.grid, townHall.x, townHall.y)) continue;
    const cost = Math.hypot(n.x - townHall.x, n.y - townHall.y) + CROWDING_COST * (atNode.get(n.id) || 0);
    if (cost < bestCost) { bestCost = cost; best = n; }
  }
  return best;
}

function nearTownHall(ctx, townHall, aiState) {
  aiState.buildRingIndex = (aiState.buildRingIndex || 0) + 1;
  const angle = aiState.buildRingIndex * 2.4;
  const dist = 4 + (aiState.buildRingIndex % 3);
  return { x: townHall.x + Math.cos(angle) * dist, y: townHall.y + Math.sin(angle) * dist };
}

function buildAt(ctx, ownerId, def, spot) {
  const footprint = def.footprint || { w: 2, h: 2 };
  const topLeftX = Math.round(spot.x - footprint.w / 2);
  const topLeftY = Math.round(spot.y - footprint.h / 2);
  if (siteProblem(ctx, topLeftX, topLeftY, footprint)) return false;
  placeBuilding(ctx, ownerId, def, topLeftX, topLeftY, nearestWorker(ctx, ownerId, spot));
  return true;
}
