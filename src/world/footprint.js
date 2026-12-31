// Geometry of the ground a building takes up.

// The tiles a building blocks. Not simply its centre plus or minus half its
// size: an odd-sized building placed on a whole-number centre sits half a tile
// off the grid, and what a unit can stand next to is the blocked tiles.
export function blockedRect(building) {
  const { w, h } = building.footprint;
  const left = Math.round(building.x - w / 2), top = Math.round(building.y - h / 2);
  return { left, top, right: left + w, bottom: top + h };
}

// From a point to the nearest edge of the building.
export function distanceToBuilding(x, y, building) {
  return distanceToRect(x, y, blockedRect(building));
}

function distanceToRect(x, y, r) {
  return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
}

// Ground kept clear around a gold mine. A wall right up against one pens in
// whoever is digging there.
const MINE_ROOM = 2;

// Why nothing can go up on these tiles: 'blocked', 'mine', or null if it can.
export function siteProblem(ctx, left, top, { w, h }) {
  for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) if (!ctx.map.grid.isWalkable(x, y)) return 'blocked';
  const rect = { left, top, right: left + w, bottom: top + h };
  for (const n of ctx.store.resourceNodes) {
    if (n.resourceType !== 'lumber' && n.amount > 0 && distanceToRect(n.x, n.y, rect) < MINE_ROOM) return 'mine';
  }
  // Everyone else steps off a new site; a ballista can't.
  for (const u of ctx.store.all) if (u.kind === 'unit' && u.speed <= 0 && u.hp > 0 && distanceToRect(u.x, u.y, rect) < u.bodyRadius) return 'blocked';
  return null;
}

// A place beside the building for `unit` to walk to: the closest free tile on
// the ring around it, steering clear of ones others are already making for.
// Sending everyone at the centre resolves to one shared substitute tile, and a
// whole crowd jams up against a single wall.
export function spotBeside(ctx, unit, building, headingThere) {
  const { left, top, right, bottom } = blockedRect(building);
  const claimed = new Map();
  for (const other of ctx.store.unitsOf(unit.ownerId)) {
    const at = other === unit ? null : headingThere(other);
    if (!at) continue;
    const key = `${Math.floor(at.x)},${Math.floor(at.y)}`;
    claimed.set(key, (claimed.get(key) || 0) + 1);
  }
  let best = null, bestCost = Infinity;
  for (let ty = top - 1; ty <= bottom; ty++) {
    for (let tx = left - 1; tx <= right; tx++) {
      const onRing = tx < left || tx >= right || ty < top || ty >= bottom;
      if (!onRing || !ctx.map.grid.isWalkable(tx, ty)) continue;
      const cost = Math.hypot(tx + 0.5 - unit.x, ty + 0.5 - unit.y) + 4 * (claimed.get(`${tx},${ty}`) || 0);
      if (cost < bestCost) { bestCost = cost; best = { x: tx + 0.5, y: ty + 0.5 }; }
    }
  }
  return best || { x: building.x, y: building.y };
}
