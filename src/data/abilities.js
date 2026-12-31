// Shared ability registry, keyed by id. Race hero defs (src/data/races/*)
// reference these ids in their `abilities` list; engine code in
// AbilitySystem.js only knows `effect` names, never a specific ability.
export const abilities = {
  // --- Kingdom: Lord Marshal ---
  overclock: {
    id: 'overclock', name: 'Battle Cry', targeting: 'unit', cooldown: 14, cost: { lumber: 25 },
    effect: 'buffAttackSpeed', params: { duration: 8, magnitudePerLevel: 0.12 }, maxLevel: 3,
    description: 'A friendly unit strikes faster for a short time.',
  },
  turretDrop: {
    id: 'turretDrop', name: 'Deploy Ballista', targeting: 'point', cooldown: 22, cost: { lumber: 45 },
    effect: 'summonTurret', params: { hpPerLevel: 110, duration: 25 }, maxLevel: 3,
    description: 'Sets up a ballista at the target point for a short time.',
  },
  forgeRepair: {
    id: 'forgeRepair', name: 'Blessing', targeting: 'unit', cooldown: 10, cost: { lumber: 20 },
    effect: 'heal', params: { amountPerLevel: 60 }, maxLevel: 3,
    description: 'Heals a friendly unit.',
  },

  // --- Clans: Storm Chieftain ---
  rendingPounce: {
    id: 'rendingPounce', name: 'Rending Storm', targeting: 'point', cooldown: 12, cost: { lumber: 30 },
    effect: 'damageArea', params: { radius: 2.2, dmgPerLevel: 28 }, maxLevel: 3,
    description: 'Savages every enemy in the target area.',
  },
  primalHowl: {
    id: 'primalHowl', name: 'War Cry', targeting: 'unit', cooldown: 14, cost: { lumber: 25 },
    effect: 'buffAttackSpeed', params: { duration: 8, magnitudePerLevel: 0.12 }, maxLevel: 3,
    description: 'A friendly unit strikes faster for a short time.',
  },
  mendFlesh: {
    id: 'mendFlesh', name: 'Spirit Mend', targeting: 'unit', cooldown: 10, cost: { lumber: 20 },
    effect: 'heal', params: { amountPerLevel: 65 }, maxLevel: 3,
    description: 'Heals a friendly unit.',
  },

  // --- Coven: Archmagus ---
  causticSpray: {
    id: 'causticSpray', name: 'Blight', targeting: 'point', cooldown: 12, cost: { lumber: 30 },
    effect: 'damageArea', params: { radius: 2.4, dmgPerLevel: 26 }, maxLevel: 3,
    description: 'Corrodes every enemy in the target area.',
  },
  neuralLock: {
    id: 'neuralLock', name: 'Bind Soul', targeting: 'unit', cooldown: 16, cost: { lumber: 35 },
    effect: 'stun', params: { durationPerLevel: 1.2 }, maxLevel: 3,
    description: 'Freezes an enemy where it stands.',
  },
  chitinFrenzy: {
    id: 'chitinFrenzy', name: 'Dark Frenzy', targeting: 'unit', cooldown: 14, cost: { lumber: 25 },
    effect: 'buffAttackSpeed', params: { duration: 8, magnitudePerLevel: 0.12 }, maxLevel: 3,
    description: 'A friendly unit strikes faster for a short time.',
  },
};
