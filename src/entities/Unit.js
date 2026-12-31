import { Transform, Health, Owner, Cargo, Combat } from './components.js';

// How wide each role's body is, relative to the size it is drawn at. Movement
// keeps units apart by these rather than by one assumed size: a mounted unit is
// a third wider than a worker, and spacing everything as if it were
// worker-sized would leave the big ones visibly overlapping.
const BODY_WIDTH_BY_ROLE = {
  worker: 0.72,
  infantry: 0.72, raider: 0.72, fastStriker: 0.72,
  ranged: 0.80,
  lightVehicle: 0.92, heavyVehicle: 0.92, heavyBeast: 0.92, heavySiege: 0.92,
  summon: 0.60,
};
const DEFAULT_BODY_WIDTH = 0.72;

// Drawn size in tiles.
function drawnSize(role, isHero) {
  return isHero ? 0.85 : role === 'worker' ? 0.75 : 0.7;
}

export function bodyRadiusOf(role, isHero) {
  return (BODY_WIDTH_BY_ROLE[role] ?? DEFAULT_BODY_WIDTH) * drawnSize(role, isHero) / 2;
}

// Builds a live unit entity from a data-table unit definition (see
// src/data/races/*.js). Engine code only ever reads `def` fields by name —
// content authors never touch this file.
export function createUnit(store, { ownerId, def, x, y, isHero = false }) {
  const entity = {
    kind: 'unit',
    typeId: def.id,
    name: def.name,
    role: def.role,
    isHero,
    bodyRadius: bodyRadiusOf(def.role, isHero),
    ...Transform(x, y),
    ...Owner(ownerId),
    ...Health(def.hp),
    ...Cargo(def.cargoCapacity || 0),
    ...Combat({
      dmgMin: def.dmg?.min ?? 0,
      dmgMax: def.dmg?.max ?? 0,
      dmgType: def.dmg?.type ?? 'normal',
      range: def.range ?? 1,
      cooldown: def.cooldown ?? 1,
      sight: def.sight ?? 6,
    }),
    armor: def.armor ?? 0,
    armorClass: def.armorClass ?? 'normal',
    speed: def.speed ?? 2.4,
    canBuild: !!def.canBuild,
    canGather: !!def.canGather,
    supplyCost: def.supplyCost ?? 1,

    // Movement / order state
    state: 'idle', // idle | moving | attacking | gathering | gatherQueued | depositing | building
    path: null,
    pathIndex: 0,
    moveTarget: null, // {x,y} final destination
    order: null,      // pending high-level order, e.g. {type:'gather', nodeId}

    // Hero-only fields (unused otherwise)
    level: isHero ? 1 : 0,
    xp: 0,
    xpToNext: isHero ? 100 : Infinity,
    abilityPoints: isHero ? 1 : 0,
    abilities: isHero ? (def.abilities || []).map((id) => ({ id, level: 0, cooldownLeft: 0 })) : [],
  };
  return store.add(entity);
}

// A ballista a hero sets up: it stands where it is put, and not for long.
export function createSummon(store, { ownerId, x, y, hp, maxHp = hp, expiresAt }) {
  return store.add({
    kind: 'unit', typeId: 'summonedTurret', name: 'Ballista', role: 'summon', isHero: false,
    bodyRadius: bodyRadiusOf('summon', false),
    ...Transform(x, y), ...Owner(ownerId), ...Health(maxHp), ...Cargo(0),
    ...Combat({ dmgMin: 8, dmgMax: 14, dmgType: 'piercing', range: 5, cooldown: 1, sight: 6 }),
    hp, armor: 2, armorClass: 'fortified',
    speed: 0, canBuild: false, canGather: false, supplyCost: 0,
    state: 'idle', path: null, pathIndex: 0, moveTarget: null, order: null,
    level: 0, xp: 0, xpToNext: Infinity, abilityPoints: 0, abilities: [],
    isSummon: true, expiresAt,
  });
}

export function isAlive(unit) {
  return unit.hp > 0;
}
