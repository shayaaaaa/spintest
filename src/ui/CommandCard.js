import { enqueueTrain, trainCost, enqueueResearch, canAfford, currentSupply, cancelJob, cancelConstruction, hasHero } from '../systems/ProductionSystem.js';
import { startPlacement } from '../input/BuildPlacementController.js';
import { orderStop, orderHold } from '../input/orders.js';
import { castAbility, learnAbility } from '../systems/AbilitySystem.js';

const SLOTS = 12; // four across, three down
const REASONS = { supply: 'Your army is at its limit.', tech: 'Research required.', prereq: 'Research required.', oneHeroOfType: 'Only one hero of each kind.', cooldown: 'That spell is not ready yet.', noPoints: 'No skill points to spend.' };

// The twelve-button order grid. The buttons themselves never go away: only
// what each one stands for changes. (Rebuilding them on every refresh lost any
// tap that happened to straddle one.)
export class CommandCard {
  constructor(game, view, ui) {
    this.game = game; this.view = view; this.ui = ui;
    this.menu = null; // 'build' | 'learn' | null
    this.el = document.getElementById('commandCard');
    this.el.innerHTML = '';
    this.slots = Array.from({ length: SLOTS }, (_, i) => this._makeButton(i));
    this.actions = new Array(SLOTS).fill(null);
  }

  _makeButton(i) {
    const b = document.createElement('button');
    b.className = 'cmd empty';
    b.innerHTML = '<img alt="" draggable="false"><i class="cool"></i><span class="cost"></span><span class="num"></span>';
    const [img, cool, cost, num] = b.children;
    const slot = { b, img, cool, cost, num, shown: {} };
    b.addEventListener('pointerdown', () => { slot.pressed = this.actions[i]?.id; this._explain(i); });
    b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') this._explain(i); });
    for (const type of ['pointerleave', 'pointercancel']) b.addEventListener(type, () => this.ui.tooltip.hide());
    b.addEventListener('click', () => {
      this.ui.tooltip.hide();
      const a = this.actions[i];
      if (a && a.id === (slot.pressed ?? a.id)) this._run(a);
      slot.pressed = undefined;
    });
    this.el.appendChild(b);
    return slot;
  }

  place({ x, y, b, gap }) {
    Object.assign(this.el.style, { left: `${x}px`, top: `${y}px`, gap: `${gap}px`, gridTemplateColumns: `repeat(4, ${b}px)`, gridAutoRows: `${b}px` });
  }

  _run(a) {
    if (a.locked) return this.ui.message(a.locked);
    const r = a.run();
    if (r && r.ok === false) this._refuse(r, a);
    this.refresh();
  }
  _refuse(r, a) {
    if (r.reason !== 'cost') return this.ui.message(REASONS[r.reason] || 'You can’t do that right now.');
    const have = this.game.players[this.game.localPlayerId].resources;
    this.ui.message((a.cost?.materials || 0) > (have.materials || 0) ? 'Not enough gold.' : 'Not enough lumber.');
  }
  _explain(i) {
    const a = this.actions[i];
    if (a) this.ui.tooltip.command(a); else this.ui.tooltip.hide();
  }

  // Called several times a second; only touches what is different.
  refresh() {
    const next = this._layout();
    for (let i = 0; i < SLOTS; i++) {
      const a = this.actions[i] = next[i] || null, s = this.slots[i], was = s.shown;
      const now = {
        id: a?.id || '', url: a?.icon?.url || '', hue: a?.icon?.hue || 0, dim: !!a?.locked, poor: !!a?.poor, active: !!a?.active,
        cost: a?.cost ? costText(a.cost) : '', num: a?.num ? String(a.num) : '', cool: a?.cool ? Math.ceil(a.cool * 60) / 60 : 0,
      };
      if (now.id !== was.id || now.dim !== was.dim || now.poor !== was.poor || now.active !== was.active) {
        s.b.className = `cmd${a ? '' : ' empty'}${now.dim ? ' dim' : ''}${now.poor ? ' poor' : ''}${now.active ? ' active' : ''}`;
        s.b.setAttribute('aria-label', a?.name || '');
        s.b.dataset.cmd = now.id;
      }
      if (now.url !== was.url) { if (now.url) s.img.src = now.url; else s.img.removeAttribute('src'); }
      if (now.hue !== was.hue) s.img.style.filter = now.hue ? `hue-rotate(${now.hue}deg)` : '';
      if (now.cost !== was.cost) s.cost.innerHTML = now.cost;
      if (now.num !== was.num) s.num.textContent = now.num;
      if (now.cool !== was.cool) s.cool.style.background = now.cool ? `conic-gradient(transparent ${360 * (1 - now.cool)}deg, rgba(0,0,0,.72) 0)` : '';
      s.shown = now;
    }
  }

  // ---- what goes where ----
  _layout() {
    const { game, view } = this, out = [];
    if (view.buildGhost) {
      out[8] = this._cmd('confirmBuild', 'build', 'Build Here', 'Raise the building on this spot. Drag to move it, or tap it to confirm.', () => view.onConfirmPlacement());
      out[11] = this._cancel(() => view.onCancelPlacement());
      return out;
    }
    if (view.targeting) { out[11] = this._cancel(() => { view.targeting = null; }); return out; }

    const mine = view.selection.entities(game.store).filter((e) => e.ownerId === game.localPlayerId && e.hp > 0);
    const building = mine.find((e) => e.kind === 'building');
    if (building) return this._buildingCard(building);
    const units = mine.filter((e) => e.kind === 'unit');
    if (!units.length) { this.menu = null; return out; }
    if (this.menu === 'build' && units.some((u) => u.canBuild)) return this._buildMenu();
    const hero = units.find((u) => u.isHero);
    if (this.menu === 'learn' && hero?.abilityPoints > 0) return this._learnMenu(hero);
    this.menu = null;
    return this._unitCard(units, hero);
  }

  _cmd(id, icon, name, desc, run, more = {}) { return { id, icon: this.ui.icons.get(icon, this._race().id), name, desc, run, ...more }; }
  _cancel(run) { return this._cmd('cancel', 'cancel', 'Cancel', '', run); }
  _race() { return this.game.players[this.game.localPlayerId].race; }
  _aim(targeting) { return () => { this.view.targeting = targeting; this.ui.message(targeting.hint, true); }; }

  _unitCard(units, hero) {
    const out = [], fighters = units.filter((u) => u.dmgMax > 0 && u.speed > 0), movers = units.filter((u) => u.speed > 0);
    if (movers.length) {
      out[0] = this._cmd('move', 'move', 'Move', 'Go somewhere without stopping to fight.', this._aim({ kind: 'move', hint: 'Choose where to move.' }));
      out[1] = this._cmd('stop', 'stop', 'Stop', 'Drop what they are doing.', () => orderStop(this.game, units));
    }
    if (fighters.length) {
      out[2] = this._cmd('hold', 'hold', 'Hold Position', 'Stand firm: fight whatever comes in reach, but never give chase.', () => orderHold(this.game, fighters), { active: fighters.every((u) => u.stance === 'holdPosition') });
      out[3] = this._cmd('attack', 'attack', 'Attack', 'Choose an enemy to attack, or a place to fight your way to.', this._aim({ kind: 'attack', hint: 'Choose a target to attack.' }));
    }
    if (units.some((u) => u.canBuild)) out[8] = this._cmd('build', 'build', 'Build', 'Choose a building to raise.', () => { this.menu = 'build'; });
    if (units.some((u) => u.canBuild)) out[10] = this._cmd('repair', 'repair', 'Repair', 'Choose a damaged or unfinished building of yours to work on.', this._aim({ kind: 'repair', hint: 'Choose a building to work on.' }));
    if (units.some((u) => u.canGather)) out[9] = this._cmd('gather', 'mine', 'Gather', 'Choose a gold mine or a tree to work.', this._aim({ kind: 'gather', hint: 'Choose a gold mine or a tree.' }));
    if (hero) {
      hero.abilities.filter((a) => a.level > 0).forEach((entry, i) => { out[8 + i] = this._spell(hero, entry); });
      if (hero.abilityPoints > 0 && hero.abilities.some((a) => a.level < this.game.abilities[a.id].maxLevel)) {
        out[7] = this._cmd('learn', 'learn', 'Hero Abilities', 'Spend a skill point on a new or stronger ability.', () => { this.menu = 'learn'; }, { num: hero.abilityPoints });
      }
    }
    return out;
  }

  _spell(hero, entry) {
    const def = this.game.abilities[entry.id], hint = def.targeting === 'point' ? 'Choose where to cast it.' : def.effect === 'stun' ? 'Choose an enemy.' : 'Choose a friendly unit.';
    return this._cmd(entry.id, entry.id, `${def.name} — Level ${entry.level}`, def.description, () => {
      if (entry.cooldownLeft > 0) return { ok: false, reason: 'cooldown' };
      if (!canAfford(this.game.players[hero.ownerId], def.cost)) return { ok: false, reason: 'cost' };
      if (def.targeting === 'self') return castAbility(this.game, hero, entry.id, { id: hero.id, x: hero.x, y: hero.y });
      return this._aim({ kind: 'ability', heroId: hero.id, abilityId: entry.id, unit: def.targeting === 'unit', foe: def.effect === 'stun', hint })();
    }, { cost: def.cost, poor: !canAfford(this.game.players[hero.ownerId], def.cost), cool: entry.cooldownLeft > 0 ? entry.cooldownLeft / def.cooldown : 0, num: entry.level });
  }

  _learnMenu(hero) {
    const out = [];
    hero.abilities.forEach((entry, i) => {
      const def = this.game.abilities[entry.id];
      if (entry.level >= def.maxLevel) return;
      out[i] = this._cmd(`learn-${entry.id}`, entry.id, `Learn ${def.name} — Level ${entry.level + 1}`, def.description, () => { this.menu = null; return learnAbility(this.game, hero, entry.id); });
    });
    out[11] = this._cancel(() => { this.menu = null; });
    return out;
  }

  _buildMenu() {
    const out = [], race = this._race(), player = this.game.players[this.game.localPlayerId];
    const halls = [...this.game.store.buildingsOf(this.game.localPlayerId)].some((b) => b.isTownHall && b.hp > 0);
    Object.values(race.buildings).filter((d) => !d.isTownHall || !halls).forEach((def, i) => {
      out[i] = this._cmd(def.id, def.id, def.name, def.desc, () => {
        if (!canAfford(player, def.cost)) return { ok: false, reason: 'cost' };
        this.menu = null;
        startPlacement(this.game, this.view, this.game.localPlayerId, def.id);
        this.ui.message('Drag it into place, then tap it to build.', true);
      }, { cost: def.cost, poor: !canAfford(player, def.cost), locked: def.requiresTech && !player.researchedTech.has(def.requiresTech) ? REASONS.tech : '' });
    });
    out[11] = this._cancel(() => { this.menu = null; });
    return out;
  }

  _buildingCard(b) {
    const out = [], { game } = this, player = game.players[b.ownerId], race = player.race;
    if (b.underConstruction) { out[11] = this._cmd('cancel', 'cancel', 'Cancel Construction', 'Pull it down for most of its price back.', () => cancelConstruction(game, b)); return out; }
    let i = 0;
    for (const id of b.trains || []) {
      const def = race.units[id] || race.heroes?.[id];
      if (!def) continue;
      const { used, cap } = currentSupply(game, b.ownerId), taken = race.heroes?.[id] && hasHero(game, b.ownerId, id);
      const cost = trainCost(game, b.ownerId, def);
      out[i++] = this._cmd(id, id, `Train ${def.name}`, cost === def.cost ? def.desc : 'Nobody is left to work here, so the first one comes free.', () => enqueueTrain(game, b, id), {
        cost, food: def.supplyCost ?? 1, poor: !canAfford(player, cost) || used + (def.supplyCost ?? 1) > cap,
        locked: taken ? REASONS.oneHeroOfType : def.requiresTech && !player.researchedTech.has(def.requiresTech) ? REASONS.tech : '',
      });
    }
    const tree = game.techtreesById[race.techtreeId];
    for (const id of b.researches || []) {
      const def = tree?.[id];
      if (!def || player.researchedTech.has(id) || b.queue.some((j) => j.id === id)) continue;
      out[i++] = this._cmd(id, id, def.name, def.description || '', () => enqueueResearch(game, b, id), { cost: def.cost, poor: !canAfford(player, def.cost), locked: def.requires.every((r) => player.researchedTech.has(r)) ? '' : REASONS.prereq });
    }
    if (b.trains?.length) out[8] = this._cmd('rally', 'rally', 'Set Rally Point', 'Choose where new units gather. Workers sent to a mine or tree start on it at once.', this._aim({ kind: 'rally', buildingId: b.id, hint: 'Choose a rally point.' }));
    if (b.queue.length) out[11] = this._cmd('cancel', 'cancel', 'Cancel', 'Cancel the last thing queued and get its price back.', () => cancelJob(game, b, b.queue.length - 1));
    return out;
  }
}

function costText(cost) {
  return [['materials', 'g'], ['lumber', 'l']].filter(([k]) => cost[k]).map(([k, cls]) => `<b class="${cls}">${cost[k]}</b>`).join('');
}
