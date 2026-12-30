// The practice bot's ledger: every match, how it is doing, what it believes, and a report in plain text to pass on.
import { MAPS } from './data.js';
import { fmtTime } from './horde.js';
import { brain, matches } from './bot-brain.js';
import { makeBot, body, hands, HAND } from './bot.js';

const mean = a => a.reduce((x, y) => x + y, 0) / a.length, ended = side => matches(side).filter(m => m.end);
const day = at => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const TITLE = { horde: 'With the zombies', sniper: 'As the sniper' };
export const lately = side => { const T = ended(side).map(m => m.t); return T.length ? { n: T.length, now: mean(T.slice(-3)), first: T.length > 5 ? mean(T.slice(0, 3)) : 0 } : null; };
const overshoot = () => Math.round(100 * Math.abs((1 + HAND.over) * (1 - hands().swing) - 1));

// how long the matches lasted, one after the other
function chart(side, w) {
  const all = ended(side), l = all.slice(-30), h = 118, L = 34, R = 40, T = 12, B = 20;
  if (l.length < 2) return '<p class="lnone">The chart starts after two finished matches.</p>';
  const t = l.map(m => m.t), step = [30, 60, 120, 300, 600].find(s => (Math.max(...t) - Math.min(...t)) / s <= 3) || 1200, lo = Math.floor(Math.min(...t) / step) * step, hi = Math.max(lo + step, Math.ceil(Math.max(...t) / step) * step);
  const x = i => L + (w - L - R) * i / (l.length - 1), y = v => T + (h - T - B) * (1 - (v - lo) / (hi - lo)), n0 = all.length - l.length + 1, few = l.length <= 12;
  let s = '';
  for (let v = lo; v <= hi; v += step) s += `<line class="lgrid" x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmtTime(v)}</text>`;
  s += `<text x="${x(0)}" y="${h - 4}">Match ${n0}</text><text x="${x(l.length - 1)}" y="${h - 4}" text-anchor="end">${all.length}</text>`;
  s += `<polyline class="lline" points="${t.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')}"/>`;
  t.forEach((v, i) => { if (few || i === t.length - 1) s += `<circle class="ldot" cx="${x(i)}" cy="${y(v)}" r="4"/>`; });
  s += `<text class="lend" x="${w - R + 8}" y="${y(t[t.length - 1]) + 4}">${fmtTime(t[t.length - 1])}</text><circle class="lpick" r="6" hidden/>`;
  const pts = l.map((m, i) => [+x(i).toFixed(1), +y(m.t).toFixed(1), `Match ${n0 + i} · ${day(m.at)} · ${MAPS[m.map]?.name || ''} · ${fmtTime(m.t)}`]);
  return `<svg class="lchart" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Time of each match, ${fmtTime(t[0])} to ${fmtTime(t[t.length - 1])}" data-pts='${JSON.stringify(pts).replace(/'/g, '&#39;')}'>${s}</svg><p class="ltip">Tap the chart to see one match</p>`;
}

function card(side, w) {
  const s = lately(side), bot = makeBot(side), knows = bot.knows(), last = ended(side).slice(-1)[0], zombies = side === 'horde';
  const sum = !s ? `No finished match yet. ${zombies ? 'Play as the sniper' : 'Play the zombies'} to meet it.`
    : `${zombies ? 'Breaks your wall in' : 'Holds the wall for'} about <b>${fmtTime(s.now)}</b>${s.first ? `, at first <b>${fmtTime(s.first)}</b>` : ''}.`;
  const facts = zombies ? '' : `<p class="lfact">Reacts in ${(0.4 * body().quick).toFixed(2)} s. Swings ${overshoot()}% too far.${last?.hits ? ` Hits with ${last.hits}% of its shots.` : ''}</p>`;
  return `<section class="panel lside"><h3>${TITLE[side]}</h3><p>${sum}</p><div class="lhint">${zombies ? 'Time to break your wall. Lower means a better bot.' : 'Time it holds the wall. Higher means a better bot.'}</div>${chart(side, w)}${facts}
    <div class="lbl">What it believes</div>${knows.length ? `<ul>${knows.map(k => `<li>${k}</li>`).join('')}</ul>` : '<p class="lnone">Nothing for sure yet.</p>'}</section>`;
}

const rows = () => ['horde', 'sniper'].flatMap(side => matches(side).map(m => ({ ...m, side }))).sort((a, b) => b.at - a.at);
export function drawLedger(el) {
  const m = brain(), n = matches('horde').length + matches('sniper').length, wide = el.clientWidth > 620, w = Math.floor((wide ? (Math.min(el.clientWidth, 860) - 10) / 2 : el.clientWidth) - 26);
  el.innerHTML = `<div class="ledger"><div class="tally ltop"><div><b>${n}</b><span>MATCHES AGAINST YOU</span></div><div><b>${m.self.n.horde}</b><span>PLAYED ALONE</span></div><div><b>${m.seen.n.horde + m.seen.n.sniper}</b><span>TIMES IT WATCHED YOU</span></div></div>
    <p class="pnote trainNote"></p>
    <div class="lsides">${card('horde', w)}${card('sniper', w)}</div>
    ${n ? `<details class="panel lall"><summary>Every match</summary><table><thead><tr><th>Day</th><th>The bot</th><th>Map</th><th>Wall held</th></tr></thead><tbody>${rows().slice(0, 60).map(r => `<tr><td>${day(r.at)}</td><td>${r.side === 'horde' ? 'Zombies' : 'Sniper'}</td><td>${MAPS[r.map]?.name || ''}</td><td>${r.end ? fmtTime(r.t) : `left at ${fmtTime(r.t)}`}</td></tr>`).join('')}</tbody></table></details>` : ''}
    <div class="actions"><button class="btn primary" data-pvp="report" id="report">Copy report</button><button class="btn" data-pvp="forget" id="forget">Erase its memory</button></div>
    <p class="pnote">The ledger stays on this phone. <b>Copy report</b> puts it on the clipboard, so you can paste it to Claude.</p></div>`;
  for (const svg of el.querySelectorAll('.lchart')) {
    const pts = JSON.parse(svg.dataset.pts), tip = svg.nextElementSibling, pick = svg.querySelector('.lpick');
    const show = e => { const x = e.clientX - svg.getBoundingClientRect().left, p = pts.reduce((a, b) => Math.abs(b[0] - x) < Math.abs(a[0] - x) ? b : a); pick.setAttribute('cx', p[0]); pick.setAttribute('cy', p[1]); pick.removeAttribute('hidden'); tip.textContent = p[2]; tip.classList.add('on'); };
    svg.addEventListener('pointerdown', show); svg.addEventListener('pointermove', show);
  }
}

// Everything worth knowing about the bot in a few thousand letters: all matches, and every opinion with its doubt.
export function report() {
  const m = brain(), out = [`DEADEYE OUTPOST · BOT REPORT 1 · ${new Date().toISOString().slice(0, 16)}`, `alone ${m.self.n.horde} | watched you with the zombies ${m.seen.n.horde}, as the sniper ${m.seen.n.sniper} | reacts ${body().quick.toFixed(2)} shakes ${body().still.toFixed(2)} | swing ${hands().swing.toFixed(2)} recoil ${hands().pull.toFixed(2)}`];
  for (const side of ['horde', 'sniper']) {
    const l = matches(side), bot = makeBot(side);
    out.push('', `== BOT ${side === 'horde' ? 'WITH THE ZOMBIES (player is the sniper)' : 'AS THE SNIPER (player has the zombies)'}: ${l.length} matches`, 'nr | time UTC | map | wall held | habits | sent/shot | hits');
    l.forEach((r, i) => { if (i >= l.length - 60) out.push(`${i + 1} | ${new Date(r.at).toISOString().slice(2, 16)} | ${r.map} | ${fmtTime(r.t)}${r.end ? '' : ' left'} | ${r.way || '-'} | ${r.sent ?? '-'}/${r.kills ?? '-'} | ${r.hits || '-'}`); });
    const alone = m.self[side].map(r => fmtTime(r.t)); if (alone.length) out.push('alone lately: ' + alone.join(' '));
    bot.L.forEach((L, k) => out.push(`opinions ${k}: ` + L.names.map((n, i) => `${n} ${L.mean[i].toFixed(2)}~${L.unsure([[i, 1]]).toFixed(2)}`).join(', ')));
  }
  return out.join('\n');
}
