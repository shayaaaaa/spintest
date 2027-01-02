// Small DOM helpers, icons, labels pinned to the 3D scene, sheets.
export const $ = (s, r = document) => r.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const P = {
  radar: '<path d="M19.1 15.6A8 8 0 1 1 20 12"/><path d="M15.4 13.6A4 4 0 1 1 16 12"/><path d="m12 12 6.5 7.5-.3-4.2 4-.9Z" fill="currentColor" stroke="none" transform="translate(-1 -1)"/>',
  filter: '<path d="M3 6h9m6 0h3M3 12h3m6 0h9M3 18h11m6 0h1"/><circle cx="15" cy="6" r="2.4"/><circle cx="9" cy="12" r="2.4"/><circle cx="17" cy="18" r="2.4"/>',
  owner: '<circle cx="12" cy="5" r="2.6"/><circle cx="5" cy="18" r="2.6"/><circle cx="19" cy="18" r="2.6"/><path d="M10.8 7.4 6.3 15.6M13.2 7.4l4.5 8.2M7.8 18h8.4"/>',
  layers: '<path d="m12 3 9 4.8-9 4.8-9-4.8Z"/><path d="m3 12.2 9 4.8 9-4.8M3 16.4l9 4.8 9-4.8"/>',
  join: '<path d="M3 6h6v12H3zM15 6h6v12h-6z"/><path d="M9 12h6"/>', star: '<path d="m12 3.4 2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8L6.700 20l1-6L3.300 9.800l6-.9Z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.500 4.500"/>', bell: '<path d="M6 10a6 6 0 1 1 12 0c0 5 2 6.500 2 6.500H4S6 15 6 10Z"/><path d="M10 20a2.200 2.200 0 0 0 4 0"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', down: '<path d="m6 9 6 6 6-6"/>', file: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 12h6M9 16h6"/>', pin: '<path d="M12 21s7-6.300 7-11.500A7 7 0 0 0 5 9.500C5 14.700 12 21 12 21Z"/><circle cx="12" cy="9.500" r="2.500"/>', list: '<path d="M8 6h13M8 12h13M8 18h13M3.500 6h.01M3.500 12h.01M3.500 18h.01"/>', plus: '<path d="M12 5v14M5 12h14"/>', cal: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>', check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>', train: '<path d="M6 4h12v12H6zM6 11h12M9 20l1.500-4M15 20l-1.500-4"/>', down2: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>', up: '<path d="M12 16V5M7 9.500 12 4.500l5 5M5 20h14"/>',
};
export const icon = (n, c = '') => `<svg class="ic ${c}" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
let tt; export function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), 2600); }

const running = new WeakMap();
export function countTo(el, v, fmt = n => Math.round(n).toLocaleString('en-CA'), ms = 700) {
  const a = +el.dataset.v || 0; el.dataset.v = v; cancelAnimationFrame(running.get(el)); if (ms < 2 || a === v || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = fmt(v); return; }
  const t0 = performance.now(), f = t => { const k = Math.min(1, (t - t0) / ms), e = 1 - (1 - k) ** 3; el.textContent = fmt(a + (v - a) * e); if (k < 1) running.set(el, requestAnimationFrame(f)); }; running.set(el, requestAnimationFrame(f));
}

// labels pinned to scene points
export class Tags {
  constructor(city) { this.city = city; this.root = $('#tags'); this.sets = new Map(); city.on('frame', () => this.place()); }
  // items: {x, y (north), h, html, cls, dx, dy, click}
  set(name, items) { this.clear(name); this.sets.set(name, items.map(i => { const el = document.createElement('div'); el.className = `tag ${i.cls || ''} off`; el.innerHTML = i.html; if (i.click) { el.style.pointerEvents = 'auto'; el.onclick = i.click; } this.root.append(el); requestAnimationFrame(() => el.classList.remove('off')); return { ...i, el, w: el.offsetWidth, hh: el.offsetHeight }; })); this.place(); }
  clear(name) { for (const i of this.sets.get(name) || []) { i.el.classList.add('off'); setTimeout(() => i.el.remove(), 250); } this.sets.delete(name); }
  place() { const W = this.city.w, used = []; for (const s of this.sets.values()) for (const i of s) { const p = this.city.project(i.x, i.h, -i.y); let x = p.x + (i.dx ?? -i.w / 2), y = p.y - i.hh + (i.dy ?? -8); if (i.keep && p.on) x = Math.max(i.keep, Math.min(W - i.w - 8, x)); let on = p.on; if (i.cls?.startsWith('place') && (x < (y < 400 ? 124 : 6) || x + i.w > W - (y < 300 ? 60 : 6) || y < 84)) on = false; if (on && i.cls !== 'star') { const pl = i.cls?.startsWith('place'), hit = v => used.some(u => x < u[0] + u[2] && x + i.w > u[0] && v < u[1] + u[3] && v + i.hh > u[1]), v = (pl ? [0] : [0, -i.hh - 3, i.hh + 12, -2 * i.hh - 6]).map(k => y + k).find(v => !hit(v)); if (v === undefined) on = false; else { y = v; used.push(pl ? [x - 14, y - 12, i.w + 28, i.hh + 24] : [x, y, i.w, i.hh]); } } i.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; i.el.style.visibility = on ? '' : 'hidden'; i.sx = x; i.sy = y; } }
}

let last;
export function sheet(html, { label = '', onclose } = {}) {
  const s = $('#sheet'), b = $('.body', s); last = last || document.activeElement; b.innerHTML = html; b.setAttribute('aria-label', label); b.scrollTop = 0; s.hidden = false; s.onclose = onclose; const x = $('.x', b); if (x) x.onclick = closeSheet; $('.scrim', s).onclick = closeSheet; (x || b).focus?.({ preventScroll: true }); return b;
}
export function closeSheet() { const s = $('#sheet'); if (s.hidden) return; s.hidden = true; s.onclose?.(); s.onclose = null; last?.focus?.({ preventScroll: true }); last = null; }
export const head = (t, sub = '') => `<div class="ph"><h2>${t}${sub ? `<br><small style="font-size:12.5px;font-weight:500;color:var(--dim)">${sub}</small>` : ''}</h2><button class="x" type="button" aria-label="Close">${icon('x')}</button></div>`;
addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
