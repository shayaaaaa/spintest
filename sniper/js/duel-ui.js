// PvP screens: finding a friend, picking sides, the shop inside the match, both players' HUD, and the result.
import { MAPS } from './data.js';
import { fmtTime } from './horde.js';
import { SHOP, TRICKS, FLAG, PVP_VERSION, duelPrice, duelUnit, duelUnits } from './duel.js';
import { Link, newCode, cleanCode, canLink, CODE_LEN } from './net.js';
import { save, persist } from './save.js';
import { zicon, AICON, BRAIN, UNIT_NAME, num } from './icons.js';

const $ = id => document.getElementById(id);
const OTHER = { sniper: 'horde', horde: 'sniper' }, SIDE = { sniper: 'Sniper', horde: 'Zombies' };
const SCOPE = '<svg viewBox="0 0 24 24" fill="none" stroke="#f0b13a" stroke-width="1.7"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v6M12 16v6M2 12h6M16 12h6"/></svg>';
const WHY = {
  offline: ['No connection', 'The pairing service could not be reached. Check that this phone is online, or use Same room.'],
  nobody: ['No game found', 'Nobody is waiting under that code. Check the code and try again.'],
  taken: ['That code is taken', 'Please create a new game.'],
  wifi: ['No Wi-Fi', 'Same room needs both phones on the same Wi-Fi, or one on the other\'s hotspot. Turn it on and try again.'],
  blocked: ['Could not connect', 'The two phones found each other but could not link up. Put both on the same Wi-Fi, or one on the other\'s hotspot, and try again.'],
  left: ['Your friend left', 'The match is over.'],
  lost: ['Connection lost', 'The other phone could not be reached any more.'],
  version: ['Different versions', 'The two phones have different versions of the game. Open it once online on both, close it fully, and open it again.'],
  camera: ['No camera', 'This needs the camera to read your friend\'s code. Allow the camera for this page, or play Online.'],
  old: ['Not supported', 'This browser cannot connect to another phone.'],
};
const QUIET = 3.5, GONE = 30, GONE_PAUSED = 120;   // seconds without a word: freeze the match, then give up

export const DuelUI = {
  bindDuel() {
    this.pvpWay = 'online';
    $('pvpSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; this.audio.ui(); this.pvpWay = b.dataset.v; this.pvpStep('start'); });
    $('pvpBack').addEventListener('click', () => { this.audio.ui(); if (this.pvpAt === 'start') this.show('menu'); else { this.pvpLeave(); this.pvpStep('start'); } });
    $('pvpBody').addEventListener('click', e => { const b = e.target.closest('[data-pvp]'); if (b && !b.disabled) { this.audio.ui(); this.pvpDo(b.dataset.pvp, b.dataset.v); } });
    $('pvpBody').addEventListener('input', e => { if (e.target.id === 'codeIn') { const v = cleanCode(e.target.value); if (e.target.value !== v) e.target.value = v; $('codeGo').disabled = v.length !== CODE_LEN; } });
    $('pvpBody').addEventListener('submit', e => { e.preventDefault(); this.pvpDo('knock'); });
    for (const id of ['btnShop', 'hShop']) $(id).addEventListener('pointerdown', e => { e.preventDefault(); this.shopOpen($('shopBox').hidden); });
    $('shopClose').addEventListener('pointerdown', e => { e.preventDefault(); this.shopOpen(false); });
    $('shopBox').addEventListener('pointerdown', e => { if (e.target.id === 'shopBox') this.shopOpen(false); });
    $('shopItems').addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-buy]');
      if (!b) return;
      e.preventDefault();
      if (this.g.duelBuy(b.dataset.buy)) { this.audio.buy(); b.classList.remove('got'); void b.offsetWidth; b.classList.add('got'); } else this.audio.dry();
    });
    $('waitLeave').addEventListener('click', () => { this.audio.ui(); this.pvpQuit(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.net?.link.wake(true); });
  },

  // ---------------------------------------------------------- finding each other
  pvpDo(what, v) {
    const local = this.pvpWay === 'room', N = this.net;
    if (what === 'create') {
      if (!canLink()) { this.pvpFail('old'); return; }
      const link = this.pvpLink(true);
      this.net.seat = 'sniper';
      if (local) link.offerCode().then(t => { this.net.code = t; this.pvpStep('show'); }).catch(e => this.pvpFail(e.message === 'wifi' ? 'wifi' : 'blocked'));
      else { const code = this.net.code = newCode(); link.host(code, () => { if (this.pvpAt === 'busy') this.pvpStep('code'); }); }
      this.pvpStep('busy');
    } else if (what === 'join') {
      if (!canLink()) this.pvpFail('old'); else if (local) { this.pvpLink(false); this.pvpStep('scan'); } else this.pvpStep('enter');
    } else if (what === 'knock') {
      const code = cleanCode($('codeIn').value);
      if (code.length !== CODE_LEN) return;
      document.activeElement?.blur();
      this.pvpLink(false).join(code, () => { if (this.pvpAt === 'busy') $('busyText').textContent = 'No game with this code yet. Still looking…'; });
      this.pvpStep('busy');
    } else if (what === 'scan') this.pvpStep('scan');
    else if (what === 'start') { this.pvpLeave(); this.pvpStep('start'); }
    else if (what === 'swap') { if (N.host) { N.seat = OTHER[N.seat]; this.pvpRoom(); } else N.link.send({ swap: 1 }); }
    else if (what === 'map') { N.map = +v; if (this.g.state === 'menu') this.g.loadMap(N.map); this.pvpRoom(); }
    else if (what === 'go') this.pvpGo();
  },
  pvpLink(host) {
    this.pvpLeave();
    const net = this.net = { host, seat: null, map: 0, met: false, again: {}, times: {} };
    const mine = fn => (...a) => { if (this.net === net) fn(...a); };
    net.link = new Link({
      open: mine(() => { this.scanStop(); net.link.send({ hi: PVP_VERSION }); }),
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
    else if (m.again) { N.again.them = true; this.pvpAgain(); }
    else if (m.bye) this.pvpLost('left');
    else g.duelHear(m);
  },
  pvpRoom() { const N = this.net; N.link.send({ room: { seat: N.seat, map: N.map } }); this.pvpStep('lobby'); },
  pvpGo() { const N = this.net; N.link.send({ go: { seat: N.seat, map: N.map } }); this.pvpBegin(); },
  pvpBegin() { const N = this.net; N.again = {}; N.held = N.paused = N.frozen = false; this.pvpAt = 'match'; this.g.startDuel({ role: N.seat, map: N.map, link: N.link }); },
  // hang up, telling the friend
  pvpLeave() {
    const N = this.net;
    this.net = null; this.scanStop();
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
    this.net.link.close(); this.net = null; this.scanStop();
    if (playing) g.quitToMenu();
    this.pvpWhy = why; this.pvpHeld = playing && held > 1 ? held : 0;
    this.show('pvp'); this.pvpStep('fail');
  },
  pvpQuit() { this.pvpLeave(); this.g.quitToMenu(); this.show('menu'); },

  // ---------------------------------------------------------- lobby screens
  pvpStep(step) {
    this.pvpAt = step;
    if (step !== 'scan') this.scanStop();
    const N = this.net, body = $('pvpBody'), local = this.pvpWay === 'room';
    $('pvpSeg').hidden = step !== 'start';
    for (const b of $('pvpSeg').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === this.pvpWay);
    const box = html => { body.innerHTML = `<div class="panel pbox">${html}</div>`; };
    if (step === 'start') {
      const P = save.pvp;
      body.innerHTML = `<div class="ptwo"><button class="panel pbig" data-pvp="create"><b>Create a game</b><span>${local ? 'Show a code on this phone for your friend to scan' : 'Get a short code and tell it to your friend'}</span></button>
        <button class="panel pbig" data-pvp="join"><b>Join a game</b><span>${local ? 'Scan the code on your friend\'s phone' : 'Type in your friend\'s code'}</span></button></div>
        <p class="pnote">${local ? 'No internet needed: both phones on the same Wi-Fi, or one on the other\'s hotspot.' : 'Both phones need internet. A free public service introduces them; the match then runs between the two phones.'}</p>
        <p class="pnote">One is the <b>sniper</b>, one sends the <b>zombies</b>. Both start from zero and upgrade during the match. How long can the wall hold?${P.held ? ` Your best hold: <b>${fmtTime(P.held)}</b>.` : ''}${P.broke ? ` Your fastest break: <b>${fmtTime(P.broke)}</b>.` : ''}</p>`;
    } else if (step === 'code') box(`<div class="lbl">Your game code</div><div class="pcode">${N.code}</div><p>On your friend's phone: <b>PvP</b>, <b>Join a game</b>, then this code.</p><p class="pwait">Waiting for your friend…</p>`);
    else if (step === 'enter') {
      box(`<div class="lbl">Your friend's code</div><form><input id="codeIn" maxlength="8" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-label="Game code"><button class="btn primary" id="codeGo" data-pvp="knock" type="button" disabled>Connect</button></form>`);
      $('codeIn').focus();
    } else if (step === 'busy') box(`<p class="pwait" id="busyText">Connecting…</p>`);
    else if (step === 'show') {
      body.innerHTML = `<div class="panel pqr"><canvas id="qr"></canvas><div>${N.host ? `<div class="lbl">Step 1 of 2</div><p>Your friend taps <b>PvP</b>, <b>Same room</b>, <b>Join a game</b>, and scans this.</p><p>Then a code shows up on their phone:</p><button class="btn primary" data-pvp="scan">Scan their code</button>`
        : '<div class="lbl">Step 2 of 2</div><p>Now let your friend scan this. The game connects by itself.</p><p class="pwait">Waiting for your friend…</p>'}</div></div>`;
      import('./lib/qr.js').then(q => { if ($('qr')) q.drawQR($('qr'), N.code); });
    } else if (step === 'scan') {
      body.innerHTML = `<div class="panel pqr"><video id="cam" playsinline muted autoplay></video><div><div class="lbl">Step ${N.host ? '2 of 2' : '1 of 2'}</div><p id="scanText">Point the camera at the code on your friend's phone.</p></div></div>`;
      this.scanStart();
    } else if (step === 'lobby') {
      const side = s => `<div class="panel pside ${N.seat === s ? 'me' : ''}">${s === 'sniper' ? SCOPE : zicon('walker')}<b>${SIDE[s]}</b><span>${N.seat === s ? 'You' : 'Your friend'}</span></div>`;
      body.innerHTML = `<div class="psides">${side('sniper')}<button class="btn" data-pvp="swap" aria-label="Swap sides">⇄ Swap</button>${side('horde')}</div>
        <div class="tabs pmaps">${MAPS.map((m, i) => `<button class="tab ${i === N.map ? 'on' : ''}" data-pvp="map" data-v="${i}" ${N.host ? '' : 'disabled'}>${m.name}</button>`).join('')}</div>
        ${N.host ? '<button class="btn primary pgo" data-pvp="go">Start match</button>' : '<p class="pwait">Your friend starts the match…</p>'}`;
    } else if (step === 'fail') {
      const [h, t] = WHY[this.pvpWhy] || WHY.lost;
      box(`<h2>${h}</h2><p>${this.pvpHeld ? `The wall had held for ${fmtTime(this.pvpHeld)}.` : t}</p><button class="btn primary" data-pvp="start">${this.pvpHeld ? 'OK' : 'Try again'}</button>`);
      this.pvpHeld = 0;
    }
  },

  async scanStart() {
    const N = this.net, still = () => this.net === N && this.pvpAt === 'scan' && $('cam');
    let q;
    try {
      q = await import('./lib/qr.js');
      const cam = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (!still()) { cam.getTracks().forEach(t => t.stop()); return; }
      this.cam = cam;
    } catch (e) { if (still()) this.pvpFail('camera'); return; }
    const v = $('cam'), cv = document.createElement('canvas'), x = cv.getContext('2d', { willReadFrequently: true });
    v.srcObject = this.cam; v.play().catch(() => {});
    let busy = false;
    this.scanT = setInterval(async () => {
      if (busy || !v.videoWidth) return;
      if (!still()) { this.scanStop(); return; }
      const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
      cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
      x.drawImage(v, 0, 0, cv.width, cv.height);
      const text = q.readQR(x.getImageData(0, 0, cv.width, cv.height));
      if (!text) return;
      busy = true;
      try {
        if (N.host) { if (await N.link.accept(text)) { this.pvpStep('busy'); return; } }
        // the camera stays on until the answer is made: only then does Safari tell the phone's own address
        else { const code = await N.link.answerCode(text); if (code) { N.code = code; if (still()) this.pvpStep('show'); return; } }
        if ($('scanText')) $('scanText').textContent = N.host ? 'That is not the code from step 2. Scan the one on your friend\'s phone.' : 'That is not a game code. Your friend taps Create a game first.';
      } catch (e) { if (this.net === N) this.pvpFail(e.message === 'wifi' ? 'wifi' : 'blocked'); return; }
      busy = false;
    }, 130);
  },
  scanStop() { clearInterval(this.scanT); if (this.cam) { this.cam.getTracks().forEach(t => t.stop()); this.cam = null; } },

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
    let best = false;
    if (mine && T > P.held) { P.held = T; best = true; } else if (!mine && (!P.broke || T < P.broke)) { P.broke = T; best = true; }
    persist();
    if (N) N.times[mine ? 'me' : 'them'] = T;
    const { me, them } = N ? N.times : {}, both = me !== undefined && them !== undefined;
    let verdict = mine ? 'Swap sides and see if your friend can hold longer.' : `Swap sides and try to hold longer than ${fmtTime(T)}.`;
    if (both) { verdict = `You held ${fmtTime(me)}, your friend held ${fmtTime(them)}. ${me === them ? 'A draw!' : me > them ? 'You win!' : 'Your friend wins!'}`; N.times = {}; }
    $('resultCard').innerHTML = `<h2 class="${both ? (me >= them ? 'win' : 'lose') : 'win'}">${both ? (me === them ? 'DRAW' : me > them ? 'YOU WIN' : 'YOU LOSE') : `HELD FOR ${fmtTime(T)}`}</h2><p class="sub">${verdict}${best ? ` ${mine ? 'Your best hold' : 'Your fastest break'} so far!` : ''}</p>
      <div class="tally"><div><b>${fmtTime(T)}</b><span>TIME</span></div><div><b>${num(D.sent)}</b><span>ZOMBIES SENT</span></div><div><b>${num(g.stats.kills)}</b><span>SHOT</span></div><div><b>${D.crates.sniper} : ${D.crates.horde}</b><span>CRATES</span></div></div>
      <div class="actions"><button class="btn primary" id="againBtn">Rematch, swap sides</button><button class="btn" id="leaveBtn">Leave</button></div>`;
    $('againBtn').addEventListener('click', () => { if (!this.net || this.net.gone) return; this.audio.ui(); this.net.again.me = true; this.net.link.send({ again: 1 }); this.pvpAgain(); });
    $('leaveBtn').addEventListener('click', () => { this.audio.ui(); this.pvpQuit(); });
    this.show('result');
    this.pvpAgain();
  },
  pvpAgain() {
    const N = this.net, b = $('againBtn');
    if (N.again.me && N.again.them && !N.gone) { if (N.host) { N.seat = OTHER[N.seat]; this.pvpGo(); } return; }
    if (!b || this.screen !== 'result') return;
    b.disabled = !!(N.gone || N.again.me);
    b.textContent = N.gone ? 'Your friend left' : N.again.me ? 'Waiting for your friend…' : N.again.them ? 'Your friend is ready: rematch!' : 'Rematch, swap sides';
  },
};
