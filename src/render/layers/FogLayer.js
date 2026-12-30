import { Visibility } from '../../world/FogOfWar.js';

// The fog is painted one pixel per tile into a small offscreen buffer and then
// blitted up to screen size with smoothing on. Filling tile-sized rectangles
// directly gives the unexplored edge a hard staircase of black squares; letting
// the upscale interpolate turns the same data into a soft frontier for almost
// nothing, and keeps the cost proportional to tiles rather than pixels.
let buffer = null;
let bufferCtx = null;

function ensureBuffer(w, h) {
  if (!buffer) {
    buffer = document.createElement('canvas');
    bufferCtx = buffer.getContext('2d');
  }
  if (buffer.width !== w || buffer.height !== h) {
    buffer.width = w;
    buffer.height = h;
  }
  return bufferCtx;
}

export function drawFog(ctx2d, camera, fog) {
  if (!fog) return;
  const rect = camera.visibleRect(1);
  const minTx = Math.max(0, Math.floor(rect.minX));
  const maxTx = Math.min(fog.width - 1, Math.ceil(rect.maxX));
  const minTy = Math.max(0, Math.floor(rect.minY));
  const maxTy = Math.min(fog.height - 1, Math.ceil(rect.maxY));
  if (maxTx < minTx || maxTy < minTy) return;

  const w = maxTx - minTx + 1, h = maxTy - minTy + 1;
  const bctx = ensureBuffer(w, h);
  const img = bctx.createImageData(w, h);
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const v = fog.at(tx, ty);
      const i = ((ty - minTy) * w + (tx - minTx)) * 4;
      img.data[i] = 3; img.data[i + 1] = 5; img.data[i + 2] = 8;
      // Explored but out of sight stays dim rather than black, so the player
      // can still read the terrain they have already scouted.
      img.data[i + 3] = v === Visibility.VISIBLE ? 0 : v === Visibility.HIDDEN ? 242 : 130;
    }
  }
  bctx.putImageData(img, 0, 0);

  const p = camera.worldToScreen(minTx, minTy);
  const ppt = camera.pixelsPerTile;
  const smoothing = ctx2d.imageSmoothingEnabled;
  ctx2d.imageSmoothingEnabled = true;
  // Overdraw by half a tile so the interpolated edge doesn't reveal a seam of
  // unfogged ground at the border of the drawn range.
  const pptY = camera.pixelsPerTileY;
  ctx2d.drawImage(buffer, p.x - ppt * 0.5, p.y - pptY * 0.5, (w + 1) * ppt, (h + 1) * pptY);
  ctx2d.imageSmoothingEnabled = smoothing;
}

export function tileVisibility(fog, wx, wy) {
  if (!fog) return Visibility.VISIBLE;
  return fog.at(Math.floor(wx), Math.floor(wy));
}
