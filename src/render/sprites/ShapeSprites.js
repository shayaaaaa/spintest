// Procedurally drawn sprites — no image assets, every unit, building and prop
// is painted to an offscreen canvas once per (kind, colour, size) and then
// blitted, so the render loop only ever does drawImage.
//
// The art follows the conventions that make top-down fantasy RTS units legible
// at small sizes, rather than any one game's look: a heavy dark outline so the
// silhouette separates from the ground, light falling from the top-left so
// forms read as solid, a contact shadow so things sit *on* the terrain instead
// of floating above it, and saturated team colour kept on the large shapes
// where it identifies the owner at a glance.
const cache = new Map();

function cached(key, w, h, draw) {
  if (cache.has(key)) return cache.get(key);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  draw(canvas.getContext('2d'), canvas.width, canvas.height);
  cache.set(key, canvas);
  return canvas;
}

// ---------------------------------------------------------------- colour ---

function toRgb(hex) {
  const v = hex.replace('#', '');
  const n = parseInt(v.length === 3 ? v.split('').map((c) => c + c).join('') : v, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

// amt > 0 lightens toward white, amt < 0 darkens toward black.
function shade(hex, amt) {
  const { r, g, b } = toRgb(hex);
  const t = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  const mix = (c) => Math.round(c + (t - c) * k);
  return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
}

function alpha(hex, a) {
  const { r, g, b } = toRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

const INK = 'rgba(14,11,9,0.88)';     // outline
const RIM = 'rgba(255,245,220,0.5)';  // top-left rim light

// Paints a path as a solid form: dark outline first so it reads as a
// silhouette, then the fill on top, then an optional rim highlight.
function form(ctx, s, path, fill, opts = {}) {
  const { ink = INK, width = Math.max(1.6, s * 0.075), rim = 0 } = opts;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  path();
  ctx.strokeStyle = ink;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  if (rim) {
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = RIM;
    ctx.lineWidth = Math.max(1, s * 0.05);
    ctx.translate(-s * 0.03, -s * 0.03);
    path();
    ctx.globalAlpha = rim;
    ctx.stroke();
    ctx.restore();
  }
}

function ellipsePath(ctx, cx, cy, rx, ry) {
  return () => { ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); };
}

function roundRectPath(ctx, x, y, w, h, r) {
  return () => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };
}

// Contact shadow. Without one, sprites look pasted on rather than standing on
// the ground — the cheapest single thing that makes a top-down scene read.
function contactShadow(ctx, s, rx = 0.3, cy = 0.9) {
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.ellipse(s * 0.5, s * cy, s * rx, s * 0.085, 0, 0, Math.PI * 2);
  ctx.fill();
}

// Two flat tones with a crisp terminator between them, rather than a smooth
// ramp. The look this art is after was arrived at by *reducing* shading and
// flattening colour — the softly graded version turns to mush at the sizes
// units actually occupy on screen, where a hard light/shadow break still reads
// as a solid form.
function lit(ctx, hex, top, bottom) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  const hi = shade(hex, 0.26), lo = shade(hex, -0.34);
  g.addColorStop(0, hi);
  g.addColorStop(0.52, hi);
  g.addColorStop(0.56, lo);
  g.addColorStop(1, lo);
  return g;
}

const SKIN = '#c98f63';
const STEEL = '#9aa3ad';
const WOOD = '#7a5433';
const GOLD = '#e8c34a';

// ------------------------------------------------------------------ units ---
//
// Every unit is a little figure: shadow, legs, torso in team colour, head, and
// one piece of role gear that gives it a distinct silhouette. Keeping overall
// widths close to the old flat shapes matters — movement spacing is derived
// from them in entities/Unit.js, so changing the art shouldn't change how
// closely units pack together.

function legs(ctx, s, cx, top, spread, color) {
  const w = s * 0.1, h = s * 0.14;
  for (const dx of [-spread, spread]) {
    form(ctx, s, roundRectPath(ctx, cx + dx * s - w / 2, top, w, h, w * 0.4),
      shade(color, -0.55), { width: Math.max(1.2, s * 0.05) });
  }
}

function head(ctx, s, cx, cy, r, helm, color) {
  if (helm) {
    form(ctx, s, ellipsePath(ctx, cx, cy, r * 1.05, r), lit(ctx, STEEL, cy - r, cy + r), { rim: 0.8 });
    // Shadowed band under the brim: without it a helmet is just a grey dome.
    ctx.fillStyle = 'rgba(20,16,12,0.6)';
    ctx.fillRect(cx - r * 0.98, cy + r * 0.1, r * 1.96, r * 0.4);
    return;
  }
  form(ctx, s, ellipsePath(ctx, cx, cy, r, r), lit(ctx, SKIN, cy - r, cy + r), { rim: 0.5 });
  // Hair over the crown. A bare head at this size is otherwise a featureless
  // egg — the darker cap is what tells you which way the figure is facing.
  ctx.save();
  ellipsePath(ctx, cx, cy, r, r)();
  ctx.clip();
  ctx.fillStyle = '#4a3220';
  ctx.beginPath();
  ctx.ellipse(cx, cy - r * 0.42, r * 1.02, r * 0.72, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function torso(ctx, s, cx, top, bot, halfW, color, rim = 0.75) {
  form(ctx, s, roundRectPath(ctx, cx - halfW, top, halfW * 2, bot - top, halfW * 0.55),
    lit(ctx, color, top, bot), { rim });
  // Belt across the waist, on the shadow side of the two-tone break, so the
  // torso reads as a body with a middle rather than as one filled shape.
  ctx.fillStyle = 'rgba(32,22,12,0.7)';
  ctx.fillRect(cx - halfW, top + (bot - top) * 0.56, halfW * 2, (bot - top) * 0.13);
  ctx.fillStyle = alpha(GOLD, 0.9);
  ctx.fillRect(cx - halfW * 0.22, top + (bot - top) * 0.57, halfW * 0.44, (bot - top) * 0.11);
}

function humanoid(ctx, s, color, opts = {}) {
  const { helm = false, bulk = 1, crest = null, shield = false, tool = null, cape = false } = opts;
  const cx = s * 0.5;
  // Sized so the figure fills most of its sprite box. entities/Unit.js derives
  // movement spacing from that box, so a figure drawn much smaller than it
  // leaves units looking thin and spaced further apart than they appear to need.
  const halfW = s * 0.235 * bulk;
  const top = s * 0.42, bot = s * 0.81;

  contactShadow(ctx, s, 0.3 * bulk);

  if (cape) {
    form(ctx, s, roundRectPath(ctx, cx - halfW * 1.5, s * 0.36, halfW * 3, s * 0.44, halfW),
      lit(ctx, shade(color, -0.25), s * 0.36, s * 0.8), { rim: 0 });
  }

  legs(ctx, s, cx, bot - s * 0.03, 0.08 * bulk, color);
  torso(ctx, s, cx, top, bot, halfW, color);

  // Shoulders, to widen the silhouette where armour would sit.
  form(ctx, s, ellipsePath(ctx, cx - halfW, top + s * 0.05, s * 0.105 * bulk, s * 0.085),
    lit(ctx, shade(color, 0.12), top, bot), { width: Math.max(1.2, s * 0.05) });
  form(ctx, s, ellipsePath(ctx, cx + halfW, top + s * 0.05, s * 0.105 * bulk, s * 0.085),
    lit(ctx, shade(color, 0.12), top, bot), { width: Math.max(1.2, s * 0.05) });

  head(ctx, s, cx, s * 0.27, s * 0.19, helm, color);

  if (crest) {
    form(ctx, s, () => {
      ctx.beginPath();
      ctx.moveTo(cx, s * 0.06);
      ctx.quadraticCurveTo(cx + s * 0.08, s * 0.14, cx, s * 0.22);
      ctx.quadraticCurveTo(cx - s * 0.08, s * 0.14, cx, s * 0.06);
      ctx.closePath();
    }, crest, { width: Math.max(1, s * 0.04) });
  }

  if (shield) {
    form(ctx, s, roundRectPath(ctx, cx - halfW * 1.75, s * 0.44, s * 0.17, s * 0.26, s * 0.05),
      lit(ctx, WOOD, s * 0.44, s * 0.7), { rim: 0.6 });
    ctx.fillStyle = alpha(GOLD, 0.85);
    ctx.beginPath();
    ctx.ellipse(cx - halfW * 1.75 + s * 0.085, s * 0.57, s * 0.032, s * 0.032, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  if (tool === 'hammer') {
    // Oversized on purpose. Weapons in this tradition are far bigger than a
    // person could really swing, because at the size a unit occupies on screen
    // the weapon is most of what distinguishes one trooper from another — a
    // correctly proportioned tool reads as a smudge beside the body.
    const hx = cx + halfW * 1.45;
    form(ctx, s, roundRectPath(ctx, hx - s * 0.03, s * 0.3, s * 0.06, s * 0.44, s * 0.025),
      WOOD, { width: Math.max(1, s * 0.045) });
    form(ctx, s, roundRectPath(ctx, hx - s * 0.13, s * 0.22, s * 0.26, s * 0.15, s * 0.03),
      lit(ctx, STEEL, s * 0.22, s * 0.37), { rim: 0.8 });
    ctx.fillStyle = 'rgba(20,16,12,0.45)';
    ctx.fillRect(hx - s * 0.13, s * 0.285, s * 0.26, s * 0.022);
  } else if (tool === 'bow') {
    ctx.strokeStyle = WOOD;
    ctx.lineWidth = Math.max(1.8, s * 0.07);
    ctx.beginPath();
    ctx.arc(cx + halfW * 1.3, s * 0.5, s * 0.27, -Math.PI * 0.46, Math.PI * 0.46);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(240,235,220,0.8)';
    ctx.lineWidth = Math.max(1, s * 0.02);
    ctx.beginPath();
    ctx.moveTo(cx + halfW * 1.3 + s * 0.25 * Math.cos(-Math.PI * 0.46), s * 0.5 + s * 0.27 * Math.sin(-Math.PI * 0.46));
    ctx.lineTo(cx + halfW * 1.3 + s * 0.25 * Math.cos(Math.PI * 0.46), s * 0.5 + s * 0.27 * Math.sin(Math.PI * 0.46));
    ctx.stroke();
  } else if (tool === 'blade') {
    const hx = cx + halfW * 1.5;
    // A broad, heavy blade with a crossguard, for the same reason the hammer is
    // outsized: the silhouette has to carry at a glance.
    form(ctx, s, () => {
      ctx.beginPath();
      ctx.moveTo(hx, s * 0.14);
      ctx.lineTo(hx + s * 0.085, s * 0.26);
      ctx.lineTo(hx + s * 0.06, s * 0.6);
      ctx.lineTo(hx - s * 0.06, s * 0.6);
      ctx.lineTo(hx - s * 0.085, s * 0.26);
      ctx.closePath();
    }, lit(ctx, STEEL, s * 0.14, s * 0.6), { width: Math.max(1, s * 0.045), rim: 0.95 });
    form(ctx, s, roundRectPath(ctx, hx - s * 0.12, s * 0.58, s * 0.24, s * 0.05, s * 0.02),
      lit(ctx, GOLD, s * 0.58, s * 0.63), { width: Math.max(1, s * 0.035) });
  }
}

// Armoured machine/beast: a chunky hull on treads, deliberately wider and
// lower than the figures so heavy units read as heavy at a glance.
function hull(ctx, s, color, opts = {}) {
  const { turret = true, spikes = false } = opts;
  const cx = s * 0.5;
  contactShadow(ctx, s, 0.38, 0.88);

  for (const dx of [-0.33, 0.33]) {
    form(ctx, s, roundRectPath(ctx, cx + dx * s - s * 0.07, s * 0.34, s * 0.14, s * 0.46, s * 0.05),
      lit(ctx, '#3a3630', s * 0.34, s * 0.8), { width: Math.max(1.2, s * 0.05) });
  }

  form(ctx, s, roundRectPath(ctx, cx - s * 0.28, s * 0.3, s * 0.56, s * 0.42, s * 0.08),
    lit(ctx, color, s * 0.3, s * 0.72), { rim: 0.8 });

  if (spikes) {
    ctx.fillStyle = shade(color, -0.5);
    for (const dx of [-0.18, 0, 0.18]) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * s - s * 0.04, s * 0.3);
      ctx.lineTo(cx + dx * s, s * 0.16);
      ctx.lineTo(cx + dx * s + s * 0.04, s * 0.3);
      ctx.closePath();
      ctx.fill();
    }
  }
  if (turret) {
    form(ctx, s, ellipsePath(ctx, cx, s * 0.46, s * 0.14, s * 0.12),
      lit(ctx, shade(color, 0.18), s * 0.34, s * 0.58), { rim: 0.9 });
    form(ctx, s, roundRectPath(ctx, cx - s * 0.035, s * 0.14, s * 0.07, s * 0.26, s * 0.03),
      lit(ctx, STEEL, s * 0.14, s * 0.4), { width: Math.max(1, s * 0.045) });
  }
}

const ROLE_SHAPES = {
  worker: (ctx, s, c) => humanoid(ctx, s, c, { tool: 'hammer', bulk: 0.95 }),
  infantry: (ctx, s, c) => humanoid(ctx, s, c, { helm: true, shield: true, tool: 'blade', bulk: 1.05 }),
  raider: (ctx, s, c) => humanoid(ctx, s, c, { helm: true, tool: 'blade', crest: '#b8422f', bulk: 1 }),
  fastStriker: (ctx, s, c) => humanoid(ctx, s, c, { helm: true, tool: 'blade', bulk: 0.9 }),
  ranged: (ctx, s, c) => humanoid(ctx, s, c, { tool: 'bow', crest: '#4f7f4a', bulk: 0.9 }),
  lightVehicle: (ctx, s, c) => hull(ctx, s, c, { turret: true }),
  heavyVehicle: (ctx, s, c) => hull(ctx, s, c, { turret: true, spikes: true }),
  heavyBeast: (ctx, s, c) => hull(ctx, s, c, { turret: false, spikes: true }),
  heavySiege: (ctx, s, c) => hull(ctx, s, c, { turret: true, spikes: true }),
  summon: (ctx, s, c) => {
    contactShadow(ctx, s, 0.22);
    ctx.globalAlpha = 0.8;
    const g = ctx.createRadialGradient(s * 0.5, s * 0.5, s * 0.05, s * 0.5, s * 0.5, s * 0.34);
    g.addColorStop(0, shade(c, 0.6));
    g.addColorStop(1, alpha(c, 0.15));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(s * 0.5, s * 0.52, s * 0.3, s * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  },
  hero: (ctx, s, c) => {
    // Heroes get a warm ground glow so they stand out in a crowd of their own
    // troops, which is the whole job of a hero sprite.
    const g = ctx.createRadialGradient(s * 0.5, s * 0.82, s * 0.02, s * 0.5, s * 0.82, s * 0.42);
    g.addColorStop(0, 'rgba(255,214,120,0.5)');
    g.addColorStop(1, 'rgba(255,214,120,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    humanoid(ctx, s, c, { helm: true, cape: true, tool: 'blade', crest: GOLD, bulk: 1.1 });
  },
};

export function getUnitSprite(role, color, sizePx) {
  const key = `u:${role}:${color}:${Math.round(sizePx)}`;
  return cached(key, sizePx, sizePx, (ctx, w) => (ROLE_SHAPES[role] || ROLE_SHAPES.infantry)(ctx, w, color));
}

// -------------------------------------------------------------- buildings ---

export function getBuildingSprite(isTownHall, color, wPx, hPx) {
  const key = `b:${isTownHall}:${color}:${Math.round(wPx)}:${Math.round(hPx)}`;
  return cached(key, wPx, hPx, (ctx, w, h) => {
    const s = Math.min(w, h);

    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.93, w * 0.42, h * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();

    // Stone footing, so the structure sits into the ground rather than on it.
    form(ctx, s, roundRectPath(ctx, w * 0.08, h * 0.52, w * 0.84, h * 0.4, s * 0.06),
      lit(ctx, '#6f6a60', h * 0.52, h * 0.92), { rim: 0.5 });

    // Timber wall in team colour, with the uprights showing. A flat panel reads
    // as plaster; banded timber reads as something built out of heavy stuff,
    // which is the character the reference art has everywhere.
    form(ctx, s, roundRectPath(ctx, w * 0.14, h * 0.34, w * 0.72, h * 0.34, s * 0.05),
      lit(ctx, color, h * 0.34, h * 0.68), { rim: 0.8 });
    ctx.save();
    roundRectPath(ctx, w * 0.14, h * 0.34, w * 0.72, h * 0.34, s * 0.05)();
    ctx.clip();
    ctx.fillStyle = 'rgba(40,26,14,0.4)';
    for (let i = 1; i < 5; i++) ctx.fillRect(w * (0.14 + i * 0.144), h * 0.34, w * 0.018, h * 0.34);
    ctx.fillRect(w * 0.14, h * 0.5, w * 0.72, h * 0.022); // mid rail
    ctx.restore();

    // Roof.
    form(ctx, s, () => {
      ctx.beginPath();
      ctx.moveTo(w * 0.5, h * 0.06);
      ctx.lineTo(w * 0.94, h * 0.4);
      ctx.lineTo(w * 0.06, h * 0.4);
      ctx.closePath();
    }, lit(ctx, '#8d3f31', h * 0.06, h * 0.4), { rim: 0.7 });

    // Iron spikes along the ridge, and stakes driven in at the footing. Rough
    // ironwork and a palisade are what make a structure read as fortified
    // rather than as a cottage.
    ctx.strokeStyle = 'rgba(14,11,9,0.75)';
    ctx.lineWidth = Math.max(1, s * 0.022);
    for (const t of [0.28, 0.5, 0.72]) {
      const rx = w * (0.06 + t * 0.88);
      const ry = h * (0.4 - Math.abs(t - 0.5) * 2 * 0.34);
      ctx.fillStyle = '#9aa3ad';
      ctx.beginPath();
      ctx.moveTo(rx - w * 0.022, ry);
      ctx.lineTo(rx, ry - h * 0.1);
      ctx.lineTo(rx + w * 0.022, ry);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    for (const t of [0.04, 0.2, 0.8, 0.96]) {
      const sx = w * t;
      ctx.fillStyle = '#5c4228';
      ctx.beginPath();
      ctx.moveTo(sx - w * 0.026, h * 0.95);
      ctx.lineTo(sx - w * 0.02, h * 0.62);
      ctx.lineTo(sx, h * 0.55);
      ctx.lineTo(sx + w * 0.02, h * 0.62);
      ctx.lineTo(sx + w * 0.026, h * 0.95);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Door and warm window light.
    form(ctx, s, roundRectPath(ctx, w * 0.42, h * 0.62, w * 0.16, h * 0.3, s * 0.04),
      lit(ctx, '#45301f', h * 0.62, h * 0.92), { width: Math.max(1, s * 0.04) });
    ctx.fillStyle = 'rgba(255,208,120,0.9)';
    for (const dx of [0.26, 0.64]) {
      ctx.fillRect(w * dx, h * 0.44, w * 0.1, h * 0.1);
    }
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1, s * 0.03);
    for (const dx of [0.26, 0.64]) {
      ctx.strokeRect(w * dx, h * 0.44, w * 0.1, h * 0.1);
    }

    if (isTownHall) {
      // Flanking towers and a banner mark the hall as the centre of the base.
      for (const dx of [0.03, 0.81]) {
        form(ctx, s, roundRectPath(ctx, w * dx, h * 0.3, w * 0.16, h * 0.62, s * 0.05),
          lit(ctx, '#7c766b', h * 0.3, h * 0.92), { rim: 0.6 });
        form(ctx, s, () => {
          ctx.beginPath();
          ctx.moveTo(w * (dx + 0.08), h * 0.14);
          ctx.lineTo(w * (dx + 0.19), h * 0.33);
          ctx.lineTo(w * (dx - 0.03), h * 0.33);
          ctx.closePath();
        }, lit(ctx, '#8d3f31', h * 0.14, h * 0.33), { width: Math.max(1, s * 0.04) });
      }
      ctx.strokeStyle = '#4a4138';
      ctx.lineWidth = Math.max(1, s * 0.03);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, h * 0.06);
      ctx.lineTo(w * 0.5, h * -0.02);
      ctx.stroke();
      form(ctx, s, () => {
        ctx.beginPath();
        ctx.moveTo(w * 0.5, h * 0.0);
        ctx.lineTo(w * 0.72, h * 0.05);
        ctx.lineTo(w * 0.5, h * 0.1);
        ctx.closePath();
      }, lit(ctx, color, 0, h * 0.1), { width: Math.max(1, s * 0.035) });
    }
  });
}

// ---------------------------------------------------------------- scenery ---

const RESOURCE_PALETTES = {
  materials: { rock: '#6b6358', inner: '#fff0b0', mid: '#e9bb3c', outer: '#a8731a' },
};

// A gold deposit: broken rock with ore showing through. The main mass stays at
// 0.46 of the sprite box because entities/ResourceNode.js derives the node's
// world radius from that, and harvesters are placed against it.
export function getResourceNodeSprite(resourceType, sizePx) {
  const pal = RESOURCE_PALETTES[resourceType] || RESOURCE_PALETTES.materials;
  const key = `r:${resourceType}:${Math.round(sizePx)}`;
  return cached(key, sizePx, sizePx, (ctx, s) => {
    const cx = s / 2, cy = s / 2, r = s * 0.46;

    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + r * 0.72, r * 0.9, r * 0.26, 0, 0, Math.PI * 2);
    ctx.fill();

    // Rocky mound.
    form(ctx, s, () => {
      ctx.beginPath();
      ctx.moveTo(cx - r, cy + r * 0.55);
      ctx.lineTo(cx - r * 0.72, cy - r * 0.35);
      ctx.lineTo(cx - r * 0.2, cy - r * 0.78);
      ctx.lineTo(cx + r * 0.45, cy - r * 0.6);
      ctx.lineTo(cx + r, cy + r * 0.2);
      ctx.lineTo(cx + r * 0.7, cy + r * 0.72);
      ctx.lineTo(cx - r * 0.6, cy + r * 0.78);
      ctx.closePath();
    }, lit(ctx, pal.rock, cy - r, cy + r), { rim: 0.6 });

    // Ore seam.
    const g = ctx.createRadialGradient(cx - r * 0.2, cy - r * 0.25, r * 0.05, cx, cy, r * 0.8);
    g.addColorStop(0, pal.inner);
    g.addColorStop(0.5, pal.mid);
    g.addColorStop(1, pal.outer);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.05, cy + r * 0.05, r * 0.52, r * 0.42, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(60,40,10,0.5)';
    ctx.lineWidth = Math.max(1, s * 0.015);
    ctx.stroke();

    // Nuggets catching the light.
    ctx.fillStyle = pal.inner;
    for (const [nx, ny, nr] of [[-0.22, -0.1, 0.1], [0.14, 0.12, 0.08], [0.02, -0.3, 0.06]]) {
      ctx.beginPath();
      ctx.ellipse(cx + r * nx, cy + r * ny, r * nr, r * nr * 0.8, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

const TREE_CANOPY_LAYOUTS = [
  [[0, -0.06, 0.3], [-0.2, 0.06, 0.22], [0.2, 0.05, 0.23], [0.02, 0.18, 0.2]],
  [[-0.04, -0.1, 0.27], [0.18, 0.0, 0.24], [-0.19, 0.04, 0.21], [0.0, 0.2, 0.22]],
];

export function getTreeSprite(sizePx, variant = 0) {
  const key = `t:${variant}:${Math.round(sizePx)}`;
  return cached(key, sizePx, sizePx, (ctx, s) => {
    const layout = TREE_CANOPY_LAYOUTS[variant % TREE_CANOPY_LAYOUTS.length];
    const cx = s / 2, cy = s * 0.38;

    ctx.fillStyle = 'rgba(10,20,8,0.32)';
    ctx.beginPath();
    ctx.ellipse(cx, s * 0.93, s * 0.24, s * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();

    form(ctx, s, roundRectPath(ctx, cx - s * 0.07, s * 0.6, s * 0.14, s * 0.34, s * 0.03),
      lit(ctx, '#6b4a2a', s * 0.6, s * 0.94), { width: Math.max(1, s * 0.04) });

    // One dark silhouette under the blobs gives a clean outline with no seams
    // between them, then each blob is lit from the top-left.
    ctx.fillStyle = '#1b3f1e';
    for (const [dx, dy, r] of layout) {
      ctx.beginPath();
      ctx.ellipse(cx + dx * s, cy + dy * s, r * s * 1.1, r * s * 1.05, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const [dx, dy, r] of layout) {
      const bx = cx + dx * s, by = cy + dy * s;
      const g = ctx.createRadialGradient(bx - r * s * 0.4, by - r * s * 0.5, r * s * 0.1, bx, by, r * s);
      g.addColorStop(0, '#5e9a4a');
      g.addColorStop(0.55, '#3f7a35');
      g.addColorStop(1, '#2c5a27');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(bx, by, r * s, r * s * 0.95, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}
