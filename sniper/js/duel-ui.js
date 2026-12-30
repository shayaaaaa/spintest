// PvP screens: finding a friend, picking sides, the shop inside the match, both players' HUD, and the result.
import { MAPS } from './data.js';
import { fmtTime } from './horde.js';
import { SHOP, TRICKS, FLAG, PVP_VERSION, duelPrice, duelUnit, duelUnits } from './duel.js';
import { Link, canLink } from './net.js';
import { makeBot, botLink } from './bot.js';
import { matches, forgetAll, brain } from './bot-brain.js';
import { Gym } from './gym.js';
import { drawLedger, lately, report } from './ledger.js';
import { save, persist } from './save.js';
import { zicon, AICON, BRAIN, UNIT_NAME, num } from './icons.js';

const $ = id => document.getElementById(id);
const OTHER = { sniper: 'horde', horde: 'sniper' }, SIDE = { sniper: 'Sniper', horde: 'Zombies' };
const SCOPE = '<svg viewBox="0 0 24 24" fill="none" stroke="#f0b13a" stroke-width="1.7"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v6M12 16v6M2 12h6M16 12h6"/></svg>';
const WHY = {
  wifi: ['No Wi-Fi', 'Both phones must be on the same Wi-Fi, or one on the other\'s hotspot. Turn it on and try again.'],
  blocked: ['Could not connect', 'Put both phones on the same Wi-Fi and try again. Some public Wi-Fi keeps phones apart: then let one join the other\'s hotspot.'],
  left: ['Your friend left', 'The match is over.'],
  lost: ['Connection lost', 'The other phone could not be reached any more.'],
  version: ['Different versions', 'The two phones have different versions of the game. Open it once online on both, close it fully, and open it again.'],
  camera: ['No camera', 'This needs the camera to read your friend\'s code. Allow the camera for this page and try again.'],
  old: ['Not supported', 'This browser cannot connect to another phone.'],
};
const QUIET = 3.5, GONE = 30, GONE_PAUSED = 120;   // seconds without a word: freeze the match, then give up

export const DuelUI = {
  bindDuel() {
    $('pvpBack').addEventListener('click', () => { this.audio.ui(); if (this.pvpAt === 'start') this.show('menu'); else if (this.pvpAt === 'ledger') this.pvpStep('lobby'); else { this.pvpLeave(); this.pvpStep('start'); } });
    $('pvpBody').addEventListener('click', e => { const b = e.target.closest('[data-pvp]'); if (b && !b.disabled) { this.audio.ui(); this.pvpDo(b.dataset.pvp, b.dataset.v); } });
    for (const id of ['btnShop', 'hShop']) $(id).addEventListener('pointerdown', e => { e.preventDefault(); this.shopOpen($('shopBox').hidden); });
    $('shopClose').addEventListener('pointerdown', e => { e.preventDefault(); this.shopOpen(false); });
    $('shopBox').addEventListener('pointerdown', e => { if (e.target.id === 'shopBox') this.shopOpen(false); });
    $('shopItems').addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-buy]');
      if (!b) return;
      e.preventDefault();
      if (this.g.duelBuy(b.dataset.buy)) { b.classList.remove('got'); void b.offsetWidth; b.classList.add('got'); } else this.g.snd?.deny();
    });
    $('waitLeave').addEventListener('click', () => { this.audio.ui(); this.pvpQuit(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.net?.link.wake(); });
  },

  // ---------------------------------------------------------- finding each other
  pvpDo(what, v) {
    const N = this.net;
    if (what === 'create') {
      if (!canLink()) { this.pvpFail('old'); return; }
      const link = this.pvpLink(true), net = this.net;
      net.seat = 'sniper';
      this.pvpStep('busy'); $('busyText').textContent = 'Allow the camera: it reads your friend\'s code.';
      // The camera is needed for step 2 anyway; see camOn for why it goes on first. Without it, the friend's address has to do.
      this.camOn().catch(() => {}).then(() => this.net === net && link.offerCode()).then(t => { if (t && this.net === net) { net.code = t; this.pvpStep('show'); } })
        .catch(e => { if (this.net === net) this.pvpFail(e.message === 'wifi' ? 'wifi' : 'blocked'); });
    } else if (what === 'join') {
      if (!canLink()) this.pvpFail('old'); else { this.pvpLink(false); this.pvpStep('scan'); }
    } else if (what === 'scan') this.pvpStep('scan');
    else if (what === 'start') { this.pvpLeave(); this.pvpStep('start'); }
    else if (what === 'swap') { if (N.host) { N.seat = OTHER[N.seat]; this.pvpRoom(); } else N.link.send({ swap: 1 }); }
    else if (what === 'map') { N.map = +v; if (this.g.state === 'menu') this.g.loadMap(N.map); this.pvpRoom(); }
    else if (what === 'go') this.pvpGo();
    else if (what === 'bot') { this.pvpLeave(); this.net = { host: true, bot: true, met: true, seat: 'sniper', map: this.g.mapIndex, again: {}, times: {}, link: botLink(this.g) }; this.pvpStep('lobby'); }
    else if (what === 'ledger') this.pvpStep('ledger');
    else if (what === 'report') this.copyReport();
    else if (what === 'forget') {
      if (!this.forgetT || Date.now() - this.forgetT > 3000) { this.forgetT = Date.now(); $('forget').textContent = 'Tap again to erase it'; setTimeout(() => { if ($('forget')) $('forget').textContent = 'Erase its memory'; }, 3000); return; }
      this.forgetT = 0; this.gym?.stop(); forgetAll(); this.pvpStep('ledger');
    }
  },
  pvpLink(host) {
    this.pvpLeave();
    const net = this.net = { host, seat: null, map: 0, met: false, again: {}, times: {} };
    const mine = fn => (...a) => { if (this.net === net) fn(...a); };
    net.link = new Link({
      open: mine(() => { this.camOff(); net.link.send({ hi: PVP_VERSION }); }),
      message: mine(m => this.pvpHear(m)),
      close: mine(why => this.pvpLost(why)),
    });
    return net.link;
  },
  pvpHear(m) {
    const N = this.net, g = this.g, room = m.room || m.go;
    if (room && (!OTHER[room.seat] || !MAPS[room.map])) return;
    if (m instanceof ArrayBuffer) g.duelPicture(m);
    else if (m.hi) {
      if (m.hi !== PVP_VERSION) { this.pvpFail('version'); return; }
      N.met = true;
      this.audio.chime();
      if (N.host) this.pvpRoom(); else this.pvpStep('busy');
    } else if (!N.met) return;
    else if (m.room) { N.seat = OTHER[m.room.seat]; N.map = m.room.map; if (g.state === 'menu') g.loadMap(N.map); if (this.pvpAt !== 'lobby' || this.screen === 'pvp') this.pvpStep('lobby'); }
    else if (m.swap) { if (N.host && this.screen === 'pvp') { N.seat = OTHER[N.seat]; this.pvpRoom(); } }
    else if (m.go) { N.seat = OTHER[m.go.seat]; N.map = m.go.map; this.pvpBegin(); }
    else if (m.hold !== undefined) { N.held = !!m.hold; this.duelFreeze(); }
    else if (m.again) { if (!N.again.them) this.audio.chime(); N.again.them = true; this.pvpAgain(); }
    else if (m.bye) this.pvpLost('left');
    else g.duelHear(m);
  },
  pvpRoom() { const N = this.net; N.link.send({ room: { seat: N.seat, map: N.map } }); this.pvpStep('lobby'); },
  pvpGo() { const N = this.net; N.link.send({ go: { seat: N.seat, map: N.map } }); this.pvpBegin(); },
  pvpBegin() { const N = this.net, side = OTHER[N.seat]; N.again = {}; if (N.bot) { N.link = botLink(this.g, side); this.gym?.stop(); this.trained = 0; } N.held = N.paused = N.frozen = false; this.pvpAt = 'match'; this.g.startDuel({ role: N.seat, map: N.map, link: N.link, bot: N.bot ? makeBot(side) : null }); },
  // hang up, telling the friend
  pvpLeave() {
    const N = this.net;
    this.net = null; this.gym = null; this.camOff();
    if (!N) return;
    if (N.link.ready) { N.link.send({ bye: 1 }); setTimeout(() => N.link.close(), 250); } else N.link.close();
  },
  pvpFail(why) { this.pvpLeave(); this.pvpWhy = why; this.pvpStep('fail'); },
  pvpLost(why) {
    const g = this.g, held = g.duel ? Math.max(0, g.duel.t) : 0;
    if (g.duel && (g.state === 'over' || g.ending)) {   // the match had already been decided
      this.net.link.close(); this.net.gone = true; this.pvpAgain();
      return;
    }
    const playing = !!g.duel;
    this.net.link.close(); this.net = null; this.camOff();
    if (playing) g.quitToMenu();
    this.pvpWhy = why; this.pvpHeld = playing && held > 1 ? held : 0;
    this.show('pvp'); this.pvpStep('fail');
  },
  pvpQuit() { this.pvpLeave(); this.g.quitToMenu(); this.show('menu'); },

  // ---------------------------------------------------------- lobby screens
  pvpStep(step) {
    this.pvpAt = step;
    const N = this.net, body = $('pvpBody');
    clearInterval(this.scanT);
    $('pvp').scrollTop = 0;
    $('pvpTitle').textContent = step === 'ledger' ? 'Bot ledger' : 'PvP';
    const box = html => { body.innerHTML = `<div class="panel pbox">${html}</div>`; };
    if (step === 'start') {
      const P = save.pvp;
      body.innerHTML = `<div class="ptwo"><button class="panel pbig" data-pvp="create"><b>Create a game</b><span>This phone shows a code for your friend to scan</span></button>
        <button class="panel pbig" data-pvp="join"><b>Join a game</b><span>Scan the code on your friend's phone</span></button>
        <button class="panel pbig pbot" data-pvp="bot"><b>Practice with the bot</b><span>No friend needed. It learns from every match and plays better the next time</span></button></div>
        <p class="pnote">Your phones connect <b>directly</b>: no internet and no server. Both must be on the same Wi-Fi, or one on the other's hotspot.</p>
        <p class="pnote">One is the <b>sniper</b>, one sends the <b>zombies</b>. Both start from zero and upgrade during the match. How long can the wall hold?${P.held ? ` Your best hold: <b>${fmtTime(P.held)}</b>.` : ''}${P.broke ? ` Your fastest break: <b>${fmtTime(P.broke)}</b>.` : ''}</p>`;
    } else if (step === 'busy') box(`<p class="pwait" id="busyText">Connecting…</p>`);
    else if (step === 'show') {
      body.innerHTML = `<div class="panel pqr"><canvas id="qr"></canvas><div>${N.host ? `<div class="lbl">Step 1 of 2</div><p>Your friend taps <b>PvP</b>, <b>Join a game</b>, and scans this.</p><p>Then a code shows up on their phone:</p><button class="btn primary" data-pvp="scan">Scan their code</button>`
        : '<div class="lbl">Step 2 of 2</div><p>Now let your friend scan this. The game connects by itself.</p><p class="pwait">Waiting for your friend…</p>'}</div></div>`;
      import('./lib/qr.js').then(q => { if ($('qr')) q.drawQR($('qr'), N.code); });
    } else if (step === 'scan') {
      body.innerHTML = `<div class="panel pqr"><video id="cam" playsinline muted autoplay></video><div><div class="lbl">Step ${N.host ? '2 of 2' : '1 of 2'}</div><p id="scanText">Point the camera at the code on your friend's phone.</p></div></div>`;
      this.scanStart();
    } else if (step === 'lobby') {
      const side = s => `<div class="panel pside ${N.seat === s ? 'me' : ''}">${s === 'sniper' ? SCOPE : zicon('walker')}<b>${SIDE[s]}</b><span>${N.seat === s ? 'You' : N.bot ? 'The bot' : 'Your friend'}</span></div>`;
      body.innerHTML = `<div class="psides">${side('sniper')}<button class="btn" data-pvp="swap" aria-label="Swap sides">⇄ Swap</button>${side('horde')}</div>
        <div class="tabs pmaps">${MAPS.map((m, i) => `<button class="tab ${i === N.map ? 'on' : ''}" data-pvp="map" data-v="${i}" ${N.host ? '' : 'disabled'}>${m.name}</button>`).join('')}</div>
        ${N.bot ? this.botNote(OTHER[N.seat]) : ''}
        ${N.host ? '<button class="btn primary pgo" data-pvp="go">Start match</button>' : '<p class="pwait">Your friend starts the match…</p>'}`;
    } else if (step === 'ledger') { drawLedger(body); this.trainNote(); }
    else if (step === 'fail') {
      const [h, t] = WHY[this.pvpWhy] || WHY.lost;
      box(`<h2>${h}</h2><p>${this.pvpHeld ? `The wall had held for ${fmtTime(this.pvpHeld)}.` : t}</p><button class="btn primary" data-pvp="start">${this.pvpHeld ? 'OK' : 'Try again'}</button>`);
      this.pvpHeld = 0;
    }
  },

  // Asks for the camera once and keeps it on until the phones are linked: Safari only uses a phone's own address on the
  // Wi-Fi or hotspot for a page that may use the camera.
  async camOn() {
    if (this.cam?.getTracks().some(t => t.readyState === 'live')) return;
    const N = this.net, cam = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (this.net !== N) { cam.getTracks().forEach(t => t.stop()); return; }   // gave up meanwhile
    this.cam = cam;
  },
  async scanStart() {
    const N = this.net, still = () => this.net === N && this.pvpAt === 'scan' && $('cam');
    let q;
    try {
      q = await import('./lib/qr.js');
      await this.camOn();
      if (!still()) return;
    } catch (e) { if (still()) this.pvpFail('camera'); return; }
    const v = $('cam'), cv = document.createElement('canvas'), x = cv.getContext('2d', { willReadFrequently: true });
    v.srcObject = this.cam; v.play().catch(() => {});
    let busy = false;
    this.scanT = setInterval(async () => {
      if (busy || !v.videoWidth) return;
      if (!still()) return;
      const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
      cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
      x.drawImage(v, 0, 0, cv.width, cv.height);
      const text = q.readQR(x.getImageData(0, 0, cv.width, cv.height));
      if (!text) return;
      busy = true;
      try {
        if (N.host) { if (await N.link.accept(text)) { this.pvpStep('busy'); return; } }
        else { const code = await N.link.answerCode(text); if (code) { N.code = code; if (still()) this.pvpStep('show'); return; } }
        if ($('scanText')) $('scanText').textContent = N.host ? 'That is not the code from step 2. Scan the one on your friend\'s phone.' : 'That is not a game code. Your friend taps Create a game first.';
      } catch (e) { if (this.net === N) this.pvpFail(e.message === 'wifi' ? 'wifi' : 'blocked'); return; }
      busy = false;
    }, 130);
  },
  camOff() { clearInterval(this.scanT); if (this.cam) { this.cam.getTracks().forEach(t => t.stop()); this.cam = null; } },

  // ---------------------------------------------------------- pausing, for both at once
  duelHold(on) {
    const N = this.net;
    if (!N || this.g.state === 'over') return;
    N.paused = on; N.link.send({ hold: on ? 1 : 0 });
    this.duelFreeze();
  },
  duelFreeze() {
    const g = this.g, N = this.net;
    if (!g.duel || g.state === 'over' || g.state === 'menu') return;
    const quiet = !!N.silent, stop = N.paused || N.held || quiet;
    g.state = stop ? 'paused' : 'playing';
    if (g.snd.held !== stop) { g.snd.hold(stop); if (!N.paused) this.audio.turn(!stop); }
    if (N.paused) { if (this.screen !== 'pause') { this.syncSettings(); this.show('pause'); } }
    else if (this.screen === 'pause') this.show(null);
    const other = stop && !N.paused;
    $('duelWait').hidden = !other;
    if (other) { this.resetInput(); $('waitText').textContent = quiet && !N.held ? 'Connection lost. Waiting for your friend…' : 'Your friend paused the match'; }
  },
  // every frame, in a match: is the other phone still there?
  duelPulse() {
    const N = this.net, g = this.g;
    if (!N || !g.duel || N.gone) return;
    const q = N.link.quiet, silent = q > QUIET;
    if (q > (N.held ? GONE_PAUSED : GONE)) { this.pvpLost('lost'); return; }
    if (silent !== !!N.silent) { N.silent = silent; this.duelFreeze(); }
  },

  // ---------------------------------------------------------- in the match
  duelStart() { document.body.classList.add('duel'); this.shopOpen(false); $('duelWait').hidden = true; this.show(null); },
  duelStop() { document.body.classList.remove('duel'); this.shopOpen(false); $('duelWait').hidden = true; },
  shopOpen(on) {
    const D = this.g.duel;
    on = on && !!D && this.g.state === 'playing' && !this.g.ending;
    $('shopBox').hidden = !on;
    if (D) D.shopping = on;
    this.resetInput();
    if (!on) return;
    this.audio.ui();
    if (this.g.scoped) this.g.toggleScope(false);
    $('shopName').textContent = D.role === 'sniper' ? 'Armory' : 'Hive';
    $('shopItems').innerHTML = SHOP[D.role].map(i => `<button class="sitem" data-buy="${i.key}"><b>${i.name}</b><span></span><em></em></button>`).join('');
    this.shopSeen = {};
    this.frameShop();
  },
  frameShop() {
    const D = this.g.duel, lv = D.lv[D.role], purse = Math.floor(this.g.duelWallet()), money = n => D.role === 'sniper' ? '$' + num(n) : num(n), seen = this.shopSeen;
    if (this.g.ending) { this.shopOpen(false); return; }
    if (seen.purse !== purse) { seen.purse = purse; $('shopPurse').innerHTML = D.role === 'sniper' ? money(purse) : BRAIN + money(purse); }
    for (const b of $('shopItems').children) {
      const it = SHOP[D.role].find(i => i.key === b.dataset.buy), L = lv[it.key], cost = duelPrice(D.role, it.key, lv), can = cost !== null && purse >= cost, k = L + ':' + can;
      if (seen[it.key] === k) continue;
      seen[it.key] = k;
      b.classList.toggle('can', can);
      b.children[0].innerHTML = it.name + (L && it.now !== undefined && !['repair', 'flare', 'strike'].includes(it.key) ? ` <i>${L}</i>` : '');
      b.children[1].textContent = cost === null ? 'All yours' : it.now(L);
      b.children[2].textContent = cost === null ? 'MAX' : money(cost);
    }
  },
  // a dot on the shop button when an upgrade is affordable
  shopDot(id) {
    const g = this.g, D = g.duel, purse = g.duelWallet(), c = this.cache;
    const on = SHOP[D.role].some(i => !['repair', 'flare', 'strike'].includes(i.key) && (duelPrice(D.role, i.key, D.lv[D.role]) ?? 1e9) <= purse);
    if (c.dot !== on) { c.dot = on; $(id).classList.toggle('dot', on); }
    if (!$('shopBox').hidden) this.frameShop();
  },

  frameDuelHorde() {
    const g = this.g, D = g.duel, c = this.cache, set = (id, v) => { if (c[id] !== v) { c[id] = v; $(id).textContent = v; } };
    set('brainNum', num(Math.floor(D.brains)));
    set('brainRate', `+${D.income.toFixed(1).replace('.0', '')}/s`);
    set('hGroup', `×${D.pack}`);
    const wf = Math.max(0, g.wallHp / g.wallMax);
    set('hWallNum', num(Math.ceil(g.wallHp)));
    if (c.hwf !== wf) {
      if (c.hwf !== undefined && wf < c.hwf) { const b = $('hWallBar'); b.classList.add('hit'); clearTimeout(this.hitTO); this.hitTO = setTimeout(() => b.classList.remove('hit'), 120); }
      c.hwf = wf; $('hWallFill').style.transform = `scaleX(${wf})`;
    }
    set('hTimer', fmtTime(Math.max(0, D.t)));
    set('hObj', D.moon ? 'BLOOD MOON · DOUBLE BRAINS' : '');
    if (c.rv !== false) { c.rv = false; $('hRush').hidden = true; $('hTimer').classList.remove('low'); }
    const units = duelUnits(D.lv.horde), ukey = units.join();
    if (c.cards !== ukey) {
      c.cards = ukey; c.cardState = {};
      $('cards').innerHTML = units.map(k => `<button class="zc" data-unit="${k}" aria-label="${UNIT_NAME(k)}">${zicon(k)}<span class="nm">${UNIT_NAME(k)}</span><span class="cost">${BRAIN}${duelUnit(k).cost}</span><i class="cd"></i></button>`).join('');
    }
    for (const b of $('cards').children) {
      const k = b.dataset.unit, U = duelUnit(k), cd = U.cd ? Math.min(1, (D.cardCD[k] || 0) / U.cd) : 0, st = (D.sel === k ? 's' : '') + (D.brains < U.cost ? 'p' : '') + Math.round(cd * 20);
      if (c.cardState[k] === st) continue;
      c.cardState[k] = st;
      b.classList.toggle('sel', D.sel === k); b.classList.toggle('poor', D.brains < U.cost); b.classList.remove('used');
      b.querySelector('.cd').style.height = Math.round(cd * 100) + '%';
    }
    const tricks = TRICKS.filter(a => a.key !== 'roar' || D.lv.horde.roar), akey = 'pvp' + tricks.length;
    if (c.abils !== akey) {
      c.abils = akey; c.abState = {};
      $('abils').innerHTML = tricks.map(a => `<button class="abil" data-ab="${a.key}" aria-label="${a.name}">${AICON[a.key]}<span>${a.name.toUpperCase()}</span><i class="cd"></i></button>`).join('');
    }
    for (const b of $('abils').children) {
      const k = b.dataset.ab, cd = D.wait[k] / TRICKS.find(a => a.key === k).cd, act = k === 'fog' ? g.fogT > 0 : k === 'roar' && g.roarT > 0, st = Math.round(cd * 30) + (act ? 'a' : '');
      if (c.abState[k] === st) continue;
      c.abState[k] = st;
      b.classList.toggle('active', act); b.querySelector('.cd').style.height = Math.round(Math.min(1, cd) * 100) + '%';
    }
    // what the sniper is up to
    if (c.defs !== 'pvp') { c.defs = 'pvp'; $('defs').innerHTML = '<div class="def"><i></i><span>SNIPER</span><b></b></div>'; }
    const f = D.flags, st = f & FLAG.shopping ? 'IN THE ARMORY' : f & FLAG.reloading ? 'RELOADING' : f & FLAG.scoped ? 'AIMING' : 'WATCHING';
    if (c.rival !== st) { c.rival = st; const el = $('defs').firstChild; el.className = 'def ' + (f & (FLAG.shopping | FLAG.reloading) ? 'reloading' : f & FLAG.scoped ? 'aiming' : 'idle'); el.lastChild.textContent = st; }
    this.shopDot('hShop');
  },

  // ---------------------------------------------------------- the end
  duelResult(time) {
    const g = this.g, D = g.duel, N = this.net, mine = D.role === 'sniper', P = save.pvp, T = Math.floor(time);
    if (N?.bot) { this.botResult(T); return; }
    let best = false;
    if (mine && T > P.held) { P.held = T; best = true; } else if (!mine && (!P.broke || T < P.broke)) { P.broke = T; best = true; }
    persist();
    if (N) N.times[mine ? 'me' : 'them'] = T;
    const { me, them } = N ? N.times : {}, both = me !== undefined && them !== undefined;
    let verdict = mine ? 'Swap sides and see if your friend can hold longer.' : `Swap sides and try to hold longer than ${fmtTime(T)}.`;
    if (both) { verdict = `You held ${fmtTime(me)}, your friend held ${fmtTime(them)}. ${me === them ? 'A draw!' : me > them ? 'You win!' : 'Your friend wins!'}`; N.times = {}; }
    g.snd.result(both && me !== them ? me > them : undefined, best);
    $('resultCard').innerHTML = `<h2 class="${both ? (me >= them ? 'win' : 'lose') : 'win'}">${both ? (me === them ? 'DRAW' : me > them ? 'YOU WIN' : 'YOU LOSE') : `HELD FOR ${fmtTime(T)}`}</h2><p class="sub">${verdict}${best ? ` ${mine ? 'Your best hold' : 'Your fastest break'} so far!` : ''}</p>
      <div class="tally"><div><b>${fmtTime(T)}</b><span>TIME</span></div><div><b>${num(D.sent)}</b><span>ZOMBIES SENT</span></div><div><b>${num(g.stats.kills)}</b><span>SHOT</span></div><div><b>${D.crates.sniper} : ${D.crates.horde}</b><span>CRATES</span></div></div>
      <div class="actions"><button class="btn primary" id="againBtn">Rematch, swap sides</button><button class="btn" id="leaveBtn">Leave</button></div>`;
    $('againBtn').addEventListener('click', () => { if (!this.net || this.net.gone) return; this.audio.ui(); this.net.again.me = true; this.net.link.send({ again: 1 }); this.pvpAgain(); });
    $('leaveBtn').addEventListener('click', () => { this.audio.ui(); this.pvpQuit(); });
    this.show('result');
    this.pvpAgain();
  },
  // ---------------------------------------------------------- the practice bot
  botNote(side) {
    const s = lately(side);
    return `<p class="pnote">${s ? `The bot has <b>${s.n} match${s.n > 1 ? 'es' : ''}</b> of practice ${side === 'sniper' ? `as the sniper and holds for about <b>${fmtTime(s.now)}</b>` : `with the zombies and breaks your wall in about <b>${fmtTime(s.now)}</b>`}${s.first ? ` (at first ${fmtTime(s.first)})` : ''}.`
      : `The bot is a <b>beginner</b> ${side === 'sniper' ? 'with the rifle' : 'with the zombies'}. It learns from its own matches, from yours, and by playing against itself.`} <button class="plink" data-pvp="ledger">Open its ledger</button></p><p class="pnote trainNote"></p>`;
  },
  // While the player looks at a result or at the bot's pages, it plays the matches against itself that are still due.
  trainPulse() {
    const N = this.net;
    if (!N?.bot || document.hidden || !(this.screen === 'result' || this.screen === 'pvp') || !brain().due) { this.trainAt = 0; return; }
    if ((this.trainAt = (this.trainAt || 0) + 1) < 45) return;   // let the page settle first
    this.gym ||= new Gym();
    if (this.gym.run(7, N.map)) { this.trained = (this.trained || 0) + 1; if (this.pvpAt === 'ledger' && !brain().due) { const y = $('pvp').scrollTop; drawLedger($('pvpBody')); $('pvp').scrollTop = y; } }
    if (this.trainAt % 15 === 0 || !brain().due) this.trainNote();
  },
  trainNote() {
    const n = brain().due, k = this.trained || 0, t = n ? `The bot is playing against itself: ${n} match${n > 1 ? 'es' : ''} to go…` : k ? `The bot played ${k} match${k > 1 ? 'es' : ''} against itself.` : '';
    for (const el of document.querySelectorAll('.trainNote')) if (el.textContent !== t) el.textContent = t;
  },
  async copyReport() {
    const text = report(), b = $('report');
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const t = document.createElement('textarea'); t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select(); t.setSelectionRange(0, text.length);
      try { ok = document.execCommand('copy'); } catch (e2) { /* not allowed either */ }
      t.remove();
    }
    if (!b) return;
    b.textContent = ok ? 'Copied: paste it to Claude' : 'Could not copy';
    clearTimeout(this.copyTO); this.copyTO = setTimeout(() => { if ($('report')) $('report').textContent = 'Copy report'; }, 3500);
  },
  botResult(T) {
    const g = this.g, D = g.duel, N = this.net, mine = D.role === 'sniper', side = OTHER[D.role], past = matches(side).filter(m => m.end).map(m => m.t).slice(0, -1), best = past.length && (mine ? T > Math.max(...past) : T < Math.min(...past));
    g.snd.result(undefined, best);
    $('resultCard').innerHTML = `<h2 class="win">${mine ? 'HELD FOR' : 'BROKEN IN'} ${fmtTime(T)}</h2><p class="sub">${mine ? 'The bot broke your wall.' : 'You broke the bot\'s wall.'}${best ? ` ${mine ? 'Your longest hold' : 'Your fastest break'} against it so far!` : past.length ? ` Last time: ${fmtTime(past[past.length - 1])}.` : ''}</p>
      <div class="tally"><div><b>${fmtTime(T)}</b><span>TIME</span></div><div><b>${num(D.sent)}</b><span>ZOMBIES SENT</span></div><div><b>${num(g.stats.kills)}</b><span>SHOT</span></div><div><b>${D.crates.sniper} : ${D.crates.horde}</b><span>CRATES</span></div></div>
      <div class="learned"><b>What the bot learned</b><ul>${D.bot.lessons().map(t => `<li>${t}</li>`).join('')}${D.bot.eye.count() > 3 ? `<li>It also studied ${D.bot.eye.count()} of your ${mine ? 'shots' : 'attacks'}.</li>` : ''}</ul><p class="trainNote"></p></div>
      <div class="actions"><button class="btn primary" id="againBtn">Play again</button><button class="btn" id="swapBtn">Swap sides</button><button class="btn" id="bookBtn">Ledger</button><button class="btn" id="leaveBtn">Leave</button></div>`;
    $('bookBtn').addEventListener('click', () => { this.audio.ui(); this.g.quitToMenu(); this.show('pvp'); this.pvpStep('ledger'); });
    this.trained = 0; this.trainNote();
    $('againBtn').addEventListener('click', () => { this.audio.ui(); this.pvpGo(); });
    $('swapBtn').addEventListener('click', () => { this.audio.ui(); N.seat = OTHER[N.seat]; this.pvpGo(); });
    $('leaveBtn').addEventListener('click', () => { this.audio.ui(); this.pvpQuit(); });
    this.show('result');
  },
  pvpAgain() {
    const N = this.net, b = $('againBtn');
    if (N.again.me && N.again.them && !N.gone) { if (N.host) { N.seat = OTHER[N.seat]; this.pvpGo(); } return; }
    if (!b || this.screen !== 'result') return;
    b.disabled = !!(N.gone || N.again.me);
    b.textContent = N.gone ? 'Your friend left' : N.again.me ? 'Waiting for your friend…' : N.again.them ? 'Your friend is ready: rematch!' : 'Rematch, swap sides';
  },
};
