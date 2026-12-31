import { castAbility, learnAbility } from '../systems/AbilitySystem.js';
import { canAfford } from '../systems/ProductionSystem.js';

const REACH = 6; // tiles around the hero in which a fight is its business

// Spends the hero's skill points and casts whatever suits the fight it is in,
// one spell per decision.
export function runHeroSpells(ctx, ownerId) {
  const hero = [...ctx.store.unitsOf(ownerId)].find((u) => u.isHero && u.hp > 0);
  if (!hero) return;
  if (hero.abilityPoints > 0) {
    const next = [...hero.abilities].sort((a, b) => a.level - b.level).find((a) => a.level < ctx.abilities[a.id].maxLevel);
    if (next) learnAbility(ctx, hero, next.id);
  }
  if (hero.stunnedUntil > ctx.time) return;

  const close = [...ctx.spatialGrid.queryRadius(hero.x, hero.y, REACH)].filter((e) => e.kind === 'unit' && e.hp > 0 && Math.hypot(e.x - hero.x, e.y - hero.y) <= REACH);
  const foes = close.filter((e) => e.ownerId !== ownerId), friends = close.filter((e) => e.ownerId === ownerId && !e.isSummon);
  if (!foes.length) return;
  for (const entry of hero.abilities) {
    const def = ctx.abilities[entry.id];
    if (entry.level <= 0 || entry.cooldownLeft > 0 || !canAfford(ctx.players[ownerId], def.cost)) continue;
    const target = AIM[def.effect]?.(def, entry, foes, friends, hero);
    if (target && castAbility(ctx, hero, entry.id, target).ok) return;
  }
}

const at = (u) => ({ id: u.id, x: u.x, y: u.y });
const most = (list, score) => list.reduce((best, u) => (!best || score(u) > score(best) ? u : best), null);
const AIM = {
  heal(def, entry, foes, friends) {
    const worst = most(friends, (u) => u.maxHp - u.hp);
    return worst && worst.maxHp - worst.hp >= (def.params.amountPerLevel || 40) * entry.level && at(worst);
  },
  buffAttackSpeed(def, entry, foes, friends) {
    const best = most(friends.filter((u) => u.state === 'attacking' && !(u.attackSpeedMultiplier < 1)), (u) => u.dmgMax / u.cooldown);
    return best && at(best);
  },
  damageArea(def, entry, foes) {
    const caught = (u) => foes.filter((f) => Math.hypot(f.x - u.x, f.y - u.y) <= def.params.radius).length;
    const best = most(foes, caught);
    return caught(best) >= 2 && { x: best.x, y: best.y };
  },
  summonTurret(def, entry, foes, friends, hero) {
    const foe = most(foes, (u) => -Math.hypot(u.x - hero.x, u.y - hero.y));
    return { x: (hero.x + foe.x) / 2, y: (hero.y + foe.y) / 2 };
  },
  stun(def, entry, foes) { return at(most(foes, (u) => (u.isHero ? 1000 : 0) + u.hp)); },
};
