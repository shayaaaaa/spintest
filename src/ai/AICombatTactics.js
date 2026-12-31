import { CLOSE_ENOUGH, moveUnitTo } from '../systems/MovementSystem.js';
import { attackMoveTo, clearCombatOrders } from '../systems/CombatSystem.js';
import { currentSupply } from '../systems/ProductionSystem.js';

const RETREAT_HP_RATIO = 0.3;

// Note: the AI targets the enemy's known town hall directly rather than
// scouting through its own fog of war — an intentional simplification
// (per the prototype's "AI doesn't need to be sophisticated" scope), not
// a claim that the AI plays under the same information limits as a human.
//
// Falls back to any building once the hall is gone: a player is only beaten
// when nothing of theirs is left standing.
function attackObjective(ctx, ownerId) {
  let fallback = null;
  for (const b of ctx.store.all) {
    if (b.kind !== 'building' || b.ownerId === ownerId || b.hp <= 0) continue;
    if (b.isTownHall) return b;
    fallback = fallback || b;
  }
  return fallback;
}

// Sends a unit to its own spot around the objective. One shared destination
// would have the whole army contending for a single tile when it gets there.
function marchOn(ctx, unit, objective, index) {
  const a = index * 2.399963229728653, r = 2.5 + 0.55 * Math.sqrt(index);
  const x = Math.min(ctx.map.width - 1.5, Math.max(1.5, objective.x + Math.cos(a) * r));
  const y = Math.min(ctx.map.height - 1.5, Math.max(1.5, objective.y + Math.sin(a) * r));
  attackMoveTo(ctx, unit, x, y);
}

function armyUnits(ctx, ownerId) {
  return [...ctx.store.unitsOf(ownerId)].filter((u) => u.dmgMax > 0 && u.speed > 0 && !u.isHero && u.hp > 0);
}

// Anyone left on the other side who could fight back?
const defended = (ctx, ownerId) => [...ctx.store.all].some((u) => u.kind === 'unit' && u.ownerId !== ownerId && u.hp > 0 && u.dmgMax > 0);

export function runArmyTactics(ctx, ownerId, aiState, difficulty) {
  const townHall = [...ctx.store.buildingsOf(ownerId)].find((b) => b.isTownHall);
  const army = armyUnits(ctx, ownerId);

  // Retreat badly wounded units engaged in combat.
  const danger = defended(ctx, ownerId);
  for (const u of army) {
    if (danger && u.state === 'attacking' && u.hp / u.maxHp < RETREAT_HP_RATIO && townHall) {
      clearCombatOrders(u);
      u.inWave = false;
      moveUnitTo(ctx, u, townHall.x, townHall.y + 2, null, CLOSE_ENOUGH);
    }
  }
  const hero = [...ctx.store.unitsOf(ownerId)].find((u) => u.isHero && u.hp > 0);
  if (danger && hero && hero.hp / hero.maxHp < RETREAT_HP_RATIO && townHall && hero.state !== 'moving') {
    clearCombatOrders(hero);
    hero.inWave = false;
    moveUnitTo(ctx, hero, townHall.x, townHall.y + 2, null, CLOSE_ENOUGH);
  }

  if (aiState.attacking) {
    const wave = [...army, hero].filter((u) => u?.inWave);
    if (wave.length < (danger ? Math.max(2, aiState.lastAttackSize / 3) : 1)) { aiState.attacking = false; return; }
    // Anyone who has run out of things to fight moves on to what is left.
    const objective = attackObjective(ctx, ownerId);
    if (!objective) return;
    // With nobody to guard against, or no room to train more, those at home
    // come along too.
    const { used, cap } = currentSupply(ctx, ownerId);
    if (!danger || (used >= cap - 1 && aiState.waves > 2)) for (const u of [...army, hero]) if (u && !u.inWave && u.state === 'idle' && (!danger || u.hp > u.maxHp * 0.6)) { u.inWave = true; wave.push(u); }
    wave.forEach((u, i) => { if (u.state === 'idle') marchOn(ctx, u, objective, i); });
    return;
  }

  if (ctx.time < difficulty.graceSeconds) return;

  const idleArmy = army.filter((u) => u.state === 'idle');
  const threshold = Math.max(4, Math.round(8 * difficulty.armySizeScale));
  const timeSinceAttack = ctx.time - (aiState.lastAttackTime || 0);
  // Even one will do against somebody with nobody left to stop them.
  const shouldAttack = idleArmy.length >= threshold || (army.length >= 3 && timeSinceAttack > difficulty.aggressionInterval) || (!danger && idleArmy.length > 0);
  if (!shouldAttack || army.length === 0) return;

  const target = attackObjective(ctx, ownerId);
  if (!target) return;

  // Attacks start small and grow, so the first is a warning and not the end;
  // the rest stay to guard. Nobody holds back from an open door.
  const size = danger ? difficulty.firstWave + 2 * aiState.waves : Infinity;
  const wave = [hero, ...army].filter((u) => u && u.state !== 'attacking').slice(0, size);
  wave.forEach((u, i) => {
    u.inWave = true;
    marchOn(ctx, u, target, i);
  });
  aiState.attacking = true;
  aiState.lastAttackTime = ctx.time;
  aiState.lastAttackSize = wave.length;
  if (danger) aiState.waves++;
}
