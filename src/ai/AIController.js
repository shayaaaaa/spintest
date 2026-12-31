import { runEconomyAndBuildOrder } from './AIBuildOrder.js';
import { runArmyTactics } from './AICombatTactics.js';
import { runHeroSpells } from './AIHeroSpells.js';

const DEFAULT_DIFFICULTY = {
  decisionInterval: 1.2,   // seconds between AI decisions (~0.8Hz)
  soldiers: 3,             // the most it keeps to begin with...
  soldierEvery: 360,       // ...and one more each time this many seconds go by
  firstWave: 2,            // how many come the first time; two more each time after
  aggressionInterval: 90,  // seconds between forced attacks even with a small army
  graceSeconds: 180,       // no attack before this, however ready it is
  workers: 7,              // how many it keeps gathering
  heroAfter: 420,          // when it starts putting gold aside for its hero
  armySizeScale: 1,        // multiplies the idle-army-size attack threshold
  incomeMultiplier: 1,     // small passive resource trickle scalar
};

// One brain per AI player. Ticked every sim frame but internally gated to
// ~1Hz so decision-making cost doesn't scale with the 20Hz sim rate.
export class AIController {
  constructor(ownerId, difficulty = {}) {
    this.ownerId = ownerId;
    this.difficulty = { ...DEFAULT_DIFFICULTY, ...difficulty };
    this.timer = Math.random() * this.difficulty.decisionInterval; // stagger multiple AIs
    this.state = { attacking: false, lastAttackTime: 0, lastAttackSize: 0, waves: 0, buildRingIndex: 0 };
  }

  update(ctx, dt) {
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = this.difficulty.decisionInterval;

    const player = ctx.players[this.ownerId];
    if (!player) return;
    if (!ctx.store.buildingsOf(this.ownerId).size) return; // defeated

    if (this.difficulty.incomeMultiplier > 1) {
      player.resources.materials += 2 * (this.difficulty.incomeMultiplier - 1);
    }

    runEconomyAndBuildOrder(ctx, this.ownerId, this.state, this.difficulty);
    runArmyTactics(ctx, this.ownerId, this.state, this.difficulty);
    runHeroSpells(ctx, this.ownerId);
  }
}
