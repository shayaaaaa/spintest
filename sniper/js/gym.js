// Where the practice bot plays against itself: a second copy of the game without a screen, without sound and without a
// player, both sides played by the bot. It runs a few milliseconds at a time while the player looks at a menu.
import { Game } from './game.js';
import { makeBot } from './bot.js';

// stands in for the screen, the sounds and the sparks: takes every call and does nothing
const VOID = new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : VOID, set: () => true, apply: () => VOID, construct: () => VOID });
const LINK = { ready: true, quiet: 0, send() {}, blast() {}, close() {}, wake() {} };

class Pair {
  constructor() { this.a = makeBot('sniper', 'self'); this.b = makeBot('horde', 'self'); this.done = false; }
  get plan() { return this.b.plan; }
  start(g) { this.a.start(g); this.b.start(g); }
  step(dt) { this.a.step(dt); this.b.step(dt); }
  bitten(n, z) { this.b.bitten(n, z); }
  fell(z) { this.b.fell(z); }
  boomed(...a) { this.a.boomed(...a); }
  saw() {} save() {} stop() {}
  finish() { this.a.finish(); this.b.finish(); this.done = true; }
}

export class Gym {
  constructor() { const g = this.g = new Game(null, VOID, VOID); g.fx = g.gun = VOID; this.pair = null; }
  // Goes on for some milliseconds with the match it is in, or starts one. True when a match has just ended.
  run(ms, map) {
    const g = this.g, until = performance.now() + ms;
    if (!this.pair) { this.pair = new Pair(); g.startDuel({ role: 'horde', map, link: LINK, bot: this.pair }); return false; }
    do {
      g.update(1 / 30);
      if (this.pair.done) { this.pair = null; return true; }
      if (g.duel.t > 1500) this.pair = null;   // no end in sight: forget it
    } while (this.pair && performance.now() < until);
    return false;
  }
  stop() { this.pair = null; }
}
