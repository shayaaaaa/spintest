import { Terrain } from '../../world/Map.js';
import { getTreeSprite } from '../sprites/ShapeSprites.js';
import { TREE_FALL_SECONDS } from '../../systems/ResourceNodeSystem.js';

// Terrain is painted once into an offscreen canvas and then blitted, rather
// than filled tile by tile every frame. The map never changes, so there is no
// reason to repaint it — and doing it once buys enough budget to give the
// ground actual texture instead of a flat colour per tile, which is most of
// why a field of solid green reads as unfinished.
const TILE_PX = 32;

// Where the trunk meets the ground, as a fraction of the sprite box.
const TREE_FOOT = 0.88;

const TERRAIN_PALETTE = {
  [Terrain.GRASS]: { base: '#457532', dark: '#294a20', light: '#7aa844' },
  [Terrain.DIRT]: { base: '#7b5a39', dark: '#5d422a', light: '#977049' },
  [Terrain.WATER]: { base: '#2c5f8a', dark: '#1b3f60', light: '#4e8cba' },
  [Terrain.CLIFF]: { base: '#625c55', dark: '#443f3a', light: '#837b71' },
};

// Blends two hex colours, for the intermediate tones in a terrain transition.
function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const c = (sh) => {
    const ca = (pa >> sh) & 255, cb = (pb >> sh) & 255;
    return Math.round(ca + (cb - ca) * t);
  };
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}

// Deterministic value noise, so the ground looks varied but is identical every
// run and every repaint.
function noise(tx, ty, salt = 0) {
  const n = Math.sin((tx * 127.1 + ty * 311.7 + salt * 74.7)) * 43758.5453;
  return n - Math.floor(n);
}

function paintTile(ctx, map, tx, ty, type) {
  const pal = TERRAIN_PALETTE[type] || TERRAIN_PALETTE[Terrain.GRASS];
  const x = tx * TILE_PX, y = ty * TILE_PX;

  ctx.globalAlpha = 1;
  ctx.fillStyle = pal.base;
  ctx.fillRect(x, y, TILE_PX, TILE_PX);

  // Where two terrain types meet, grade between them rather than switching
  // straight across: a broad faint band of a tone mixed halfway between the
  // two, then a tighter band of the neighbour's own colour right at the seam.
  // Terrain guides for this genre make the same point about ground cover —
  // tall grass butting directly against bare dirt looks wrong, and the fix is
  // to step through intermediate tones rather than cut between them.
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let i = 0; i < sides.length; i++) {
    const [dx, dy] = sides[i];
    const nType = map.terrainAt(tx + dx, ty + dy);
    if (nType === type) continue;
    const nPal = TERRAIN_PALETTE[nType] || TERRAIN_PALETTE[Terrain.GRASS];
    const steps = [
      { color: mix(pal.base, nPal.base, 0.45), inset: 0.34, a: 0.5, spread: 0.26, salt: i * 7 },
      { color: nPal.base, inset: 0.1, a: 0.62, spread: 0.18, salt: i * 7 + 97 },
    ];
    for (const st of steps) {
      ctx.fillStyle = st.color;
      ctx.globalAlpha = st.a;
      for (let k = 0; k < 6; k++) {
        const t = (k + 0.5) / 6;
        const r = TILE_PX * (st.spread + noise(tx, ty, st.salt + k) * 0.18);
        // Sit the blob in from the shared edge by the step's inset, so the
        // mixed tone lies behind the neighbour's colour rather than beside it.
        const px = x + (dx === 0 ? TILE_PX * t : dx > 0 ? TILE_PX * (1 - st.inset) : TILE_PX * st.inset);
        const py = y + (dy === 0 ? TILE_PX * t : dy > 0 ? TILE_PX * (1 - st.inset) : TILE_PX * st.inset);
        ctx.beginPath();
        ctx.ellipse(px, py, r, r, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;

}

// Surface detail: tufts on grass, grit on dirt, ripples on water. Drawn after
// the variation pass so the texture sits on top of the shading, not under it.
function paintDetail(ctx, map, tx, ty, type) {
  const pal = TERRAIN_PALETTE[type] || TERRAIN_PALETTE[Terrain.GRASS];
  const x = tx * TILE_PX, y = ty * TILE_PX;
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (type === Terrain.GRASS) {
    for (let k = 0; k < 6; k++) {
      const px = x + noise(tx, ty, k + 11) * TILE_PX;
      const py = y + noise(tx, ty, k + 29) * TILE_PX;
      ctx.strokeStyle = noise(tx, ty, k + 3) > 0.5 ? pal.light : pal.dark;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + 1.5, py - 3.5);
      ctx.stroke();
    }
  } else if (type === Terrain.DIRT) {
    for (let k = 0; k < 5; k++) {
      ctx.fillStyle = noise(tx, ty, k + 5) > 0.5 ? pal.dark : pal.light;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.ellipse(x + noise(tx, ty, k + 13) * TILE_PX, y + noise(tx, ty, k + 23) * TILE_PX,
        1.6, 1.2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (type === Terrain.WATER) {
    // Deeper toward the middle of the body, lighter where it meets land.
    const openSides = sides.filter(([dx, dy]) => map.terrainAt(tx + dx, ty + dy) === Terrain.WATER).length;
    if (openSides === 4) {
      ctx.fillStyle = pal.dark;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(x, y, TILE_PX, TILE_PX);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = 'rgba(210,235,255,0.22)';
    ctx.lineWidth = 1.3;
    for (let k = 0; k < 2; k++) {
      const py = y + (0.3 + k * 0.4) * TILE_PX + noise(tx, ty, k + 17) * 5;
      ctx.beginPath();
      ctx.moveTo(x + 4, py);
      ctx.quadraticCurveTo(x + TILE_PX * 0.5, py - 2.5, x + TILE_PX - 4, py);
      ctx.stroke();
    }
  } else if (type === Terrain.CLIFF) {
    ctx.strokeStyle = pal.dark;
    ctx.lineWidth = 1.4;
    for (let k = 0; k < 3; k++) {
      const px = x + noise(tx, ty, k + 31) * TILE_PX;
      ctx.beginPath();
      ctx.moveTo(px, y);
      ctx.lineTo(px + 4, y + TILE_PX);
      ctx.stroke();
    }
  }
}

// Large soft patches of lighter and darker ground, scattered without regard to
// the tile grid. Varying brightness per tile instead draws a checkerboard: the
// eye picks out the square edges immediately and the ground reads as tiles
// rather than as a field.
function paintVariation(ctx, map) {
  const step = TILE_PX * 2.2;
  for (let py = -step; py < map.height * TILE_PX + step; py += step) {
    for (let px = -step; px < map.width * TILE_PX + step; px += step) {
      const jx = px + (noise(px, py, 2) - 0.5) * step * 1.3;
      const jy = py + (noise(px, py, 5) - 0.5) * step * 1.3;
      const type = map.terrainAt(Math.floor(jx / TILE_PX), Math.floor(jy / TILE_PX));
      const pal = TERRAIN_PALETTE[type] || TERRAIN_PALETTE[Terrain.GRASS];
      const r = step * (0.7 + noise(px, py, 8) * 0.9);
      const g = ctx.createRadialGradient(jx, jy, 0, jx, jy, r);
      const tone = noise(px, py, 12) > 0.5 ? pal.light : pal.dark;
      g.addColorStop(0, tone);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.24 + noise(px, py, 15) * 0.2;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(jx, jy, r, r * (0.7 + noise(px, py, 19) * 0.5), noise(px, py, 21) * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}


// Worn patches and scattered scenery, painted into the cached terrain canvas.
//
// Reference shots of this genre are striking for how little bare ground they
// contain: paths wear through the grass, rocks and scrub break up the open
// stretches, and almost nowhere is one flat colour. An empty field is the
// single clearest sign of an unfinished-looking map. All of this is decoration
// baked into the same canvas, so it is free every frame and — unlike real
// terrain types — it never affects what units can walk over.
function paintGroundFeatures(ctx, map) {
  const step = TILE_PX * 5;
  for (let py = 0; py < map.height * TILE_PX; py += step) {
    for (let px = 0; px < map.width * TILE_PX; px += step) {
      if (noise(px, py, 41) > 0.45) continue;
      const cx = px + noise(px, py, 43) * step;
      const cy = py + noise(px, py, 47) * step;
      if (map.terrainAt(Math.floor(cx / TILE_PX), Math.floor(cy / TILE_PX)) !== Terrain.GRASS) continue;
      // A worn patch is a cluster of overlapping blobs, so its outline is
      // irregular rather than a circle sitting on the grass.
      const pal = TERRAIN_PALETTE[Terrain.DIRT];
      ctx.globalAlpha = 0.45 + noise(px, py, 53) * 0.25;
      ctx.fillStyle = mix(pal.base, TERRAIN_PALETTE[Terrain.GRASS].dark, 0.2);
      const lobes = 3 + Math.floor(noise(px, py, 59) * 3);
      for (let k = 0; k < lobes; k++) {
        const a = (k / lobes) * Math.PI * 2 + noise(px, py, 61 + k) * 2;
        const d = TILE_PX * (0.3 + noise(px, py, 67 + k) * 0.8);
        const r = TILE_PX * (0.5 + noise(px, py, 71 + k) * 0.7);
        ctx.beginPath();
        ctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r, r * 0.8, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
}

function paintDoodads(ctx, map) {
  const step = TILE_PX * 2.4;
  for (let py = 0; py < map.height * TILE_PX; py += step) {
    for (let px = 0; px < map.width * TILE_PX; px += step) {
      const roll = noise(px, py, 83);
      if (roll > 0.6) continue;
      const cx = px + noise(px, py, 89) * step;
      const cy = py + noise(px, py, 97) * step;
      const type = map.terrainAt(Math.floor(cx / TILE_PX), Math.floor(cy / TILE_PX));
      if (type !== Terrain.GRASS && type !== Terrain.DIRT) continue;

      ctx.fillStyle = 'rgba(0,0,0,0.26)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + TILE_PX * 0.12, TILE_PX * 0.2, TILE_PX * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();

      if (roll < 0.22) {
        // Rock: a couple of angular facets, lit from the top-left like
        // everything else so it sits in the same world as the sprites.
        const r = TILE_PX * (0.17 + noise(px, py, 101) * 0.14);
        ctx.beginPath();
        ctx.moveTo(cx - r, cy + r * 0.5);
        ctx.lineTo(cx - r * 0.6, cy - r * 0.6);
        ctx.lineTo(cx + r * 0.3, cy - r * 0.8);
        ctx.lineTo(cx + r, cy + r * 0.2);
        ctx.closePath();
        ctx.fillStyle = '#6d675d';
        ctx.fill();
        ctx.strokeStyle = 'rgba(14,11,9,0.6)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#8b8378';
        ctx.beginPath();
        ctx.moveTo(cx - r * 0.6, cy - r * 0.6);
        ctx.lineTo(cx + r * 0.3, cy - r * 0.8);
        ctx.lineTo(cx + r * 0.1, cy - r * 0.1);
        ctx.closePath();
        ctx.fill();
      } else {
        // Scrub: a few overlapping dark-green lumps.
        const r = TILE_PX * (0.13 + noise(px, py, 103) * 0.1);
        for (const [dx, dy, m] of [[-0.6, 0.1, 0.9], [0.6, 0.12, 0.85], [0, -0.35, 1]]) {
          ctx.fillStyle = dy < 0 ? '#4d8438' : '#35632a';
          ctx.beginPath();
          ctx.ellipse(cx + dx * r, cy + dy * r, r * m, r * m * 0.85, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  ctx.globalAlpha = 1;
}

const terrainCache = new WeakMap();

function terrainCanvasFor(map) {
  const hit = terrainCache.get(map);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = map.width * TILE_PX;
  canvas.height = map.height * TILE_PX;
  const ctx = canvas.getContext('2d');
  for (let ty = 0; ty < map.height; ty++) {
    for (let tx = 0; tx < map.width; tx++) {
      paintTile(ctx, map, tx, ty, map.terrainAt(tx, ty));
    }
  }
  paintVariation(ctx, map);
  paintGroundFeatures(ctx, map);
  for (let ty = 0; ty < map.height; ty++) {
    for (let tx = 0; tx < map.width; tx++) {
      paintDetail(ctx, map, tx, ty, map.terrainAt(tx, ty));
    }
  }
  paintDoodads(ctx, map);
  terrainCache.set(map, canvas);
  return canvas;
}

export function drawTerrain(ctx2d, camera, map, time = 0) {
  const rect = camera.visibleRect(1);
  const minTx = Math.max(0, Math.floor(rect.minX));
  const maxTx = Math.min(map.width - 1, Math.ceil(rect.maxX));
  const minTy = Math.max(0, Math.floor(rect.minY));
  const maxTy = Math.min(map.height - 1, Math.ceil(rect.maxY));
  const ppt = camera.pixelsPerTile;

  ctx2d.fillStyle = '#0d1116';
  ctx2d.fillRect(0, 0, camera.viewportWidth, camera.viewportHeight);

  if (maxTx >= minTx && maxTy >= minTy) {
    const tiles = terrainCanvasFor(map);
    const p = camera.worldToScreen(minTx, minTy);
    const tw = maxTx - minTx + 1, th = maxTy - minTy + 1;
    // Height uses the ground scale: the floor is foreshortened.
    ctx2d.drawImage(tiles,
      minTx * TILE_PX, minTy * TILE_PX, tw * TILE_PX, th * TILE_PX,
      p.x, p.y, tw * ppt, th * camera.pixelsPerTileY);
  }

  drawTrees(ctx2d, camera, map, minTx, maxTx, minTy, maxTy, time);
}

// A tree that has been worked out topples and rots away over
// TREE_FALL_SECONDS. It goes over during the first stretch and then lies there
// fading, rather than doing both at once — a tree that dissolved while still
// upright would read as a rendering glitch instead of a tree coming down.
const FALL_PORTION = 0.45;  // of the total time spent toppling
const FADE_START = 0.5;     // fading begins halfway through
const FALLEN_ANGLE = 1.45;  // radians: flat on the ground, near enough

function felledTransform(tree, time) {
  const elapsed = time - tree.felledAt;
  const t = Math.max(0, Math.min(1, elapsed / TREE_FALL_SECONDS));
  // Squared, so it tips slowly at first and comes down fastest at the end —
  // the way something heavy pivoting on its base actually goes over.
  const fall = Math.min(1, t / FALL_PORTION);
  const angle = FALLEN_ANGLE * fall * fall;
  const alpha = t < FADE_START ? 1 : 1 - (t - FADE_START) / (1 - FADE_START);
  // Deterministic per tree, so a stand of them doesn't all drop the same way.
  const dir = ((tree.x * 3 + tree.y * 5) % 2) === 0 ? 1 : -1;
  return { angle: angle * dir, alpha: Math.max(0, alpha) };
}

function drawTrees(ctx2d, camera, map, minTx, maxTx, minTy, maxTy, time) {
  if (!map.trees || map.trees.length === 0) return;
  const size = camera.pixelsPerTile * 1.4;
  for (const tree of map.trees) {
    if (tree.x < minTx - 1 || tree.x > maxTx + 1 || tree.y < minTy - 1 || tree.y > maxTy + 1) continue;
    const variant = (tree.x * 7 + tree.y * 13) % 2;
    const sprite = getTreeSprite(size, variant);
    const p = camera.worldToScreen(tree.x + 0.5, tree.y + 0.5);

    if (tree.felledAt === undefined) {
      // Anchored by the foot of the trunk, so the tree rises out of the spot it
      // occupies instead of being centred on it — what makes it look planted
      // once the ground is foreshortened.
      ctx2d.drawImage(sprite, p.x - sprite.width / 2, p.y - size * TREE_FOOT);
      continue;
    }

    // Pivot about the foot of the trunk rather than the sprite's middle, so it
    // swings over like a felled trunk instead of spinning on the spot.
    const { angle, alpha } = felledTransform(tree, time);
    const pivotY = p.y;
    ctx2d.save();
    ctx2d.globalAlpha = alpha;
    ctx2d.translate(p.x, pivotY);
    ctx2d.rotate(angle);
    ctx2d.drawImage(sprite, -size / 2, -size * 0.94);
    ctx2d.restore();
    ctx2d.globalAlpha = 1;
  }
}
