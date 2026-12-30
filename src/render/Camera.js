import { TILE_SIZE } from '../world/Grid.js';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;

// The ground plane is drawn compressed vertically, which reads as a camera
// tilted down toward the horizon rather than hanging directly overhead. Sprites
// are *not* compressed to match — they keep their full height and stand up out
// of the ground — and that difference between a foreshortened floor and upright
// figures is what sells the angle. Because worldToScreen and screenToWorld are
// the one place the projection lives, applying it here carries it to picking,
// drag-select and every layer without them needing to know.
const GROUND_TILT = 0.7;

// Camera state in world (tile) units. worldToScreen/screenToWorld are the
// single source of truth used by both rendering and input mapping.
export class Camera {
  constructor(viewportWidth, viewportHeight) {
    this.x = 0; // world-space center, in tiles
    this.y = 0;
    this.zoom = 1;
    this.viewportWidth = viewportWidth;
    this.viewportHeight = viewportHeight;
    this.mapWidth = Infinity;
    this.mapHeight = Infinity;
  }

  resize(w, h) {
    this.viewportWidth = w;
    this.viewportHeight = h;
  }

  setBounds(mapWidth, mapHeight) {
    this.mapWidth = mapWidth;
    this.mapHeight = mapHeight;
  }

  get pixelsPerTile() {
    return TILE_SIZE * this.zoom;
  }

  // Vertical scale of the ground plane. Anything measuring a distance *along
  // the ground* on screen uses this; anything measuring the height of a thing
  // standing on it uses pixelsPerTile.
  get pixelsPerTileY() {
    return TILE_SIZE * this.zoom * GROUND_TILT;
  }

  get groundTilt() {
    return GROUND_TILT;
  }

  worldToScreen(wx, wy) {
    const ppt = this.pixelsPerTile;
    return {
      x: (wx - this.x) * ppt + this.viewportWidth / 2,
      y: (wy - this.y) * this.pixelsPerTileY + this.viewportHeight / 2,
    };
  }

  screenToWorld(sx, sy) {
    const ppt = this.pixelsPerTile;
    return {
      x: (sx - this.viewportWidth / 2) / ppt + this.x,
      y: (sy - this.viewportHeight / 2) / this.pixelsPerTileY + this.y,
    };
  }

  pan(dxWorld, dyWorld) {
    this.x += dxWorld;
    this.y += dyWorld;
    this.clamp();
  }

  panPixels(dxPx, dyPx) {
    this.pan(-dxPx / this.pixelsPerTile, -dyPx / this.pixelsPerTileY);
  }

  // Zoom while keeping the world point currently under (screenX, screenY) fixed.
  zoomAt(screenX, screenY, factor) {
    const before = this.screenToWorld(screenX, screenY);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    const after = this.screenToWorld(screenX, screenY);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
    this.clamp();
  }

  clamp() {
    if (!isFinite(this.mapWidth)) return;
    const halfW = this.viewportWidth / 2 / this.pixelsPerTile;
    const halfH = this.viewportHeight / 2 / this.pixelsPerTileY;
    this.x = Math.min(Math.max(this.x, halfW), Math.max(this.mapWidth - halfW, halfW));
    this.y = Math.min(Math.max(this.y, halfH), Math.max(this.mapHeight - halfH, halfH));
  }

  // Visible world-space rect, with a small margin for culling.
  visibleRect(margin = 2) {
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(this.viewportWidth, this.viewportHeight);
    return { minX: tl.x - margin, minY: tl.y - margin, maxX: br.x + margin, maxY: br.y + margin };
  }
}
