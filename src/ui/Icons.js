import { teamOf } from '../game/teams.js';

// Which painted picture stands for each spell or command, with an optional
// hue shift so pictures that share a shape still read apart at a glance.
const PICTURES = {
  overclock: ['shield', 28], turretDrop: ['summonedTurret'], forgeRepair: ['heal'],
  rendingPounce: ['claw'], primalHowl: ['berserk'], mendFlesh: ['heal'],
  causticSpray: ['nova', 105], neuralLock: ['bolt', 215], chitinFrenzy: ['breath', 300],
  move: ['move', 105], stop: ['stop'], hold: ['hold', 205], cancel: ['cancel'],
  attack_cogforge: ['attack'], attack_thornback: ['axe'], attack_vharn: ['claw', 300],
  learn: ['fire', 45], rally: ['move', 45],
};

// Drawn from the model because the painted picture shows someone else.
const SELF_PORTRAIT = new Set(['ironwright']);

export class Icons {
  constructor(pack, renderer) {
    this.pack = pack; this.renderer = renderer;
    this.shots = new Map();
  }

  // { url, hue } for a unit, building, spell or command id.
  get(id, race = null) {
    const [name, hue = 0] = PICTURES[`${id}_${race}`] || PICTURES[id] || [id];
    const url = !SELF_PORTRAIT.has(id) && this.pack.icons[name];
    if (url) return { url, hue };
    // Buildings look different for every side; people are only ever on one.
    const own = `${race}:${id}`;
    return { url: this.shot(this.renderer.library.has(own) ? own : id), hue: 0 };
  }

  of(game, e) {
    if (e.kind === 'resourceNode') return this.get(e.resourceType === 'lumber' ? 'lumber' : 'gold');
    return e.kind === 'building' ? this.get(e.typeId, game.players[e.ownerId].raceId) : this.get(e.typeId);
  }

  // Buildings have no painted picture, so they sit for a photograph.
  shot(model, size = 128) {
    const key = `${model}@${size}`;
    if (!this.shots.has(key)) this.shots.set(key, this.renderer.snapshot(model, teamOf({ localPlayerId: 0, players: {} }, 0).rgb, size));
    return this.shots.get(key);
  }
}
