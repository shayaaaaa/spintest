import { cancelJob } from '../systems/ProductionSystem.js';
import { hasWorker } from '../systems/BuildSystem.js';

const MAX_SHOWN = 12;
const esc = (s) => String(s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
const pic = (i, cls = '') => `<img class="${cls}" alt="" draggable="false" src="${i.url}"${i.hue ? ` style="filter:hue-rotate(${i.hue}deg)"` : ''}>`;

// The middle of the console: what is selected and how it is doing. Also
// decides whose face looks out of the portrait.
export class InfoPanel {
  constructor(game, view, ui) {
    this.game = game; this.view = view; this.ui = ui;
    this.el = document.getElementById('infoPanel');
    this.hp = document.getElementById('portraitHp');
    this.cover = document.getElementById('portraitCover');
    this.html = null;
    // The contents are replaced while a finger may be down on them, so presses
    // are read off the panel, which stays put.
    this.el.onpointerdown = (e) => { this.el.setPointerCapture?.(e.pointerId); this.down = this._under(e); };
    this.el.onpointerup = (e) => { const hit = this._under(e); if (hit && hit === this.down) this._press(hit); this.down = null; };
  }
  _under(e) { return document.elementFromPoint(e.clientX, e.clientY)?.closest?.('#infoPanel [data-act]')?.dataset.act; }

  _press(act) {
    const [kind, id] = act.split(':');
    if (kind === 'pick') this.view.selection.set([+id]);
    if (kind === 'job') { const b = this.game.store.get(+id.split('.')[0]); if (b) cancelJob(this.game, b, +id.split('.')[1]); }
    this.ui.refresh();
  }

  refresh() {
    const { game, view } = this, sel = view.selection.entities(game.store).filter((e) => e.hp === undefined || e.hp > 0);
    const lead = sel.find((e) => e.isHero) || sel[0] || null;
    view.portraitOf = lead;
    this.cover.classList.toggle('hidden', !!lead);
    const hp = !lead ? '' : lead.hp === undefined ? '' : `${Math.ceil(lead.hp)} / ${lead.maxHp}`;
    if (this.hpText !== hp) { this.hp.textContent = this.hpText = hp; }
    const f = lead?.maxHp ? lead.hp / lead.maxHp : 1;
    this.hp.style.color = f > 0.6 ? '#3cf03c' : f > 0.3 ? '#ffd83a' : '#ff4a32';
    const html = !lead ? this._nothing() : sel.length > 1 ? this._group(sel) : lead.kind === 'building' ? this._building(lead) : lead.kind === 'resourceNode' ? this._node(lead) : this._unit(lead);
    if (html !== this.html) this.el.innerHTML = this.html = html;
  }

  _nothing() { return ''; }

  _group(sel) {
    const cells = sel.slice(0, MAX_SHOWN).map((e) => {
      const f = Math.max(0, e.hp / e.maxHp);
      return `<button class="cell" data-act="pick:${e.id}">${pic(this.ui.icons.of(this.game, e))}<i><b style="width:${Math.round(f * 100)}%;background:${f > 0.6 ? '#2fc52f' : f > 0.3 ? '#e8c020' : '#e03020'}"></b></i></button>`;
    }).join('');
    return `<div class="group">${cells}${sel.length > MAX_SHOWN ? `<span class="more">+${sel.length - MAX_SHOWN}</span>` : ''}</div>`;
  }

  _unit(u) {
    const theirs = u.ownerId !== this.game.localPlayerId, race = this.game.players[u.ownerId].raceId;
    const rows = [];
    if (u.dmgMax > 0) rows.push(`<div class="stat">${pic(this.ui.icons.get('attack', race))}<span><em>Damage:</em> ${u.dmgMin} - ${u.dmgMax}${u.attackSpeedMultiplier < 1 ? ' <u>+speed</u>' : ''}</span></div>`);
    rows.push(`<div class="stat">${pic(this.ui.icons.get('hold'))}<span><em>Armor:</em> ${u.armor}</span></div>`);
    if (u.canGather) rows.push(`<div class="stat">${pic(this.ui.icons.get(u.cargoAmount && u.cargoType === 'lumber' ? 'lumber' : 'gold'))}<span><em>Carrying:</em> ${u.cargoAmount || 'nothing'}</span></div>`);
    if (u.isSummon) rows.push(`<div class="stat"><span><em>Fades in:</em> ${Math.max(0, Math.ceil(u.expiresAt - this.game.time))}s</span></div>`);
    const xp = u.isHero ? `<div class="bar xp"><b style="width:${Math.min(100, u.xp / u.xpToNext * 100).toFixed(0)}%"></b><span>Level ${u.level}</span></div>` : '';
    return `<h3 class="${theirs ? 'foe' : ''}">${esc(u.name)}</h3>${xp}<div class="stats">${rows.join('')}</div>`;
  }

  _building(b) {
    const theirs = b.ownerId !== this.game.localPlayerId, head = `<h3 class="${theirs ? 'foe' : ''}">${esc(b.name)}</h3>`;
    if (b.underConstruction) return `${head}${theirs ? '' : bar(b.constructionProgress, hasWorker(this.game, b) ? 'Under Construction' : 'Waiting for a Worker')}`;
    if (theirs || !b.queue.length) return `${head}<div class="stats"><div class="stat">${pic(this.ui.icons.get('hold'))}<span><em>Armor:</em> ${b.armor}</span></div></div>`;
    const race = this.game.players[b.ownerId].race, job = b.queue[0], def = race.units[job.id] || race.heroes?.[job.id] || this.game.techtreesById[race.techtreeId][job.id];
    const items = b.queue.slice(0, 7).map((j, i) => `<button class="cell${i ? '' : ' first'}" data-act="job:${b.id}.${i}">${pic(this.ui.icons.get(j.id))}</button>`).join('');
    return `${head}${bar(1 - job.timeLeft / job.totalTime, `${job.kind === 'unit' ? 'Training' : 'Researching'} ${esc(def.name)}`)}<div class="queue">${items}</div>`;
  }

  _node(n) {
    const gold = n.resourceType !== 'lumber';
    return `<h3>${gold ? 'Gold Mine' : 'Tree'}</h3><div class="stats"><div class="stat">${pic(this.ui.icons.of(this.game, n))}<span><em>${gold ? 'Gold' : 'Lumber'} left:</em> ${Math.ceil(n.amount)}</span></div></div>`;
  }
}

const bar = (f, label) => `<div class="bar"><b style="width:${Math.round(Math.max(0, Math.min(1, f)) * 100)}%"></b><span>${label}</span></div>`;
