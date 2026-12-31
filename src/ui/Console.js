// Works out where every part of the bottom console goes for a given screen, and
// paints the masonry it is all set into. Two shapes: one long row on anything
// wide, two rows on an upright phone.
const PAD = 9, MERLON = 9;

export const THEMES = {
  cogforge: { rock: '#b9ad9b', dark: '#3d352c', trim: ['#fbe6a2', '#c9973a', '#6b4412'], top: 'battlement' },
  thornback: { rock: '#a37a50', dark: '#33200f', trim: ['#e8dcc2', '#9b8a6d', '#40352a'], top: 'stakes' },
  vharn: { rock: '#7d7299', dark: '#1d1730', trim: ['#dccaf5', '#8d74b4', '#352650'], top: 'spires' },
};

export function layoutConsole(w, h, safe) {
  const x0 = safe.left + PAD, x1 = w - safe.right - PAD;
  if (w >= 600 || w > h * 1.15) {
    const inner = Math.round(Math.min(208, Math.max(118, h * 0.3)));
    const height = inner + PAD * 2 + safe.bottom, y = h - height + PAD;
    const b = Math.floor((inner - 8) / 3), cardW = b * 4 + 12;
    const pw = Math.round(inner * 0.76), hp = Math.round(Math.max(18, inner * 0.13));
    const card = { x: x1 - cardW, y: y + (inner - b * 3 - 8) / 2, b, gap: 4 };
    const portrait = { x: x0 + inner + 16, y, w: pw, h: inner - hp - 2 };
    const left = portrait.x + pw + 14, room = card.x - 14 - left, iw = Math.min(room, 520);
    return { wide: true, height, y: h - height, map: { x: x0, y, s: inner }, portrait, hp: { x: portrait.x, y: y + inner - hp, w: pw, h: hp }, info: { x: Math.round(left + (room - iw) / 2), y, w: iw, h: inner }, card };
  }
  const b = Math.floor(Math.min(58, Math.max(42, (x1 - x0) * 0.142))), cardW = b * 4 + 12, cardH = b * 3 + 8;
  const s = Math.min(cardH, Math.floor(x1 - x0 - cardW - 14)), top = 96, height = PAD + top + 14 + cardH + PAD + 3 + safe.bottom, y = h - height + PAD, y2 = y + top + 14;
  return {
    wide: false, height, y: h - height,
    portrait: { x: x0, y, w: 88, h: top - 19 }, hp: { x: x0, y: y + top - 17, w: 88, h: 17 }, info: { x: x0 + 102, y, w: x1 - x0 - 102, h: top },
    map: { x: x0, y: y2 + Math.round((cardH - s) / 2), s }, card: { x: x1 - cardW, y: y2, b, gap: 4 },
  };
}

const rand = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

export function paintConsole(canvas, L, w, h, dpr, theme, rock) {
  const T = THEMES[theme] || THEMES.cogforge, H = L.height + MERLON;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr);
  Object.assign(canvas.style, { width: `${w}px`, height: `${H}px`, top: `${L.y - MERLON}px`, left: '0' });
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const oy = L.y - MERLON; // canvas y of screen y
  const at = (r) => ({ ...r, y: r.y - oy });
  const cardBox = { x: L.card.x - 3, y: L.card.y - 3, w: L.card.b * 4 + 18, h: L.card.b * 3 + 14 };
  const mapBox = { x: L.map.x - 1, y: L.map.y - 1, w: L.map.s + 2, h: L.map.s + 2 };
  const portrait = { x: L.portrait.x, y: L.portrait.y, w: L.portrait.w, h: L.hp.y + L.hp.h - L.portrait.y };

  outline(c, w, H, T.top);
  c.save(); c.clip();
  masonry(c, w, H, T, rock);
  c.restore();
  rim(c, w, T);
  for (const r of [mapBox, portrait, L.info, cardBox]) frame(c, at(r), T);
  // The portrait is drawn by the 3D view underneath, through this opening.
  c.clearRect(L.portrait.x, L.portrait.y - oy, L.portrait.w, L.portrait.h);
}

// Top edge of the console: crenellations, sharpened logs or gothic points.
function edge(c, w, style) {
  c.moveTo(0, MERLON);
  if (style === 'battlement') {
    for (let x = 0; x < w; x += 30) { c.lineTo(x, 1); c.lineTo(x + 18, 1); c.lineTo(x + 18, MERLON); c.lineTo(x + 30, MERLON); }
  } else if (style === 'stakes') {
    for (let x = 0; x < w; x += 15) { const t = rand(x) * 3; c.lineTo(x + 1, MERLON - 1); c.lineTo(x + 6, t); c.lineTo(x + 8, t); c.lineTo(x + 14, MERLON - 1); }
  } else {
    for (let x = 0; x < w; x += 44) { c.quadraticCurveTo(x + 11, MERLON, x + 14, 0); c.quadraticCurveTo(x + 17, MERLON, x + 30, MERLON - 2); c.quadraticCurveTo(x + 37, MERLON - 7, x + 44, MERLON - 2); }
  }
  c.lineTo(w, MERLON);
}
function outline(c, w, H, style) { c.beginPath(); edge(c, w, style); c.lineTo(w, H); c.lineTo(0, H); c.closePath(); }

function masonry(c, w, H, T, rock) {
  c.fillStyle = T.dark; c.fillRect(0, 0, w, H);
  const wood = T.top === 'stakes', rows = wood ? 13 : 17;
  for (let j = 0, y = 0; y < H; y += rows, j++) {
    for (let i = 0, x = -rand(j + 3) * 40; x < w; i++) {
      const bw = (wood ? 90 : 26) + rand(j * 31 + i) * (wood ? 90 : 22), shade = 0.72 + rand(j * 17 + i * 5) * 0.4;
      c.save();
      c.beginPath(); c.rect(x + 0.5, y + 0.5, bw - 1.5, rows - 1.5); c.clip();
      const sx = rand(i + j * 7) * 300, sy = rand(i * 3 + j) * 300;
      if (wood) c.drawImage(rock, sx, sy, 200, 9, x, y, bw, rows); else c.drawImage(rock, sx, sy, bw * 3, rows * 3, x, y, bw, rows);
      c.globalCompositeOperation = 'multiply'; c.fillStyle = T.rock; c.fillRect(x, y, bw, rows);
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = shade < 0.92 ? `rgba(0,0,0,${0.92 - shade})` : `rgba(255,240,210,${(shade - 0.92) * 0.5})`; c.fillRect(x, y, bw, rows);
      c.fillStyle = 'rgba(255,245,220,.28)'; c.fillRect(x, y + 0.5, bw, 1); c.fillRect(x + 0.5, y, 1, rows);
      c.fillStyle = 'rgba(0,0,0,.4)'; c.fillRect(x, y + rows - 2.5, bw, 1.5); c.fillRect(x + bw - 2.5, y, 1.5, rows);
      c.restore();
      x += bw;
    }
  }
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(255,240,210,.16)'); g.addColorStop(0.16, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.45)');
  c.fillStyle = g; c.fillRect(0, 0, w, H);
}

function rim(c, w, T) {
  c.lineJoin = 'round';
  c.beginPath(); edge(c, w, T.top); c.strokeStyle = 'rgba(0,0,0,.85)'; c.lineWidth = 3; c.stroke();
  c.beginPath(); edge(c, w, T.top); c.strokeStyle = T.trim[1]; c.lineWidth = 1.4; c.stroke();
  c.save(); c.translate(0, 1); c.beginPath(); edge(c, w, T.top); c.strokeStyle = 'rgba(255,250,225,.35)'; c.lineWidth = 0.6; c.stroke(); c.restore();
}

// A sunken panel with a raised metal surround, studded at the corners.
function frame(c, r, T) {
  const { x, y, w, h } = r;
  c.save();
  c.shadowColor = 'rgba(0,0,0,.9)'; c.shadowBlur = 7; c.fillStyle = '#000'; c.fillRect(x - 5, y - 5, w + 10, h + 10);
  c.restore();
  const g = c.createLinearGradient(x, y - 5, x + w * 0.25, y + h + 5);
  g.addColorStop(0, T.trim[0]); g.addColorStop(0.35, T.trim[1]); g.addColorStop(0.62, T.trim[2]); g.addColorStop(0.85, T.trim[1]); g.addColorStop(1, T.trim[2]);
  c.fillStyle = g; c.fillRect(x - 4, y - 4, w + 8, h + 8);
  c.fillStyle = '#120c06'; c.fillRect(x - 1.5, y - 1.5, w + 3, h + 3);
  const p = c.createLinearGradient(0, y, 0, y + h);
  p.addColorStop(0, '#0b1226'); p.addColorStop(1, '#04060e');
  c.fillStyle = p; c.fillRect(x, y, w, h);
  for (const [px, py] of [[x - 2.5, y - 2.5], [x + w + 2.5, y - 2.5], [x - 2.5, y + h + 2.5], [x + w + 2.5, y + h + 2.5]]) {
    const s = c.createRadialGradient(px - 1.5, py - 1.5, 0, px, py, 5);
    s.addColorStop(0, T.trim[0]); s.addColorStop(0.5, T.trim[1]); s.addColorStop(1, T.trim[2]);
    c.beginPath(); c.arc(px, py, 4.6, 0, 7); c.fillStyle = '#0d0803'; c.fill();
    c.beginPath(); c.arc(px, py, 3.7, 0, 7); c.fillStyle = s; c.fill();
  }
}

// How much of the screen edge a phone keeps for its notch and home bar.
export function safeArea() {
  const el = document.getElementById('safeArea'), s = getComputedStyle(el), n = (v) => parseFloat(v) || 0;
  return { top: n(s.paddingTop), right: n(s.paddingRight), bottom: n(s.paddingBottom), left: n(s.paddingLeft) };
}
