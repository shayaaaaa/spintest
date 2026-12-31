import { Terrain } from '../world/Map.js';

// A modest 1v1(+) skirmish map: two mirrored bases with nearby resources,
// a lake and some rocky obstacles in the middle to give pathfinding
// something to route around.
const W = 44, H = 44;

function mirrorNodes(x, y) {
  return [
    { resourceType: 'materials', amount: 10000, x, y, maxHarvesters: 1 },
    // Spaced so the two mines stay visibly separate now that they're drawn
    // wider — at the old +2,+1 their circles nearly met and one's label sat on
    // top of the other.
    { resourceType: 'materials', amount: 10000, x: x + 3, y: y + 1, maxHarvesters: 1 },
  ];
}

const SPAWN_POINTS = [
  { x: 6, y: 6 },
  { x: W - 7, y: H - 7 },
  { x: W - 7, y: 6 },
  { x: 6, y: H - 7 },
];

const OBSTACLES = [
  { x: 14, y: 10, w: 2, h: 2 }, { x: 28, y: 30, w: 2, h: 2 },
  { x: 22, y: 6, w: 1, h: 3 }, { x: 20, y: 36, w: 1, h: 3 },
  { x: 10, y: 22, w: 3, h: 1 }, { x: 32, y: 20, w: 3, h: 1 },
];

// Stands of trees for one quarter of the map, as [centre x, centre y, radius],
// mirrored into the other three so every start is as good as the next. They
// wall in each base on its outer sides, leave its road to the middle open, and
// break the middle up into lanes.
const WOODS = [
  [0.5, 6, 1.5], [0.5, 9.5, 1.6], [0.5, 13, 1.9], [2.2, 15.6, 2.4], [1.6, 18.6, 2.5],
  [6, 0.3, 1.4], [9.5, 0.3, 1.5], [13, 0.4, 1.9], [15.8, 1.6, 2.3], [18.8, 1.6, 2.4],
  [6.6, 16.4, 1.9], [16.4, 6.4, 1.9], [17.4, 11.8, 1.5], [11.6, 17.4, 1.6], [0.6, 0.6, 2.4],
];
// Dirt tracks, for the look of the place: base to base, and out to the lake.
const ROADS = [
  [[7, 9], [11, 13.5], [15, 15.5], [21.5, 14.6], [28, 15.5], [32, 13.5], [36, 9]],
  [[7, 34], [11, 29.5], [15, 27.5], [21.5, 28.4], [28, 27.5], [32, 29.5], [36, 34]],
  [[11, 13.5], [13.4, 17], [13.8, 21.5], [13.4, 26], [11, 29.5]],
  [[32, 13.5], [29.6, 17], [29.2, 21.5], [29.6, 26], [32, 29.5]],
];
// The lake in the middle, one row of tiles per entry: [y, first x, last x].
const LAKE = [[17, 20, 23], [18, 18, 25], [19, 18, 25], [20, 17, 26], [21, 17, 26], [22, 17, 26], [23, 17, 26], [24, 18, 25], [25, 18, 25], [26, 20, 23]];
const CLEAR_OF_SPAWN = 5.3, CLEAR_OF_MINE = 3.6;

function nearAny(x, y, points, minDist) {
  return points.some((p) => Math.hypot(x - p.x, y - p.y) < minDist);
}

function hash(x, y) {
  const h = Math.imul((x * 73856093) ^ (y * 19349663), 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function generateTrees(mines) {
  const wooded = new Set(), key = (x, y) => y * W + x;
  const blocked = (x, y) => OBSTACLES.some((o) => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h) || LAKE.some(([ly, a, b]) => y === ly && x >= a && x <= b);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const qx = Math.min(x, W - 1 - x), qy = Math.min(y, H - 1 - y); // same place in the first quarter
    if (!WOODS.some(([cx, cy, r]) => Math.hypot(qx - cx, qy - cy) < r + (hash(qx, qy) - 0.5) * 0.9)) continue;
    if (nearAny(x + 0.5, y + 0.5, SPAWN_POINTS, CLEAR_OF_SPAWN) || nearAny(x + 0.5, y + 0.5, mines, CLEAR_OF_MINE)) continue;
    if (OBSTACLES.some((o) => x >= o.x - 1 && x <= o.x + o.w && y >= o.y - 1 && y <= o.y + o.h)) continue;
    wooded.add(key(x, y));
  }
  // Close off any clearing nobody could walk into.
  const reached = new Set([key(SPAWN_POINTS[0].x, SPAWN_POINTS[0].y)]), edge = [...reached];
  while (edge.length) {
    const k = edge.pop(), x = k % W, y = (k - x) / W;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || wooded.has(key(nx, ny)) || reached.has(key(nx, ny)) || blocked(nx, ny)) continue;
      reached.add(key(nx, ny)); edge.push(key(nx, ny));
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!reached.has(key(x, y)) && !blocked(x, y)) wooded.add(key(x, y));
  return [...wooded].map((k) => ({ x: k % W, y: Math.floor(k / W) }));
}

const RESOURCE_NODES = [
  ...mirrorNodes(9, 9),
  ...mirrorNodes(W - 11, H - 10),
  ...mirrorNodes(W - 11, 9),
  ...mirrorNodes(9, H - 10),
];

export const skirmish1v1 = {
  id: 'skirmish_1v1',
  name: 'Twin Hollow',
  width: W,
  height: H,
  spawnPoints: SPAWN_POINTS,
  terrainPatches: [
    ...LAKE.map(([y, a, b]) => ({ x: a, y, w: b - a + 1, h: 1, type: Terrain.WATER })),
  ],
  obstacles: OBSTACLES,
  roads: ROADS,
  resourceNodes: RESOURCE_NODES,
  trees: generateTrees(RESOURCE_NODES),
};

export const levelsById = { skirmish_1v1: skirmish1v1 };
