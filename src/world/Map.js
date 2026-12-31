import { Grid } from './Grid.js';

// Terrain type ids used for rendering variety and (later) movement modifiers.
export const Terrain = {
  GRASS: 0,
  DIRT: 1,
  WATER: 2, // unwalkable
  CLIFF: 3, // unwalkable
};

export class GameMap {
  constructor(levelData) {
    this.width = levelData.width;
    this.height = levelData.height;
    this.grid = new Grid(this.width, this.height);
    this.terrain = new Uint8Array(this.width * this.height).fill(Terrain.GRASS);
    this.spawnPoints = levelData.spawnPoints || [];
    this.resourceNodeSpecs = levelData.resourceNodes || [];
    this.trees = [...(levelData.trees || [])]; // a copy: felling one must not touch the level itself

    this._applyTerrainPatches(levelData.terrainPatches || []);
    this.obstacles = levelData.obstacles || [];
    this.roads = levelData.roads || [];
    this._applyObstacles(this.obstacles);
    this._applyTrees(this.trees);
  }

  _applyTerrainPatches(patches) {
    for (const patch of patches) {
      for (let y = patch.y; y < patch.y + patch.h; y++) {
        for (let x = patch.x; x < patch.x + patch.w; x++) {
          if (!this.grid.inBounds(x, y)) continue;
          this.terrain[this.grid.index(x, y)] = patch.type;
          if (patch.type === Terrain.WATER || patch.type === Terrain.CLIFF) {
            this.grid.setBlocked(x, y, true);
          }
        }
      }
    }
  }

  _applyObstacles(obstacles) {
    for (const ob of obstacles) {
      this.grid.setRectBlocked(ob.x, ob.y, ob.w || 1, ob.h || 1, true);
    }
  }

  // Trees act as pathing obstacles, like the genre convention this
  // prototype follows — each tree blocks its own single tile.
  _applyTrees(trees) {
    for (const tree of trees) {
      this.grid.setBlocked(tree.x, tree.y, true);
    }
  }

  treeAt(tx, ty) {
    return this.trees.find((t) => t.x === tx && t.y === ty) || null;
  }

  // Takes a tree off the map for good and gives its tile back to pathfinding,
  // which is the point: a stripped tree stops being an obstacle, opening routes
  // that were closed while it stood.
  removeTree(tx, ty) {
    const i = this.trees.findIndex((t) => t.x === tx && t.y === ty);
    if (i === -1) return false;
    this.trees.splice(i, 1);
    this.grid.setBlocked(tx, ty, false);
    return true;
  }

  isWater(tx, ty) { return this.terrainAt(tx, ty) === Terrain.WATER; }

  terrainAt(tx, ty) {
    if (!this.grid.inBounds(tx, ty)) return Terrain.CLIFF;
    return this.terrain[this.grid.index(tx, ty)];
  }
}
