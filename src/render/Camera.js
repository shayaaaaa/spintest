const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.2;
const TILE_PX = 44;               // CSS pixels per tile at zoom 1, mid-screen
const FOV = 40 * Math.PI / 180;   // vertical, on a landscape screen
const PITCH = 56 * Math.PI / 180; // how far the view looks down

// The view of the battlefield: a perspective camera tilted down at a point on
// the ground. World x,y are map tiles; heights go up. All picking goes through
// project() and screenToWorld(), so nothing else needs to know the projection.
export class Camera {
  constructor(viewportWidth, viewportHeight) {
    this.x = 0; this.y = 0; // the ground point in the middle of the view
    this.zoom = 1;
    this.mapWidth = Infinity; this.mapHeight = Infinity;
    this.shakeX = 0; this.shakeY = 0;
    this.setView(0, 0, viewportWidth, viewportHeight);
  }

  // The part of the screen the battlefield shows through, in CSS pixels.
  setView(left, top, width, height) {
    this.left = left; this.top = top;
    this.viewportWidth = Math.max(1, width); this.viewportHeight = Math.max(1, height);
    // Tall screens take a narrower lens, or the far edge would shrink to nothing.
    this.fov = 2 * Math.atan(Math.tan(FOV / 2) * Math.min(1.25, Math.max(0.8, this.viewportHeight / 420)));
  }

  setBounds(mapWidth, mapHeight) { this.mapWidth = mapWidth; this.mapHeight = mapHeight; }

  get pixelsPerTile() { return TILE_PX * this.zoom; }
  get pitch() { return PITCH; }
  get focal() { return this.viewportHeight / 2 / Math.tan(this.fov / 2); }
  get distance() { return this.focal / this.pixelsPerTile; }

  // Where a point `h` tiles above the ground appears, in CSS pixels, with how
  // many pixels one tile spans at that depth.
  project(wx, wy, h = 0) {
    const s = Math.sin(PITCH), c = Math.cos(PITCH);
    const dx = wx - this.x, dy = wy - this.y;
    const depth = Math.max(0.1, this.distance - dy * c - h * s);
    const up = h * c - dy * s;
    const k = this.focal / depth;
    return { x: this.left + this.viewportWidth / 2 + dx * k, y: this.top + this.viewportHeight / 2 - up * k, scale: k };
  }

  worldToScreen(wx, wy) { return this.project(wx, wy, 0); }

  screenToWorld(sx, sy) {
    const s = Math.sin(PITCH), c = Math.cos(PITCH), f = this.focal;
    const px = (sx - this.left - this.viewportWidth / 2) / f;
    const py = -(sy - this.top - this.viewportHeight / 2) / f;
    // Ray from the eye, met with the ground plane.
    const drop = Math.max(0.05, s - py * c);
    const t = this.distance * s / drop;
    return { x: this.x + px * t, y: this.y + this.distance * c - (c + py * s) * t };
  }

  pan(dx, dy) { this.x += dx; this.y += dy; this.clamp(); }

  // Keeps the ground under the finger while dragging.
  panPixels(dxPx, dyPx, atX = this.left + this.viewportWidth / 2, atY = this.top + this.viewportHeight / 2) {
    const a = this.screenToWorld(atX - dxPx, atY - dyPx), b = this.screenToWorld(atX, atY);
    this.pan(a.x - b.x, a.y - b.y);
  }

  zoomAt(screenX, screenY, factor) {
    const before = this.screenToWorld(screenX, screenY);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    const after = this.screenToWorld(screenX, screenY);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
    this.clamp();
  }

  // The middle of the view may go anywhere a thumb could want to reach, a
  // little short of the map edge.
  clamp() {
    if (!isFinite(this.mapWidth)) return;
    const mx = Math.min(this.mapWidth / 2, this.viewportWidth / 2 / this.pixelsPerTile - 2.5);
    const my = Math.min(this.mapHeight / 2, this.viewportHeight / 2 / this.pixelsPerTile / Math.sin(PITCH) - 2.5);
    this.x = Math.min(Math.max(this.x, Math.max(1, mx)), this.mapWidth - Math.max(1, mx));
    this.y = Math.min(Math.max(this.y, Math.max(1, my)), this.mapHeight - Math.max(1, my));
  }

  // The four ground corners of the view, clockwise from top left.
  corners() {
    const l = this.left, t = this.top, r = l + this.viewportWidth, b = t + this.viewportHeight;
    return [this.screenToWorld(l, t), this.screenToWorld(r, t), this.screenToWorld(r, b), this.screenToWorld(l, b)];
  }

  visibleRect(margin = 2) {
    const c = this.corners();
    return {
      minX: Math.min(c[0].x, c[3].x) - margin, maxX: Math.max(c[1].x, c[2].x) + margin,
      minY: c[0].y - margin, maxY: c[2].y + margin,
    };
  }
}
