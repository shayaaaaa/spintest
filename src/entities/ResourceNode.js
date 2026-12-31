import { Transform } from './components.js';

// Display names for map-placed (neutral) resource nodes — not race-specific,
// since the node itself isn't owned by any player.
const RESOURCE_NODE_NAMES = { materials: 'Gold Mine', lumber: 'Tree' };

// How big each kind of node is drawn, as a radius in tiles. This is the single
// source of truth for a node's size: the renderer sizes its sprite from it,
// tapping uses it as the hit radius, and harvesters stand against it. Those
// three were independent numbers before and had drifted apart — a gold mine was
// drawn 0.69 across from its middle while its harvester stood 1.5 out, so the
// worker sat half a tile clear of the thing it was supposed to be mining.
const NODE_RADIUS = {
  materials: 1.0,  // gold mines: chunky enough to read as a deposit worked at
  lumber: 0.5,     // matches the tree canopy TerrainLayer already draws here
};
const DEFAULT_NODE_RADIUS = 0.7;

export function nodeRadiusOf(resourceType) {
  return NODE_RADIUS[resourceType] ?? DEFAULT_NODE_RADIUS;
}

// How much a worker brings back per trip, by resource. Gold comes in bigger
// loads than wood, so a mine pays out faster per round trip than a tree does
// — a worker's own cargoCapacity still caps it, so a unit that can carry less
// than this carries less.
const CARRY_PER_LOAD = { materials: 10, lumber: 5 };

export function carryPerLoad(node, unit) {
  return Math.min(unit.cargoCapacity, CARRY_PER_LOAD[node.resourceType] ?? unit.cargoCapacity);
}

// Distance from the node's edge out to the harvester's centre. A worker's body
// reaches 0.27 from its middle, so a slightly smaller value than that leaves
// the two just touching rather than apart — a worker should look like it is
// actually working the deposit it stands at.
const HARVEST_CONTACT_GAP = 0.22;
// Workers waiting for a slot stand in an actual single-file line trailing
// away from the node, like a checkout queue, instead of scattered around a
// ring — see queueLinePoint. LINE_START clears the harvest ring; LINE_SPACING
// (matching FORMATION_SPACING already used for group-move spacing in
// InputMapper.js) keeps consecutive line spots outside separation range.
// A straight line's positions are index*spacing apart, so unlike any ring
// arrangement, two positions can never end up coincidentally close —
// spacing between them only ever grows with index, never shrinks.
// Must clear the harvest position by at least one unit diameter: the
// harvest slot and the first queue spot are placed on independent angles, so
// when those angles happen to line up the two workers sit exactly
// LINE_START_DISTANCE minus that harvest radius apart. At the old 2.0 the gap was
// 0.5 — closer than the sprites are wide, i.e. the harvester and the worker
// first in line drawn on top of each other, depending purely on where the
// node sat relative to the Townhall.
const LINE_START_DISTANCE = 2.4;
const LINE_SPACING = 0.9;

// Finite harvestable node with a max concurrent-harvester slot count —
// prevents workers stacking on one node and creates expansion pressure.
export function createResourceNode(store, { resourceType, amount, x, y, maxHarvesters = 3 }) {
  const entity = {
    kind: 'resourceNode',
    resourceType, // 'materials' | 'lumber'
    name: RESOURCE_NODE_NAMES[resourceType] || 'Resource',
    amount,
    maxAmount: amount,
    maxHarvesters,
    radius: nodeRadiusOf(resourceType),
    harvesterIds: new Set(),
    harvestSlots: new Array(maxHarvesters).fill(null), // slot index -> unit id
    waitQueue: [], // unit ids waiting for a free slot, FIFO (first arrived, first served)
    queueLineAngle: null, // direction the wait line trails in — set when the first worker joins an empty queue, cleared when it empties
    queuePlaces: null,    // resolved, walkable standing places along that line (see queueLinePoint)
    queueProbe: 0,
    lastPromotedId: null, // worker most recently promoted out of the queue (see walkToLineSpot)
    ...Transform(x, y),
  };
  return store.add(entity);
}

export function canHarvest(node) {
  return node.amount > 0 && node.harvesterIds.size < node.maxHarvesters;
}

// Where an active harvester in `slotIndex` stands: right against the node's
// edge, spread evenly around it when a node allows more than one at a time.
export function harvestSlotPoint(node, slotIndex) {
  const angle = (slotIndex / node.maxHarvesters) * Math.PI * 2;
  const r = (node.radius ?? DEFAULT_NODE_RADIUS) + HARVEST_CONTACT_GAP;
  return { x: node.x + Math.cos(angle) * r, y: node.y + Math.sin(angle) * r };
}

// Trees grow in dense stands, so which side of one can be worked depends on
// what has been cut down around it. Nearest open side to (x,y) first; sides
// `taken` by another worker are passed over. Null when the tree is walled in
// by its neighbours.
const TREE_SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const DIAGONAL_REACH = 0.86; // far enough out to be standing on the next tile

export function openTreeSide(node, grid, x, y, taken = null) {
  let best = null, bestCost = Infinity;
  const tx = Math.floor(node.x), ty = Math.floor(node.y), straight = node.radius + HARVEST_CONTACT_GAP;
  for (const [dx, dy] of TREE_SIDES) {
    if (!grid.isWalkable(tx + dx, ty + dy)) continue;
    const diagonal = dx !== 0 && dy !== 0, reach = diagonal ? DIAGONAL_REACH * Math.SQRT1_2 : straight;
    const p = { x: node.x + dx * reach, y: node.y + dy * reach };
    const cost = Math.hypot(p.x - x, p.y - y) + (diagonal ? 0.6 : 0);
    if (cost < bestCost && !taken?.(p)) { bestCost = cost; best = p; }
  }
  return best;
}

// How many workers stand in one row before the queue folds back alongside
// itself, and how far apart those rows sit. A line that just kept going would
// eventually run off usable ground — on this map a deep queue at the nearest
// mine reaches into the lake by its thirteenth place, and every spot past the
// shore resolves to the same handful of walkable tiles, landing that whole tail
// of the queue on top of each other. Folding keeps every place on open ground,
// and keeps a big queue from sprawling halfway across the map besides. Rows
// alternate direction, so consecutive places stay next to each other and the
// queue still reads as one continuous line doubling back on itself.
const QUEUE_ROW_LENGTH = 8;
const QUEUE_ROW_SPACING = 0.9;

// Nth candidate spot along the folded line, ignoring whether it is usable.
function queueCandidate(node, n) {
  const col = n % QUEUE_ROW_LENGTH;
  const row = Math.floor(n / QUEUE_ROW_LENGTH);
  const along = LINE_START_DISTANCE + (row % 2 === 0 ? col : QUEUE_ROW_LENGTH - 1 - col) * LINE_SPACING;
  const lateral = row * QUEUE_ROW_SPACING;
  const ca = Math.cos(node.queueLineAngle), sa = Math.sin(node.queueLineAngle);
  return { x: node.x + ca * along - sa * lateral, y: node.y + sa * along + ca * lateral };
}

// Where the worker `index` places back in the line should stand.
//
// Candidates that land on unusable ground — a tree, the lake edge — are skipped
// rather than used, because a blocked destination is quietly replaced by the
// nearest walkable tile when the path is built, and several blocked places in a
// row all collapse onto the same few tiles by the shore, parking that whole
// stretch of the queue on top of each other. Skipping leaves a visible gap
// where the obstacle is, which reads as people stepping around it. Results are
// cached per node and thrown away whenever the line's direction is reset.
export function queueLinePoint(node, index, grid) {
  if (!node.queuePlaces) { node.queuePlaces = []; node.queueProbe = 0; }
  while (node.queuePlaces.length <= index) {
    const p = queueCandidate(node, node.queueProbe++);
    // The guard keeps a queue hemmed in by terrain from searching forever; past
    // it, take whatever comes rather than hang.
    if (!grid || grid.isWalkable(Math.floor(p.x), Math.floor(p.y)) || node.queueProbe > QUEUE_PLACE_SEARCH_LIMIT) {
      node.queuePlaces.push(p);
    }
  }
  return node.queuePlaces[index];
}

const QUEUE_PLACE_SEARCH_LIMIT = 200;

// Called whenever the line's direction changes, so stale places aren't reused.
export function resetQueuePlaces(node) {
  node.queuePlaces = null;
  node.queueProbe = 0;
}

// How far to the side the approach lane sits. A queue is a wall: a worker
// heading for the back of it from the Townhall side would otherwise walk the
// entire length of the line and straight through everybody already standing in
// it. Checked geometrically against the real map layout, no straight-line queue
// angle avoids that — the best any angle manages is 0.44 tiles of clearance,
// less than the 0.75 a worker sprite is wide — so instead of crossing the line,
// arrivals walk a lane alongside it and step in sideways at the end. 1.8 is the
// smallest offset that keeps both legs of that trip clear of every occupied
// spot by more than a full worker width (0.86 measured).
const QUEUE_LANE_OFFSETS = [1.8, 1.4, 1.05];

// The staging point beside line position `index`, on the `side` (+1/-1) flank.
//
// A staging point nobody can stand on is worse than none — everyone bound for
// it is quietly sent to the same nearest open tile — so when the lane is
// blocked it is tried closer in, and failing that the worker heads straight for
// its place. It never swaps to the opposite flank: that puts the whole line
// between a worker and its own place in it.
export function queueLanePoint(node, index, side, grid) {
  const spot = queueLinePoint(node, index, grid);
  for (const offset of QUEUE_LANE_OFFSETS) {
    const p = laneBeside(node.queueLineAngle, spot, side * offset);
    if (!grid || isOpen(grid, p)) return p;
  }
  return spot;
}

function laneBeside(angle, spot, offset) {
  const perp = angle + Math.PI / 2;
  return { x: spot.x + Math.cos(perp) * offset, y: spot.y + Math.sin(perp) * offset };
}

function isOpen(grid, p) {
  return grid.isWalkable(Math.floor(p.x), Math.floor(p.y));
}

// How far round from the preferred direction a line may swing, nearest first.
const QUEUE_SWING = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.0, -2.0, 2.4, -2.4, 2.8, -2.8, Math.PI];
// Places the line needs on open ground, with open ground beside them to join
// from, before a direction counts as having room.
const QUEUE_ROOM = QUEUE_ROW_LENGTH;

// The direction closest to `preferred` with room for a full row of the queue;
// failing that, whichever has the most.
export function queueLineWithRoom(node, preferred, grid) {
  let best = preferred, bestRoom = -1;
  for (const swing of QUEUE_SWING) {
    const angle = preferred + swing;
    const probe = { x: node.x, y: node.y, queueLineAngle: angle };
    let room = 0;
    for (let i = 0; i < QUEUE_ROW_LENGTH; i++) {
      const spot = queueCandidate(probe, i);
      if (!isOpen(grid, spot)) continue;
      if (isOpen(grid, laneBeside(angle, spot, QUEUE_LANE_OFFSETS[0]))) room++;
    }
    if (room >= QUEUE_ROOM) return angle;
    if (room > bestRoom) { bestRoom = room; best = angle; }
  }
  return best;
}

// Position of (x,y) in the queue's own frame: `along` measures out from the node
// down the line, `lateral` measures off to its side. Used to tell a worker
// already standing in the line (which should just shuffle forward in convoy)
// from one still on its way there (which needs the lane).
export function queueLineCoords(node, x, y) {
  const ca = Math.cos(node.queueLineAngle), sa = Math.sin(node.queueLineAngle);
  const dx = x - node.x, dy = y - node.y;
  return { along: dx * ca + dy * sa, lateral: -dx * sa + dy * ca };
}

// Slack allowed before a worker counts as "off the line" and takes the lane.
export const QUEUE_LANE_TOLERANCE = 0.6;
