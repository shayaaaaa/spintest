// Vharn Coven: daemons and dark magic. Original names and setting. The ids
// predate the names and stay as they are so that saved games keep loading.
export default {
  id: 'vharn',
  name: 'Vharn Coven',
  desc: 'Daemons, dark fire and living stone. Magic over muscle.',
  color: '#8a4fb3',
  resourceFlavor: { materials: 'Gold', lumber: 'Lumber' },
  startingUnitCount: 3,
  workerTypeId: 'larvaDrudge',
  townHallId: 'hiveCore',

  units: {
    larvaDrudge: {
      id: 'larvaDrudge', name: 'Initiate', desc: 'Mines gold, cuts lumber and raises buildings.', role: 'worker',
      cost: { materials: 40 }, buildTime: 12, hp: 90, armor: 0, armorClass: 'light',
      speed: 2.6, sight: 5, cargoCapacity: 10, canBuild: true, canGather: true, supplyCost: 1,
    },
    chitinSkirmisher: {
      id: 'chitinSkirmisher', name: 'Daemon', desc: 'Pale horror bound to the coven. Quick and vicious.', role: 'infantry',
      cost: { materials: 70, lumber: 5 }, buildTime: 14, hp: 190, armor: 1, armorClass: 'normal',
      dmg: { min: 7, max: 11, type: 'normal' }, range: 1, cooldown: 0.9, speed: 2.6, sight: 6, supplyCost: 2,
    },
    spinemaw: {
      id: 'spinemaw', name: 'Warlock', desc: 'Hurls bolts of dark fire from a distance.', role: 'ranged',
      cost: { materials: 90, lumber: 20 }, buildTime: 20, hp: 150, armor: 0, armorClass: 'light',
      dmg: { min: 10, max: 14, type: 'piercing' }, range: 4, cooldown: 1.3, speed: 2.4, sight: 7, supplyCost: 2,
    },
    carapaceTitan: {
      id: 'carapaceTitan', name: 'Stone Golem', desc: 'Living rock. Slow, enormous and very hard to bring down.', role: 'heavySiege',
      cost: { materials: 180, lumber: 70 }, buildTime: 36, hp: 550, armor: 5, armorClass: 'fortified',
      dmg: { min: 20, max: 28, type: 'siege' }, range: 1, cooldown: 1.6, speed: 1.8, sight: 6, supplyCost: 2,
    },
  },

  buildings: {
    hiveCore: {
      id: 'hiveCore', name: 'Dark Citadel', desc: 'The heart of the settlement. Trains workers and stores what they bring in.', isTownHall: true, footprint: { w: 3, h: 3 },
      cost: { materials: 400 }, buildTime: 90, hp: 1100, armor: 3, armorClass: 'fortified', sight: 8,
      trains: ['larvaDrudge'],
    },
    barracks: {
      id: 'barracks', name: 'Summoning Hall', desc: 'Calls servants from beyond.', footprint: { w: 2, h: 2 },
      cost: { materials: 150, lumber: 20 }, buildTime: 30, hp: 650, armor: 2, armorClass: 'fortified', sight: 6,
      trains: ['chitinSkirmisher', 'spinemaw', 'carapaceTitan'],
    },
    heroAltar: {
      id: 'heroAltar', name: 'Altar of Shadows', desc: 'Summons the Archmagus.', footprint: { w: 2, h: 2 },
      cost: { materials: 150, lumber: 40 }, buildTime: 35, hp: 500, armor: 2, armorClass: 'fortified', sight: 6,
      trains: ['genestitcher'],
    },
  },

  heroes: {
    genestitcher: {
      id: 'genestitcher', name: 'Archmagus', desc: 'Hero. Master of the coven: blights the ground, binds foes and drives servants into a frenzy.', role: 'hero',
      cost: { materials: 260, lumber: 60 }, buildTime: 45,
      hp: 560, armor: 2, armorClass: 'normal', dmg: { min: 18, max: 26, type: 'piercing' },
      range: 2, cooldown: 1.2, speed: 2.5, sight: 8, cargoCapacity: 0, supplyCost: 5,
      abilities: ['causticSpray', 'neuralLock', 'chitinFrenzy'],
    },
  },

  techtreeId: 'vharnTech',
};
