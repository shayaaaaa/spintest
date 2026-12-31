// Serialization format + localStorage I/O. Reconstructing live entities
// from a snapshot is Game.js's job (applySnapshot) since it already owns
// store/map/grid setup — this file only knows the plain-data shape.
import { assignedNode } from '../systems/GatheringSystem.js';
import { isOnJob } from '../systems/BuildSystem.js';

const STORAGE_KEY = 'rts_prototype_save_v1';

const place = (e) => (e ? { x: e.x, y: e.y } : undefined);

// What a unit has been told to do. Ids change on loading, so mines, trees and
// buildings are remembered by where they stand.
function jobOf(ctx, u) {
  if (isOnJob(u)) return { work: place(ctx.store.get(u.workingOn)), gather: place(ctx.store.get(u.resumeNodeId)) };
  const node = assignedNode(ctx, u);
  if (node && u.state !== 'idle') return { gather: place(node) };
  const foe = u.targetOrdered && ctx.store.get(u.targetId);
  if (foe) return { strike: { ...place(foe), kind: foe.kind } };
  if (u.attackMove) return { march: place(u.attackMove) };
  if (u.state === 'moving' && u.moveTarget && u.moveTarget.id === undefined) return { go: place(u.moveTarget) };
  return undefined;
}

export function serialize(ctx) {
  const players = Object.values(ctx.players).map((p) => ({
    id: p.id, raceId: p.raceId, isAI: p.isAI,
    resources: { ...p.resources }, researchedTech: [...p.researchedTech],
    explored: [...(ctx.fogByOwner[p.id]?.grid ?? [])].map((v) => (v ? 1 : 0)).join(''),
    plan: ctx.aiControllers.find((ai) => ai.ownerId === p.id)?.state,
  }));

  const units = [];
  const buildings = [];
  const resourceNodes = [];
  for (const e of ctx.store.all) {
    if (e.hp <= 0) continue; // already falling
    if (e.kind === 'unit') {
      units.push({
        ownerId: e.ownerId, typeId: e.typeId, x: e.x, y: e.y, hp: e.hp, maxHp: e.maxHp, isHero: e.isHero,
        level: e.level, xp: e.xp, xpToNext: e.xpToNext, abilityPoints: e.abilityPoints,
        abilities: e.abilities.map((a) => ({ id: a.id, level: a.level, cooldownLeft: a.cooldownLeft })),
        cargoType: e.cargoType, cargoAmount: e.cargoAmount, stance: e.stance,
        isSummon: e.isSummon, expiresAt: e.expiresAt, inWave: e.inWave, job: jobOf(ctx, e),
        attackTimer: e.attackTimer, stunnedUntil: e.stunnedUntil, attackSpeedMultiplier: e.attackSpeedMultiplier, attackSpeedExpiresAt: e.attackSpeedExpiresAt,
      });
    } else if (e.kind === 'building') {
      buildings.push({
        ownerId: e.ownerId, typeId: e.typeId, x: e.x, y: e.y, hp: e.hp,
        foundBy: Object.keys(ctx.fogByOwner).filter((id) => ctx.fogByOwner[id].seen.has(e.id)),
        underConstruction: e.underConstruction, constructionProgress: e.constructionProgress,
        queue: e.queue.map((q) => ({ ...q })), rally: e.rallyPoint && { x: e.rallyPoint.x, y: e.rallyPoint.y, onNode: !!e.rallyPoint.nodeId },
      });
    } else if (e.kind === 'resourceNode') {
      resourceNodes.push({ resourceType: e.resourceType, amount: e.amount, x: e.x, y: e.y, maxHarvesters: e.maxHarvesters });
    }
  }

  return { version: 1, levelId: ctx.levelId, time: ctx.time, players, units, buildings, resourceNodes };
}

export function saveToLocalStorage(ctx) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serialize(ctx)));
    return true;
  } catch {
    return false;
  }
}

export function loadFromLocalStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function hasSavedGame() {
  try {
    return !!localStorage.getItem(STORAGE_KEY);
  } catch {
    return false;
  }
}

export function clearSavedGame() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore — nothing to clear if storage isn't accessible
  }
}
